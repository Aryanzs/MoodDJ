// src/routes/recs.js
const { Router } = require('express');
const { makeSpotifyApi, ensureFresh } = require('../spotify');

const router = Router();

/* ----------------------------- Mood Tuning ----------------------------- */
const moodMap = {
  happy:     { target_valence: 0.85, min_valence: 0.65, max_valence: 1.0, target_energy: 0.75, min_energy: 0.55, max_energy: 1.0, target_danceability: 0.7, min_danceability: 0.5, target_tempo: 120, min_tempo: 100, target_acousticness: 0.3, max_acousticness: 0.6, min_popularity: 40 },
  neutral:   { target_valence: 0.50, min_valence: 0.35, max_valence: 0.65, target_energy: 0.50, min_energy: 0.35, max_energy: 0.65, target_danceability: 0.5, target_tempo: 100, target_acousticness: 0.5, min_popularity: 30 },
  sad:       { target_valence: 0.25, min_valence: 0.0,  max_valence: 0.45, target_energy: 0.35, min_energy: 0.15, max_energy: 0.55, target_danceability: 0.3, max_danceability: 0.5, target_tempo: 80,  max_tempo: 100, target_acousticness: 0.7, min_acousticness: 0.3, min_popularity: 25 },
  angry:     { target_valence: 0.25, min_valence: 0.0,  max_valence: 0.50, target_energy: 0.85, min_energy: 0.70, max_energy: 1.0, target_danceability: 0.6, target_tempo: 140, min_tempo: 120, target_acousticness: 0.2, max_acousticness: 0.4, min_popularity: 30 },
  surprised: { target_valence: 0.70, min_valence: 0.50, max_valence: 0.90, target_energy: 0.75, min_energy: 0.60, target_danceability: 0.65, target_tempo: 125, min_tempo: 110, target_acousticness: 0.3, min_popularity: 30 },
  fearful:   { target_valence: 0.35, min_valence: 0.10, max_valence: 0.55, target_energy: 0.30, min_energy: 0.10, max_energy: 0.50, target_danceability: 0.25, max_danceability: 0.45, target_tempo: 70,  max_tempo: 90,  target_acousticness: 0.8, min_acousticness: 0.4, min_popularity: 25 },
};

/* ---------- Mood → genre keywords (used when audio features are missing) ---------- */
const MOOD_GENRE_TOKENS = {
  happy:     ['pop','dance','edm','electropop','house','tropical','bollywood dance','k-pop','indie pop'],
  neutral:   ['indie pop','indie rock','alternative','pop','soft rock','folk','chill'],
  sad:       ['sad','acoustic','indie folk','singer-songwriter','piano','melancholy','ambient','ballad'],
  angry:     ['metal','hard rock','punk','alt-metal','hardcore','grunge','drill','trap'],
  surprised: ['edm','electro house','dubstep','drum and bass','hyperpop','future bass','festival'],
  fearful:   ['ambient','classical','new age','lo-fi','meditation','sleep','soundtrack','piano','instrumental'],
};

const TTL = 60 * 1000; // 1 min result cache
const cache = new Map();

const PERSONAL_TTL = 10 * 60 * 1000; // 10 min pool cache
const personalCache = new Map(); // userId -> { ts, tracks: [{ id, uri, source, f? }] }

const uniq = (a) => [...new Set(a)];
const msToTime = (ms) => {
  const m = Math.floor((ms || 0) / 60000);
  const s = Math.round(((ms || 0) % 60000) / 1000);
  return `${m}:${String(s).padStart(2, '0')}`;
};

