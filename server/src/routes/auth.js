// src/routes/auth.js
const { Router } = require('express');
const { makeSpotifyApi, ensureFresh } = require('../spotify');

const router = Router();

// Minimum scopes for MVP: identify user, read/modify playback, streaming, edit private playlists
const SCOPES = [
  'user-read-email',
  'user-read-private',
  'user-read-playback-state',
  'user-modify-playback-state',
  'streaming',
  'playlist-modify-private',
  'user-top-read',
  'user-read-recently-played',
    'user-library-read',           // ← Missing: for liked songs
  'user-read-recently-played',   // ← Missing: for recent tracks
  'user-top-read',              // ← Missing: for top tracks
    'playlist-read-collaborative',


];

// If you want to override the post-login redirect, set SPA_REDIRECT in .env
// e.g. SPA_REDIRECT=http://127.0.0.1:5173
const SPA_REDIRECT = process.env.SPA_REDIRECT || 'http://127.0.0.1:5173';

// Step 1: send user to Spotify’s login/consent page
router.get('/login', (req, res) => {
  const api = makeSpotifyApi();
  const state = Math.random().toString(36).slice(2);
  const authUrl = api.createAuthorizeURL(SCOPES, state);

  // store state to protect against CSRF
  res.cookie('oauth_state', state, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
  });

  return res.redirect(authUrl);
});

// Step 2: Spotify redirects back here with ?code=...
router.get('/callback', async (req, res) => {
  const { code, state } = req.query;
  const stateCookie = req.cookies?.oauth_state;

  if (!code || !state || state !== stateCookie) {
    return res.status(400).send('Invalid OAuth state');
  }

  try {
    const api = makeSpotifyApi();
    const data = await api.authorizationCodeGrant(code);
    const { access_token, refresh_token, expires_in } = data.body;

    // store tokens in httpOnly cookies (MVP). Later you can move to DB/JWT.
    res.cookie('access', access_token, {
      httpOnly: true,
      maxAge: expires_in * 1000, // ~1 hour
      sameSite: 'lax',
      path: '/',
    });
    res.cookie('refresh', refresh_token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
    });

    // clear state cookie
    res.clearCookie('oauth_state', { path: '/' });

    // IMPORTANT: redirect to 127.0.0.1 so cookies are first-party with your SPA
    return res.redirect(SPA_REDIRECT);
  } catch (err) {
    console.error('OAuth failed:', err?.body || err);
    return res.status(500).send('OAuth failed');
  }
});

// Convenience: check if we’re authed and return Spotify profile
router.get('/me', async (req, res) => {
  const { access, refresh } = req.cookies || {};
  if (!refresh) return res.status(401).json({ ok: false });

  try {
    // ensureFresh() will refresh the access token when needed
    const api = await ensureFresh(makeSpotifyApi(access, refresh));
    const me = await api.getMe();

    // If you later need the access token for the Web Playback SDK:
    // const freshAccess = api.getAccessToken();

    return res.json({ ok: true, me: me.body });
  } catch (err) {
    const status = err.statusCode || 401;
    const message = err.body?.error?.message || 'Auth failed';
    return res.status(status).json({ ok: false, error: message });
  }
});

module.exports = router;
