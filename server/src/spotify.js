// src/spotify.js
const SpotifyWebApi = require('spotify-web-api-node');

function makeSpotifyApi(access, refresh) {
  const api = new SpotifyWebApi({
    clientId:     process.env.SPOTIFY_CLIENT_ID,
    clientSecret: process.env.SPOTIFY_CLIENT_SECRET,
    redirectUri:  process.env.SPOTIFY_REDIRECT_URI, // must be 127.0.0.1 form
  });
  if (access)  api.setAccessToken(access);
  if (refresh) api.setRefreshToken(refresh);
  return api;
}

// keep the access token fresh using the refresh token
async function ensureFresh(api) {
  try {
    await api.getMe();            // succeeds if access token valid
    return api;
  } catch {
    const data = await api.refreshAccessToken();
    api.setAccessToken(data.body.access_token);
    return api;
  }
}

module.exports = { makeSpotifyApi, ensureFresh };