const toDTO = (t, f, source) => t && ({
  id: t.id,
  uri: t.uri,
  name: t.name,
  artists: (t.artists || []).map(a => ({ id: a.id, name: a.name })),
  album: { id: t.album?.id, name: t.album?.name, images: t.album?.images || [] },
  duration_ms: t.duration_ms,
  duration: msToTime(t.duration_ms),
  explicit: !!t.explicit,
  popularity: t.popularity,
  preview_url: t.preview_url,
  external_url: t.external_urls?.spotify,
  is_playable: t.is_playable !== false,
  market: t.available_markets || [],
  features: f ? {
    danceability: f.danceability, energy: f.energy, valence: f.valence, tempo: f.tempo,
    acousticness: f.acousticness, instrumentalness: f.instrumentalness,
    liveness: f.liveness, speechiness: f.speechiness, key: f.key, mode: f.mode, time_signature: f.time_signature,
  } : null,
  source,
});

/* ---------------- Mood scoring (features if present, else genre match) --------------- */
function scoreByFeatures(moodCfg, f) {
  const v = (x, t) => (x === undefined || t === undefined ? 0 : (x - t) ** 2);
  const clamp = (x, min, max) => (min !== undefined && x < min) || (max !== undefined && x > max);

  let penalty = 0;
  if (clamp(f.valence,      moodCfg.min_valence,      moodCfg.max_valence))      penalty += 0.5;
  if (clamp(f.energy,       moodCfg.min_energy,       moodCfg.max_energy))       penalty += 0.5;
  if (clamp(f.danceability, moodCfg.min_danceability, moodCfg.max_danceability)) penalty += 0.3;
  if (clamp(f.tempo,        moodCfg.min_tempo,        moodCfg.max_tempo))        penalty += 0.2;
  if (clamp(f.acousticness, moodCfg.min_acousticness, moodCfg.max_acousticness)) penalty += 0.2;

  const tempo = f.tempo ? Math.min(f.tempo, 200) / 200 : 0;
  const targetTempo = moodCfg.target_tempo ? Math.min(moodCfg.target_tempo, 200) / 200 : undefined;

  const d =
    0.4 * v(f.valence,      moodCfg.target_valence)     +
    0.3 * v(f.energy,       moodCfg.target_energy)      +
    0.2 * v(f.danceability, moodCfg.target_danceability)+
    0.1 * v(tempo,          targetTempo);

  return d + penalty; // lower is better
}

function scoreByGenres(mood, genreSet) {
  const tokens = MOOD_GENRE_TOKENS[mood] || MOOD_GENRE_TOKENS.neutral;
  if (!genreSet || genreSet.size === 0) return 1.0; // worst if no info
  let hits = 0;
  for (const t of tokens) {
    for (const g of genreSet) {
      if (g.includes(t)) { hits++; break; }
    }
  }
  // Convert to "lower is better" score. If no hits, penalize a bit.
  const ratio = hits / tokens.length;
  return ratio > 0 ? (1 - ratio) : 1.1;
}

/* -------------------------- Personal fetchers -------------------------- */
async function fetchAllSavedTracks(api, cap = 500) {
  const out = [];
  let offset = 0;
  while (out.length < cap) {
    const { body } = await api.getMySavedTracks({ limit: 50, offset });
    const items = body.items || [];
    for (const it of items) if (it.track?.id) out.push({ id: it.track.id, uri: it.track.uri, source: 'saved' });
    if (items.length < 50) break;
    offset += 50;
  }
  return out;
}
async function fetchTopTracks(api, cap = 100) {
  const { body } = await api.getMyTopTracks({ limit: Math.min(50, cap), time_range: 'medium_term' });
  return (body.items || []).map(t => ({ id: t.id, uri: t.uri, source: 'top' }));
}
async function fetchRecentTracks(api, cap = 50) {
  const { body } = await api.getMyRecentlyPlayedTracks({ limit: Math.min(50, cap) });
  const seen = new Set(); const out = [];
  for (const it of body.items || []) {
    const t = it.track;
    if (t?.id && !seen.has(t.id)) { seen.add(t.id); out.push({ id: t.id, uri: t.uri ?? `spotify:track:${t.id}`, source: 'recent' }); }
  }
  return out;
}
async function fetchUserMadeForYouTracks(api, userId, capPlaylists = 12, capPerList = 100) {
  const tracks = [];
  let offset = 0, fetchedLists = 0;
  while (fetchedLists < capPlaylists) {
    const { body } = await api.getUserPlaylists(userId, { limit: 50, offset });
    const pls = body.items || [];
    if (!pls.length) break;

    const target = pls.filter(p =>
      /discover weekly|release radar|on repeat|repeat rewind|daily mix/i.test(p.name) ||
      (p.owner?.id === 'spotify')
    );

    for (const p of target.slice(0, capPlaylists - fetchedLists)) {
      let poffset = 0;
      while (poffset < capPerList) {
        const r = await api.getPlaylistTracks(p.id, { limit: 100, offset: poffset });
        const items = r.body.items || [];
        for (const it of items) {
          const t = it.track;
          if (t?.id) tracks.push({ id: t.id, uri: t.uri, source: 'made_for_you' });
        }
        if (items.length < 100) break;
        poffset += 100;
      }
      fetchedLists++;
    }
    if (pls.length < 50) break;
    offset += 50;
  }
  return tracks;
}

