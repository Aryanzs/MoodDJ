// server/src/routes/test.js
const { Router } = require('express');
const { makeSpotifyApi, ensureFresh } = require('../spotify');

const router = Router();

/** Helper to call an API method and capture errors without crashing the whole test. */
async function tryApi(label, fn) {
  try {
    const data = await fn();
    return { ok: true, label, data };
  } catch (e) {
    const code = e?.statusCode || 500;
    const msg  = e?.body?.error?.message || e?.message || 'Unknown error';
    return { ok: false, label, error: { code, message: msg } };
  }
}

/** Tiny helpers to keep response small but informative */
const summarizeTracks = (arr = [], take = 5) =>
  arr.slice(0, take).map(t => ({
    id: t.id,
    uri: t.uri,
    name: t.name,
    artists: (t.artists || []).map(a => a.name).join(', '),
  }));

const summarizePlaylistItems = (items = [], take = 5) =>
  items.slice(0, take).map(it => ({
    id: it?.track?.id,
    uri: it?.track?.uri,
    name: it?.track?.name,
    artists: (it?.track?.artists || []).map(a => a.name).join(', '),
  }));

const summarizePlaylists = (pls = [], take = 5) =>
  pls.slice(0, take).map(p => ({
    id: p.id,
    name: p.name,
    owner: p.owner?.display_name || p.owner?.id,
    tracks: p.tracks?.total,
    isSpotifyOwned: p.owner?.id === 'spotify',
  }));

/**
 * GET /api/test
 * Query params:
 *  - limit   number of items to fetch (default 5)
 *  - mood    used only for a demo recommendations call (default "neutral")
 *  - q       search query to try (default "pop")
 *
 * Requires you to be authenticated (cookies set), otherwise returns 401.
 */
router.get('/test', async (req, res) => {
  const { access, refresh } = req.cookies || {};
  if (!refresh && !access) return res.status(401).json({ error: 'Not authenticated' });

  const limit = Math.min(Math.max(parseInt(req.query.limit || '5', 10), 1), 20);
  const mood = (req.query.mood || 'neutral').toLowerCase();
  const q    = req.query.q || 'pop';

  try {
    const api = await ensureFresh(makeSpotifyApi(access, refresh));

    // Identify user (handy for market & debugging)
    const meR = await tryApi('me', () => api.getMe());
    const me  = meR.ok ? meR.data.body : null;
    const market = me?.country || 'from_token';

    // Devices (so you can see if playback would work)
    const devicesR = await tryApi('devices', () => api.getMyDevices());

    // Top artists / tracks (medium term is a nice default)
    const topArtistsR = await tryApi('topArtists', () =>
      api.getMyTopArtists({ limit, time_range: 'medium_term' })
    );
    const topTracksR = await tryApi('topTracks', () =>
      api.getMyTopTracks({ limit, time_range: 'medium_term' })
    );

    // Recently played
    const recentR = await tryApi('recent', () =>
      api.getMyRecentlyPlayedTracks({ limit })
    );

    // Saved (Liked) tracks
    const savedR = await tryApi('savedTracks', () =>
      api.getMySavedTracks({ limit })
    );

    // Your playlists (first page)
    const playlistsR = await tryApi('playlists', () =>
      api.getUserPlaylists(me?.id, { limit: Math.max(limit, 10) })
    );

    // Demo: a simple recommendation call you can tweak
    // (we'll just seed with pop or top artist/track if available)
    const seedArtist = topArtistsR.ok && topArtistsR.data.body.items[0]?.id;
    const seedTrack  = topTracksR.ok  && topTracksR.data.body.items[0]?.id;

    const demoRecsR = await tryApi('recommendations', () =>
      api.getRecommendations({
        limit,
        market,
        min_popularity: 30,
        seed_genres: seedArtist || seedTrack ? undefined : 'pop',
        seed_artists: seedArtist ? seedArtist : undefined,
        seed_tracks:  seedTrack  ? seedTrack  : undefined,
        // a very light mood mapping just to show how you'd pass features:
        ...(mood === 'happy'   ? { target_valence: 0.8, target_energy: 0.7 } : {}),
        ...(mood === 'sad'     ? { max_valence: 0.5,  max_energy: 0.6 }      : {}),
        ...(mood === 'angry'   ? { max_valence: 0.5,  target_energy: 0.9 }   : {}),
        ...(mood === 'neutral' ? { target_valence: 0.5, target_energy: 0.5 } : {}),
      })
    );

    // Demo: a basic search
    const searchR = await tryApi('search', () =>
      api.searchTracks(q, { limit })
    );

    // Demo: audio features for something (take recent + top track ids)
    const idsForFeatures = [
      ...(recentR.ok ? (recentR.data.body.items || []).map(it => it.track?.id) : []),
      ...(topTracksR.ok ? (topTracksR.data.body.items || []).map(t => t.id) : []),
    ].filter(Boolean).slice(0, 5);

    const featuresR = idsForFeatures.length
      ? await tryApi('audioFeatures', () => api.getAudioFeaturesForTracks(idsForFeatures))
      : { ok: true, label: 'audioFeatures', data: { body: { audio_features: [] } } };

    // Optional: peek into a Spotify-owned playlist (public)
    const tthR = await tryApi('playlist_TodaysTopHits', () =>
      api.getPlaylistTracks('37i9dQZF1DXcBWIGoYBM5M', { limit: 5 })
    );

    // Build a compact response for learning
    return res.json({
      ok: true,
      tips: [
        'Use this route to see shapes of responses & which scopes you need.',
        'If something shows { ok:false, error:{code:403, message:"Insufficient client scope"} } — add that scope and re-auth.',
        'Use the query params: /api/test?limit=5&mood=happy&q=lofi',
      ],
      me: meR.ok ? {
        id: me.id, display_name: me.display_name, country: me.country, product: me.product,
        images: (me.images || []).map(i => i.url)
      } : meR,
      scopesNote: 'Scopes are granted at login; you control them in src/routes/auth.js',
      devices: devicesR.ok ? devicesR.data.body.devices : devicesR,
      topArtists: topArtistsR.ok ? (topArtistsR.data.body.items || []).map(a => ({ id: a.id, name: a.name })) : topArtistsR,
      topTracks: topTracksR.ok ? summarizeTracks(topTracksR.data.body.items || [], limit) : topTracksR,
      recentlyPlayed: recentR.ok ? summarizeTracks((recentR.data.body.items || []).map(it => it.track), limit) : recentR,
      savedTracks: savedR.ok ? summarizeTracks((savedR.data.body.items || []).map(it => it.track), limit) : savedR,
      playlists: playlistsR.ok ? summarizePlaylists(playlistsR.data.body.items || [], 10) : playlistsR,
      demoRecommendations: demoRecsR.ok
        ? summarizeTracks(demoRecsR.data.body.tracks || [], limit)
        : demoRecsR,
      demoSearch: searchR.ok
        ? summarizeTracks(searchR.data.body.tracks?.items || [], limit)
        : searchR,
      audioFeatures: featuresR.ok ? (featuresR.data.body.audio_features || []).map(f => ({
        id: f.id, danceability: f.danceability, energy: f.energy, valence: f.valence, tempo: f.tempo
      })) : featuresR,
      samplePublicPlaylist: tthR.ok ? summarizePlaylistItems(tthR.data.body.items || [], 5) : tthR,
    });
  } catch (err) {
    const code = err?.statusCode || 500;
    const msg  = err?.body?.error?.message || err?.message || 'Test route failed';
    return res.status(code).json({ ok: false, error: { code, message: msg } });
  }
});

module.exports = router;
