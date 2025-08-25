// src/routes/play.js
const { Router } = require('express');
const { makeSpotifyApi, ensureFresh } = require('../spotify');

const router = Router();

/* ------------------------------- Helpers ------------------------------- */

async function getApi(req) {
  const { access, refresh } = req.cookies || {};
  if (!refresh && !access) {
    const err = new Error('Not authenticated');
    err.statusCode = 401;
    throw err;
  }
  return ensureFresh(makeSpotifyApi(access, refresh));
}

async function listDevices(api) {
  const { body } = await api.getMyDevices();
  return body?.devices || [];
}

function chooseDevice(devices, deviceId) {
  if (!devices.length) return null;
  return (
    (deviceId && devices.find(d => d.id === deviceId)) ||
    devices.find(d => d.is_active) ||
    devices[0]
  );
}

// Ensure selected device is the active playback device (transfer if needed)
async function ensureActiveDevice(api, device) {
  if (!device) {
    const err = new Error('No Spotify devices available. Open the Spotify app (desktop/mobile/Web Player) and try again.');
    err.statusCode = 409;
    throw err;
  }
  if (!device.is_active) {
    await api.transferMyPlayback({ deviceIds: [device.id], play: false });
    await new Promise(r => setTimeout(r, 300)); // give Spotify a moment to switch
  }
  return device;
}

// Standard error responder
function sendErr(res, e, fallback = 'Operation failed') {
  const code = e?.statusCode || e?.status || 500;
  const msg = e?.body?.error?.message || e?.message || fallback;
  // Helpful hint when there is no active device
  const hint =
    code === 404 || /NO_ACTIVE_DEVICE/i.test(String(msg))
      ? 'Open Spotify on a device and start/stop once, then try again.'
      : undefined;
  return res.status(code).json(hint ? { error: msg, hint } : { error: msg });
}

/* --------------------------------- PLAY -------------------------------- */
/**
 * POST /api/play
 * Body:
 * {
 *   uris?: string[],           // e.g. ["spotify:track:..."]
 *   context_uri?: string,      // e.g. "spotify:album:..." or "spotify:playlist:..."
 *   deviceId?: string,         // optional target device id
 *   position_ms?: number       // optional start position in ms
 * }
 */
router.post('/play', async (req, res) => {
  const { uris, context_uri, deviceId, position_ms } = req.body || {};
  if ((!Array.isArray(uris) || uris.length === 0) && !context_uri) {
    return res.status(400).json({ error: 'Provide either { uris: [...] } or { context_uri }' });
  }

  try {
    const api = await getApi(req);
    const devices = await listDevices(api);
    let target = chooseDevice(devices, deviceId);
    target = await ensureActiveDevice(api, target);

    const playBody = { device_id: target.id };
    if (context_uri) playBody.context_uri = context_uri;
    else playBody.uris = uris;
    if (Number.isInteger(position_ms)) playBody.position_ms = position_ms;

    // play with one retry in case of device race
    const attempt = async () => {
      try {
        await api.play(playBody);
      } catch (err) {
        if (err?.statusCode === 404 || err?.statusCode === 403) {
          await api.transferMyPlayback({ deviceIds: [target.id], play: false });
          await new Promise(r => setTimeout(r, 350));
          await api.play(playBody);
        } else {
          throw err;
        }
      }
    };

    await attempt();

    return res.json({
      ok: true,
      device: { id: target.id, name: target.name, type: target.type, is_active: true },
      used: context_uri ? { context_uri } : { uris },
    });
  } catch (e) {
    return sendErr(res, e, 'Playback failed');
  }
});

/* -------------------------------- PAUSE -------------------------------- */
// POST /api/pause
router.post('/pause', async (req, res) => {
  try {
    const api = await getApi(req);
    await api.pause();
    return res.json({ ok: true });
  } catch (e) {
    return sendErr(res, e, 'Pause failed');
  }
});

/* -------------------------------- RESUME ------------------------------- */
// POST /api/resume  (resumes current context on the active device)
router.post('/resume', async (req, res) => {
  try {
    const api = await getApi(req);
    // Try to resume without specifying device (Spotify uses active one)
    try {
      await api.play();
    } catch (err) {
      // If no active device, try to wake one and then resume
      const devices = await listDevices(api);
      let target = chooseDevice(devices, req.body?.deviceId);
      target = await ensureActiveDevice(api, target);
      await api.play({ device_id: target.id });
    }
    return res.json({ ok: true });
  } catch (e) {
    return sendErr(res, e, 'Resume failed');
  }
});