/* ---------------- Editorial mood playlist (still not recommendations) --- */
const editorialMoodPlaylist = {
  happy: '37i9dQZF1DX0XUsuxWHRQd',
  sad: '37i9dQZF1DX7qK8ma5wgG1',
  angry: '37i9dQZF1DWWOaP4H0w5b0',
  neutral: '37i9dQZF1DXcBWIGoYBM5M',
  surprised: '37i9dQZF1DX4dyzvuaRJ0n',
  fearful: '37i9dQZF1DWZeKCadgRdKQ',
};
async function fetchEditorialMoodTracks(api, mood, limit = 100) {
  const playlistId = editorialMoodPlaylist[mood] || editorialMoodPlaylist.neutral;
  try {
    const r = await api.getPlaylistTracks(playlistId, { limit: Math.min(100, limit) });
    return (r.body.items || [])
      .map(it => it.track)
      .filter(t => t?.id)
      .map(t => ({ id: t.id, uri: t.uri, source: 'editorial_mood' }));
  } catch { return []; }
}

/* ------------------------ Enrichment helpers --------------------------- */
async function fetchAudioFeatures(api, ids) {
  // Best-effort; if your app can’t call this, we’ll still use genres
  const chunks = []; for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
  const map = new Map();
  for (const c of chunks) {
    try {
      const { body } = await api.getAudioFeaturesForTracks(c);
      for (const f of body.audio_features || []) if (f?.id) map.set(f.id, f);
    } catch { break; }
  }
  return map;
}
async function fetchTrackDetails(api, ids, market) {
  const chunks = []; for (let i = 0; i < ids.length; i += 50) chunks.push(ids.slice(i, i + 50));
  const map = new Map();
  for (const c of chunks) {
    const { body } = await api.getTracks(c, { market });
    for (const t of body.tracks || []) if (t?.id) map.set(t.id, t);
  }
  return map;
}
async function fetchArtistsGenres(api, artistIds) {
  const chunks = []; for (let i = 0; i < artistIds.length; i += 50) chunks.push(artistIds.slice(i, i + 50));
  const map = new Map();
  for (const c of chunks) {
    const { body } = await api.getArtists(c);
    for (const a of body.artists || []) if (a?.id) map.set(a.id, (a.genres || []).map(g => g.toLowerCase()));
  }
  return map; // artistId -> [genres...]
}

/* ------------------------ Pool building & caching ---------------------- */
function dedupeByIdKeepBestSource(items, priority) {
  const pick = {};
  for (const x of items) {
    if (!x?.id) continue;
    const cur = pick[x.id];
    if (!cur || (priority[x.source] || 0) > (priority[cur.source] || 0)) {
      pick[x.id] = x;
    }
  }
  return Object.values(pick);
}

async function getPersonalPool(api, userId) {
  const hit = personalCache.get(userId);
  if (hit && Date.now() - hit.ts < PERSONAL_TTL) return hit.tracks;

  const safe = async (label, fn) => {
    try { return await fn(); }
    catch (e) {
      const code = e?.statusCode || e?.status;
      const msg  = e?.body?.error?.message || e?.message || 'unknown';
      console.warn(`[personal:${label}] skip`, { code, msg });
      return [];
    }
  };

  const [saved, top, recent, mfy] = await Promise.all([
    safe('saved',  () => fetchAllSavedTracks(api, 500)),
    safe('top',    () => fetchTopTracks(api, 100)),
    safe('recent', () => fetchRecentTracks(api, 50)),
    safe('lists',  () => fetchUserMadeForYouTracks(api, userId, 12, 100)),
  ]);

  const priority = { saved: 4, made_for_you: 3, top: 2, recent: 1 };
  const all = dedupeByIdKeepBestSource([...saved, ...mfy, ...top, ...recent], priority);

  personalCache.set(userId, { ts: Date.now(), tracks: all }); // features added later now
  return all;
}

/* ----------------------------- MAIN ROUTE ------------------------------ */
router.post('/recommend', async (req, res) => {
  const { access, refresh } = req.cookies || {};
  if (!refresh && !access) return res.status(401).json({ error: 'Not authenticated' });

  let { mood = 'neutral' } = req.body || {};
  const limit = Math.min(Math.max(parseInt(req.query.limit || '20', 10), 1), 50);
  if (!moodMap[mood]) mood = 'neutral';

  try {
    const api = await ensureFresh(makeSpotifyApi(access, refresh));
    const me  = await api.getMe();
    const userId = me.body.id;
    const market = me.body.country || 'from_token';

    const cacheKey = `${userId}:${mood}:${limit}:genreAware`;
    const hit = cache.get(cacheKey);
    if (hit && Date.now() - hit.ts < TTL) return res.json({ tracks: hit.tracks, source: 'cache', meta: hit.meta });

    // 1) Build pool (no recs API)
    const pool = await getPersonalPool(api, userId); // [{id, uri, source}]
    if (!pool.length) return res.json({ tracks: [], source: 'empty', meta: { mood, market, counts: {} } });

    // 2) Enrich with track details + artist genres (for mood scoring)
    const candidateIds = pool.map(x => x.id).slice(0, 800); // safety cap
    const tMap = await fetchTrackDetails(api, candidateIds, market);

    const artistIds = uniq(candidateIds.flatMap(id => (tMap.get(id)?.artists || []).map(a => a.id))).filter(Boolean).slice(0, 1000);
    const aGenres = await fetchArtistsGenres(api, artistIds);

    // build per-track genre set
    const trackGenres = new Map();
    for (const id of candidateIds) {
      const t = tMap.get(id);
      const gset = new Set();
      for (const a of (t?.artists || [])) {
        const gs = aGenres.get(a.id) || [];
        for (const g of gs) gset.add(g);
      }
      trackGenres.set(id, gset);
    }

    // 3) Best-effort audio features (optional)
    const fMap = await fetchAudioFeatures(api, candidateIds).catch(() => new Map());

    // 4) Score & filter
    const cfg = moodMap[mood];
    const minPop = cfg.min_popularity || 0;
    const sourceWeight = { saved: 0.02, made_for_you: 0.015, top: 0.01, recent: 0.005, editorial_mood: 0.0 };

    const scored = [];
    for (const x of pool) {
      const t = tMap.get(x.id);
      if (!t || t.popularity < minPop || t.is_playable === false) continue;

      const f = fMap.get(x.id) || null;
      const gset = trackGenres.get(x.id) || new Set();

      let s = f ? scoreByFeatures(cfg, f) : 1.0;         // lower is better
      const sg = scoreByGenres(mood, gset);               // lower is better
      const popBonus = (t.popularity || 0) / 1000;        // tiny nudge toward popular tracks

      // combine: 60% features (if available), 40% genre; otherwise 100% genre
      const base = f ? (0.6 * s + 0.4 * sg) : sg;

      // Favor preferred sources slightly to break ties
      const finalScore = base - (sourceWeight[x.source] || 0) - popBonus;

      scored.push({ id: x.id, uri: x.uri, source: x.source, f, s: finalScore });
    }

    // 5) Source-aware mixing (ensure it uses more than just saved when available)
    const bySource = scored.reduce((m, it) => {
      (m[it.source] ||= []).push(it);
      return m;
    }, {});
    for (const k of Object.keys(bySource)) bySource[k].sort((a,b)=>a.s-b.s);

    // Quotas (adjust dynamically based on availability)
    const want = {
      saved: Math.ceil(limit * 0.5),
      made_for_you: Math.ceil(limit * 0.3),
      top: Math.ceil(limit * 0.15),
      recent: limit // remaining fill
    };

    const pick = [];
    const pushFrom = (arr, n) => {
      for (const it of arr) {
        if (pick.length >= limit) break;
        if (pick.find(p => p.id === it.id)) continue;
        pick.push(it);
        if (--n <= 0) break;
      }
    };

    pushFrom(bySource.saved || [], want.saved);
    pushFrom(bySource.made_for_you || [], want.made_for_you);
    pushFrom(bySource.top || [], want.top);
    if (pick.length < limit) pushFrom(bySource.recent || [], limit - pick.length);

    // If still short, bring in editorial mood playlist tracks (NOT recommendations)
    if (pick.length < limit) {
      const editorial = await fetchEditorialMoodTracks(api, mood, limit * 2);
      const eIds = editorial.map(x => x.id);
      const eDetails = await fetchTrackDetails(api, eIds, market);
      const eArtists = uniq(eIds.flatMap(id => (eDetails.get(id)?.artists || []).map(a => a.id))).filter(Boolean);
      const eGenres = await fetchArtistsGenres(api, eArtists);
      for (const id of eIds) {
        if (pick.length >= limit) break;
        if (pick.find(p => p.id === id)) continue;
        const t = eDetails.get(id); if (!t) continue;
        if (t.popularity < minPop || t.is_playable === false) continue;
        const gset = new Set();
        for (const a of (t.artists || [])) for (const g of (eGenres.get(a.id) || [])) gset.add(g.toLowerCase());
        const sg = scoreByGenres(mood, gset);
        pick.push({ id, uri: t.uri, source: 'editorial_mood', f: null, s: sg - 0.0005 });
      }
    }

    // 6) Final DTO enrich
    const finalIds = pick.map(x => x.id);
    const [finalT, finalF] = await Promise.all([
      fetchTrackDetails(api, finalIds, market),
      fetchAudioFeatures(api, finalIds).catch(() => new Map()),
    ]);

    const tracks = pick
      .map(x => toDTO(finalT.get(x.id), finalF.get(x.id) || x.f || null, x.source))
      .filter(Boolean)
      .slice(0, limit);

    const meta = {
      mood, market,
      counts: {
        pool_total: pool.length,
        returned: tracks.length,
        from_saved: tracks.filter(t => t.source === 'saved').length,
        from_lists: tracks.filter(t => t.source === 'made_for_you').length,
        from_top:   tracks.filter(t => t.source === 'top').length,
        from_recent:tracks.filter(t => t.source === 'recent').length,
        from_editorial: tracks.filter(t => t.source === 'editorial_mood').length,
      }
    };

    cache.set(cacheKey, { ts: Date.now(), tracks, meta });
    return res.json({ tracks, source: 'personal-only-genre', meta });

  } catch (err) {
    const msg = err?.body?.error?.message || err?.message || 'Failed to get recommendations';
    return res.status(200).json({ tracks: [], source: 'fatal-empty', meta: { error: msg } });
  }
});

module.exports = router;