/* ------------------------------- SHUFFLE ------------------------------- */
// POST /api/shuffle?state=true|false
router.post('/shuffle', async (req, res) => {
  try {
    const api = await getApi(req);
    const q = String(req.query.state ?? req.body?.state ?? '').toLowerCase();
    const state = q === 'true' || q === '1' || q === 'on';
    await api.setShuffle(state);
    return res.json({ ok: true, state });
  } catch (e) {
    return sendErr(res, e, 'Shuffle failed');
  }
});

/* -------------------------------- REPEAT ------------------------------- */
// POST /api/repeat?state=off|track|playlist   (playlist -> context)
router.post('/repeat', async (req, res) => {
  try {
    const api = await getApi(req);
    let state = String(req.query.state ?? req.body?.state ?? 'off').toLowerCase();
    if (state === 'playlist') state = 'context';
    if (!['off', 'track', 'context'].includes(state)) {
      return res.status(400).json({ error: 'state must be off|track|playlist' });
    }
    await api.setRepeat(state);
    return res.json({ ok: true, state });
  } catch (e) {
    return sendErr(res, e, 'Repeat failed');
  }
});

/* -------------------------------- VOLUME ------------------------------- */
// POST /api/volume?value=0..100
router.post('/volume', async (req, res) => {
  try {
    const api = await getApi(req);
    const v = Number(req.query.value ?? req.body?.value);
    const value = Number.isFinite(v) ? Math.max(0, Math.min(100, Math.floor(v))) : 0;
    await api.setVolume(value);
    return res.json({ ok: true, value });
  } catch (e) {
    return sendErr(res, e, 'Volume failed');
  }
});

/* --------------------------------- SEEK -------------------------------- */
// POST /api/seek?position_ms=12345
router.post('/seek', async (req, res) => {
  try {
    const api = await getApi(req);
    const p = Number(req.query.position_ms ?? req.body?.position_ms);
    if (!Number.isFinite(p) || p < 0) return res.status(400).json({ error: 'position_ms must be >= 0' });
    await api.seek(Math.floor(p));
    return res.json({ ok: true, position_ms: Math.floor(p) });
  } catch (e) {
    return sendErr(res, e, 'Seek failed');
  }
});

/* ------------------------------ NEXT/PREV ------------------------------ */
// POST /api/next
router.post('/next', async (req, res) => {
  try {
    const api = await getApi(req);
    await api.skipToNext();
    return res.json({ ok: true });
  } catch (e) {
    return sendErr(res, e, 'Skip next failed');
  }
});

// POST /api/previous
router.post('/previous', async (req, res) => {
  try {
    const api = await getApi(req);
    await api.skipToPrevious();
    return res.json({ ok: true });
  } catch (e) {
    return sendErr(res, e, 'Skip previous failed');
  }
});

/* --------------------------------- QUEUE ------------------------------- */
// POST /api/queue { uri: "spotify:track:..." }
router.post('/queue', async (req, res) => {
  try {
    const api = await getApi(req);
    const uri = req.body?.uri;
    if (!uri) return res.status(400).json({ error: 'Provide { uri: "spotify:track:..." }' });
    await api.addToQueue(uri);
    return res.json({ ok: true, queued: uri });
  } catch (e) {
    return sendErr(res, e, 'Queue failed');
  }
});

/* -------------------------------- PLAYER ------------------------------- */
// GET /api/player  -> { is_playing, progress_ms, item:{...} }
router.get('/player', async (req, res) => {
  try {
    const api = await getApi(req);
    const r = await api.getMyCurrentPlaybackState();
    const b = r?.body || {};
    const item = b?.item
      ? {
          id: b.item.id,
          uri: b.item.uri,
          name: b.item.name,
          duration_ms: b.item.duration_ms,
          artists: (b.item.artists || []).map(a => ({ id: a.id, name: a.name })),
          album: {
            id: b.item.album?.id,
            name: b.item.album?.name,
            images: b.item.album?.images || [],
          },
        }
      : null;

    return res.json({
      is_playing: !!b.is_playing,
      progress_ms: b.progress_ms || 0,
      item,
      device: b?.device
        ? { id: b.device.id, name: b.device.name, type: b.device.type, is_active: b.device.is_active }
        : null,
    });
  } catch (e) {
    return sendErr(res, e, 'Player state failed');
  }
});

/* ------------------------------- DEVICES ------------------------------- */
// GET /api/devices  (handy for debugging in dev)
router.get('/devices', async (req, res) => {
  try {
    const api = await getApi(req);
    const devices = await listDevices(api);
    return res.json({ devices });
  } catch (e) {
    return sendErr(res, e, 'Devices fetch failed');
  }
});

module.exports = router;
