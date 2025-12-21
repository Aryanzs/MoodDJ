// src/components/SpotifyPlayer.jsx
import { useEffect, useRef, useState } from 'react';
import {
  Music, User, Play, Pause, SkipForward, SkipBack, Volume2,
  Heart, Share, ExternalLink, Loader2, AlertCircle,
  Shuffle, Repeat, PlayCircle, RefreshCw
} from 'lucide-react';

const API_BASE = 'http://127.0.0.1:5000';

// ---- Tailwind-safe theme map (no template strings in classNames) ----
const MOOD_THEMES = {
  happy:     { gradient:'from-yellow-400 via-orange-500 to-red-500',  accentText:'text-yellow-400', accentChipBg:'bg-yellow-400/20', accentChipBgHover:'hover:bg-yellow-400/30', accentBorder:'border-yellow-500/30', softBg:'bg-yellow-500/10' },
  sad:       { gradient:'from-blue-400 via-indigo-500 to-purple-600', accentText:'text-blue-400',   accentChipBg:'bg-blue-400/20',   accentChipBgHover:'hover:bg-blue-400/30',   accentBorder:'border-blue-500/30',   softBg:'bg-blue-500/10' },
  angry:     { gradient:'from-red-500 via-red-600 to-red-700',        accentText:'text-red-400',    accentChipBg:'bg-red-400/20',    accentChipBgHover:'hover:bg-red-400/30',    accentBorder:'border-red-500/30',    softBg:'bg-red-500/10' },
  surprised: { gradient:'from-purple-400 via-pink-500 to-red-500',    accentText:'text-purple-400', accentChipBg:'bg-purple-400/20', accentChipBgHover:'hover:bg-purple-400/30', accentBorder:'border-purple-500/30', softBg:'bg-purple-500/10' },
  fearful:   { gradient:'from-gray-500 via-gray-600 to-gray-700',     accentText:'text-gray-400',   accentChipBg:'bg-gray-400/20',   accentChipBgHover:'hover:bg-gray-400/30',   accentBorder:'border-gray-500/30',   softBg:'bg-gray-500/10' },
  neutral:   { gradient:'from-green-400 via-teal-500 to-cyan-600',    accentText:'text-green-400',  accentChipBg:'bg-green-400/20',  accentChipBgHover:'hover:bg-green-400/30',  accentBorder:'border-green-500/30',  softBg:'bg-green-500/10' },
};

export default function SpotifyPlayer({ playlistMood = 'neutral', detectedMood = 'neutral', expressions = null }) {
  // ---- Auth/User ----
  const [user, setUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(false);

  // ---- Tracks ----
  const [tracks, setTracks] = useState([]);
  const [currentTrack, setCurrentTrack] = useState(null);
  const [trackLoading, setTrackLoading] = useState(false);

  // ---- Player state ----
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);   // ms
  const [duration, setDuration] = useState(0);         // ms
  const [volume, setVolume] = useState(70);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState('off'); // 'off' | 'track' | 'playlist'

  // ---- UI ----
  const [error, setError] = useState(null);
  const [playerExpanded, setPlayerExpanded] = useState(false);

  // ---- Refs/Caches ----
  const trackCache = useRef(new Map());          // mood -> tracks[]
  const lastMoodFetched = useRef(null);
  const progressTimer = useRef(null);
  const pollTimer = useRef(null);

  const theme = MOOD_THEMES[playlistMood] || MOOD_THEMES.neutral;

  // ---- Auth ----
  const handleSpotifyLogin = async () => {
    setAuthLoading(true);
    try {
      window.location.href = `${API_BASE}/auth/spotify/login`;
    } catch (err) {
      setError('Failed to connect to Spotify');
      setAuthLoading(false);
    }
  };

  const fetchUserProfile = async () => {
    const ctl = new AbortController();
    try {
      const res = await fetch(`${API_BASE}/auth/spotify/me`, {
        credentials: 'include',
        signal: ctl.signal,
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.ok) setUser(data.me);
      }
    } catch {
      // ignore
    }
    return () => ctl.abort();
  };

  // ---- Helpers ----
  const joinArtistNames = (artists) =>
    Array.isArray(artists) ? artists.map(a => (a?.name || '')).filter(Boolean).join(', ') : (artists || 'Unknown Artist');

  const pickImage = (album, fallback) =>
    (album?.images?.[0]?.url) || fallback || null;

  // Map backend DTO -> UI track shape this component expects
  const normalizeTracks = (payload) => {
    // Backend returns { tracks: [{ id, uri, name, artists:[{name}], album:{name,images}, duration_ms, ... }] }
    if (payload?.tracks?.length) {
      return payload.tracks
        .filter(Boolean)
        .map(t => ({
          id: t.id,
          uri: t.uri,
          name: t.name || 'Unknown Title',
          artist: joinArtistNames(t.artists) || t.artist || 'Unknown Artist',
          album: t.album?.name || t.album || 'Unknown Album',
          duration: Number.isFinite(t.duration_ms) ? t.duration_ms : (Number.isFinite(t.duration) ? t.duration : 180000),
          image: pickImage(t.album, t.image),
        }));
    }
    // Older fallback { uris: [...] }
    if (Array.isArray(payload?.uris)) {
      return payload.uris.map((uri, i) => ({
        id: (uri?.split(':')[2]) || `${i}`,
        uri,
        name: `Track ${i + 1}`,
        artist: 'Unknown Artist',
        album: 'Unknown Album',
        duration: 180000,
        image: null,
      }));
    }
    return [];
  };

  // ---- Tracks by mood ----
  const fetchMoodTracks = async (mood, options = {}) => {
    const { force = false, resetTrack = false } = options;
    if (!user || !mood) return;
    // cache first
    if (!force && trackCache.current.has(mood)) {
      const cached = trackCache.current.get(mood);
      setTracks(cached);
      if (cached.length && (resetTrack || !currentTrack)) {
        setCurrentTrack(cached[0]);
        setDuration(cached[0].duration);
        setCurrentTime(0);
      }
      return;
    }

    setTrackLoading(true);
    setError(null);
    const ctl = new AbortController();
    try {
      const res = await fetch(`${API_BASE}/api/recommend?limit=20`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        // personal: true ensures priority (Liked -> Made-For-You/Top/Recent -> New)
        body: JSON.stringify({ mood, personal: true }),
        signal: ctl.signal,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to fetch recommendations');

      const list = normalizeTracks(data);
      trackCache.current.set(mood, list);
      setTracks(list);
      if (list.length && (resetTrack || !currentTrack)) {
        setCurrentTrack(list[0]);
        setDuration(list[0].duration);
        setCurrentTime(0);
      }
    } catch (e) {
      setError(`Failed to get ${mood} tracks: ${e.message}`);
    } finally {
      setTrackLoading(false);
    }
    return () => ctl.abort();
  };

  // ---- Playback controls (via backend) ----
  const startProgress = () => {
    stopProgress();
    progressTimer.current = setInterval(() => {
      setCurrentTime(prev => (duration ? Math.min(prev + 1000, duration) : prev + 1000));
    }, 1000);
  };
  const stopProgress = () => {
    if (progressTimer.current) {
      clearInterval(progressTimer.current);
      progressTimer.current = null;
    }
  };

  const playTrack = async (track) => {
    if (!track) return;
    try {
      setError(null);
      setCurrentTrack(track);
      setDuration(track.duration || 0);
      setCurrentTime(0);
      const res = await fetch(`${API_BASE}/api/play`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uris: [track.uri] }),
      });
      if (!res.ok) {
        const m = await res.text();
        throw new Error(m || 'Failed to play track');
      }
      setIsPlaying(true);
      startProgress();
    } catch (e) {
      setError(`Playback error: ${e.message}`);
      setIsPlaying(false);
      stopProgress();
    }
  };

  const togglePlayPause = async () => {
    try {
      setError(null);
      const endpoint = isPlaying ? '/api/pause' : '/api/resume';
      const res = await fetch(`${API_BASE}${endpoint}`, { method: 'POST', credentials: 'include' });
      if (!res.ok) throw new Error('Playback control failed');
      setIsPlaying(prev => !prev);
      if (!isPlaying) startProgress(); else stopProgress();
    } catch (e) {
      setError(e.message);
    }
  };

  const nextTrack = () => {
    if (!tracks.length) return;
    const idx = tracks.findIndex(t => t.id === currentTrack?.id);
    const nextIdx = idx >= 0 ? (idx + 1) % tracks.length : 0;
    playTrack(tracks[nextIdx]);
  };

  const previousTrack = () => {
    if (!tracks.length) return;
    const idx = tracks.findIndex(t => t.id === currentTrack?.id);
    const prevIdx = idx > 0 ? idx - 1 : tracks.length - 1;
    playTrack(tracks[prevIdx]);
  };

  const toggleShuffle = async () => {
    try { await fetch(`${API_BASE}/api/shuffle?state=${!shuffle}`, { method: 'POST', credentials: 'include' }); } catch {}
    setShuffle(s => !s);
  };

  const cycleRepeat = async () => {
    const next = repeat === 'off' ? 'playlist' : repeat === 'playlist' ? 'track' : 'off';
    try { await fetch(`${API_BASE}/api/repeat?state=${next}`, { method: 'POST', credentials: 'include' }); } catch {}
    setRepeat(next);
  };

  const onVolumeChange = async (v) => {
    const vol = Math.max(0, Math.min(100, v));
    setVolume(vol);
    try { await fetch(`${API_BASE}/api/volume?value=${vol}`, { method: 'POST', credentials: 'include' }); } catch {}
  };

  // ---- Poll current playback (optional, if backend route exists) ----
  const startPollingPlayer = () => {
    stopPollingPlayer();
    pollTimer.current = setInterval(async () => {
      try {
        const res = await fetch(`${API_BASE}/api/player`, { credentials: 'include' });
        if (!res.ok) return;
        const data = await res.json();
        if (!data) return;

        if (typeof data.is_playing === 'boolean') setIsPlaying(data.is_playing);
        if (Number.isFinite(data.progress_ms)) setCurrentTime(data.progress_ms);
        if (Number.isFinite(data.item?.duration_ms)) setDuration(data.item.duration_ms);

        if (data.item?.id && data.item.id !== currentTrack?.id) {
          const meta = {
            id: data.item.id,
            uri: data.item.uri || `spotify:track:${data.item.id}`,
            name: data.item.name || 'Unknown Title',
            artist: joinArtistNames(data.item.artists),
            album: data.item.album?.name || 'Unknown Album',
            duration: data.item.duration_ms || 0,
            image: data.item.album?.images?.[0]?.url || null,
          };
          setCurrentTrack(meta);
          setDuration(meta.duration);
        }
      } catch { /* ignore */ }
    }, 2000);
  };
  const stopPollingPlayer = () => {
    if (pollTimer.current) {
      clearInterval(pollTimer.current);
      pollTimer.current = null;
    }
  };

  // ---- Effects ----
  useEffect(() => { fetchUserProfile(); }, []);
  useEffect(() => {
    if (!user) return;
    if (playlistMood && playlistMood !== lastMoodFetched.current) {
      lastMoodFetched.current = playlistMood;
      const t = setTimeout(() => fetchMoodTracks(playlistMood, { resetTrack: true }), 250);
      return () => clearTimeout(t);
    }
  }, [playlistMood, user]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    startPollingPlayer();
    return () => { stopPollingPlayer(); stopProgress(); };
  }, []);
  useEffect(() => { if (!isPlaying) stopProgress(); }, [isPlaying]);

  const formatTime = (ms) => {
    const total = Math.max(0, Math.floor((ms || 0) / 1000));
    const m = Math.floor(total / 60);
    const s = `${total % 60}`.padStart(2, '0');
    return `${m}:${s}`;
  };

  // ---- Render ----
  if (!user) {
    return (
      <div className="bg-gradient-to-br from-gray-900 to-gray-800 rounded-2xl p-8 shadow-2xl border border-gray-700">
        <div className="text-center">
          <div className="w-20 h-20 bg-green-500/20 rounded-full flex items-center justify-center mx-auto mb-6">
            <Music className="w-10 h-10 text-green-400" />
          </div>
          <h3 className="text-2xl font-bold text-white mb-3">Connect to Spotify</h3>
          <p className="text-gray-400 mb-8 max-w-md mx-auto">
            Connect your Spotify account to get personalized music recommendations based on your detected mood.
          </p>
          <button
            onClick={handleSpotifyLogin}
            disabled={authLoading}
            className="bg-green-500 hover:bg-green-600 disabled:bg-green-600 disabled:cursor-not-allowed text-white font-bold px-8 py-4 rounded-full transition-all duration-200 transform hover:scale-105 shadow-lg flex items-center gap-3 mx-auto"
          >
            {authLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : <Music className="w-5 h-5" />}
            {authLoading ? 'Connecting...' : 'Connect Spotify'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className={`bg-gradient-to-r ${theme.gradient} rounded-2xl p-6 shadow-2xl`}>
        <div className="flex items-center justify-between text-white">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 bg-white/20 rounded-xl flex items-center justify-center backdrop-blur-sm">
              <Music className="w-7 h-7" />
            </div>
            <div>
              <h2 className="text-2xl font-bold">Spotify Player</h2>
              <p className="text-white/80">Music for your {playlistMood} mood</p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="text-right">
              <div className="font-medium">{user.display_name}</div>
              <div className="text-sm text-white/70">Connected</div>
            </div>
            <div className="w-10 h-10 bg-white/20 rounded-full flex items-center justify-center">
              <User className="w-5 h-5" />
            </div>
          </div>
        </div>
      </div>

      {/* Error */}
      {error && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-4 flex items-center gap-3">
          <AlertCircle className="w-5 h-5 text-red-400 flex-shrink-0" />
          <p className="text-red-400 text-sm">{error}</p>
          <button onClick={() => setError(null)} className="ml-auto text-red-400 hover:text-red-300">×</button>
        </div>
      )}

      {/* Player */}
      <div className="bg-gradient-to-br from-gray-900 to-gray-800 rounded-2xl shadow-2xl border border-gray-700 overflow-hidden">
        {/* Current Track */}
        {currentTrack && (
          <div className={`bg-gradient-to-r ${theme.gradient} p-6`}>
            <div className="flex items-center gap-4 text-white">
              <div className="w-16 h-16 bg-white/20 rounded-xl flex items-center justify-center backdrop-blur-sm overflow-hidden">
                {currentTrack.image ? (
                  <img src={currentTrack.image} alt="album art" className="w-full h-full object-cover rounded-xl" />
                ) : (
                  <Music className="w-8 h-8" />
                )}
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="text-lg font-bold truncate">{currentTrack.name}</h3>
                <p className="text-white/80 truncate">{currentTrack.artist}</p>
                <p className="text-sm text-white/60 truncate">{currentTrack.album}</p>
              </div>
              <div className="flex gap-2">
                <button className="w-10 h-10 bg-white/20 hover:bg-white/30 rounded-full flex items-center justify-center transition-colors" title="Like">
                  <Heart className="w-5 h-5" />
                </button>
                <button className="w-10 h-10 bg-white/20 hover:bg-white/30 rounded-full flex items-center justify-center transition-colors" title="Share">
                  <Share className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Progress */}
            <div className="mt-4 space-y-2">
              <div className="h-1 bg-white/20 rounded-full overflow-hidden">
                <div
                  className="h-full bg-white/80 transition-all duration-300"
                  style={{ width: `${duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0}%` }}
                />
              </div>
              <div className="flex justify-between text-xs text-white/60">
                <span>{formatTime(currentTime)}</span>
                <span>{formatTime(duration)}</span>
              </div>
            </div>
          </div>
        )}

        {/* Controls */}
        <div className="p-6">
          <div className="flex items-center justify-center gap-4 mb-6">
            <button
              onClick={toggleShuffle}
              className={`p-2 rounded-lg transition-colors ${shuffle ? `${theme.accentChipBg} ${theme.accentText}` : 'text-gray-400 hover:text-white'}`}
              title="Shuffle"
            >
              <Shuffle className="w-5 h-5" />
            </button>

            <button
              onClick={previousTrack}
              disabled={!tracks.length}
              className="p-3 text-white hover:text-gray-300 disabled:text-gray-600 disabled:cursor-not-allowed transition-colors"
              title="Previous"
            >
              <SkipBack className="w-6 h-6" />
            </button>

            <button
              onClick={togglePlayPause}
              disabled={!currentTrack}
              className={`w-14 h-14 bg-gradient-to-r ${theme.gradient} hover:shadow-lg disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-full flex items-center justify-center transition-all duration-200 transform hover:scale-105`}
              title={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? <Pause className="w-7 h-7" /> : <Play className="w-7 h-7" />}
            </button>

            <button
              onClick={nextTrack}
              disabled={!tracks.length}
              className="p-3 text-white hover:text-gray-300 disabled:text-gray-600 disabled:cursor-not-allowed transition-colors"
              title="Next"
            >
              <SkipForward className="w-6 h-6" />
            </button>

            <button
              onClick={cycleRepeat}
              className={`p-2 rounded-lg transition-colors ${repeat !== 'off' ? `${theme.accentChipBg} ${theme.accentText}` : 'text-gray-400 hover:text-white'}`}
              title={`Repeat: ${repeat}`}
            >
              <Repeat className="w-5 h-5" />
            </button>
          </div>

          {/* Volume */}
          <div className="flex items-center gap-3 mb-6">
            <Volume2 className="w-5 h-5 text-gray-400" />
            <input
              type="range"
              min="0"
              max="100"
              value={volume}
              onChange={(e) => onVolumeChange(parseInt(e.target.value, 10))}
              aria-label="Volume"
              className="flex-1 accent-white"
            />
            <span className="text-sm text-gray-400 w-10 text-right">{volume}%</span>
          </div>

          {/* Track actions */}
          <div className="flex gap-3 justify-center">
            <button
              onClick={() => fetchMoodTracks(playlistMood, { force: true })}
              disabled={trackLoading}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg transition-colors font-medium ${theme.accentChipBg} ${theme.accentChipBgHover} ${theme.accentText} disabled:opacity-50 disabled:cursor-not-allowed`}
              title="Refresh Tracks"
            >
              {trackLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
              {trackLoading ? 'Loading...' : 'Refresh Tracks'}
            </button>

            <button
              onClick={() => setPlayerExpanded(v => !v)}
              className="flex items-center gap-2 px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white rounded-lg transition-colors font-medium"
              title="Toggle Playlist"
            >
              <PlayCircle className="w-4 h-4" />
              {playerExpanded ? 'Hide' : 'Show'} Playlist
            </button>
          </div>
        </div>

        {/* Playlist */}
        {playerExpanded && (
          <div className="border-t border-gray-700 bg-gray-800/50">
            <div className="p-4">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-bold text-white">
                  {playlistMood.charAt(0).toUpperCase() + playlistMood.slice(1)} Playlist
                </h3>
                <div className={`px-3 py-1 rounded-full text-sm font-medium ${theme.accentChipBg} ${theme.accentText}`}>
                  {tracks.length} tracks
                </div>
              </div>

              {!tracks.length ? (
                <div className="text-center py-8">
                  <Music className="w-12 h-12 text-gray-600 mx-auto mb-3" />
                  <p className="text-gray-400">No tracks loaded</p>
                  <button
                    onClick={() => fetchMoodTracks(playlistMood, { force: true })}
                    className="mt-3 px-4 py-2 bg-white/10 hover:bg-white/20 text-white rounded-lg transition-colors"
                  >
                    Load Tracks
                  </button>
                </div>
              ) : (
                <div className="space-y-2 max-h-64 overflow-y-auto">
                  {tracks.map((track, index) => {
                    const isActive = currentTrack?.id === track.id;
                    return (
                      <div
                        key={`${track.id}-${index}`}
                        className={`flex items-center gap-3 p-3 rounded-lg transition-colors cursor-pointer
                          ${isActive ? `${theme.accentChipBg} ${theme.accentBorder} border` : 'bg-gray-800/50 hover:bg-gray-700/50'}`}
                        onClick={() => playTrack(track)}
                      >
                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center text-sm font-bold
                          ${isActive ? 'bg-white text-gray-900' : 'bg-gray-600 text-gray-200'}`}>
                          {isActive && isPlaying ? <Pause className="w-4 h-4" /> : index + 1}
                        </div>

                        <div className="flex-1 min-w-0">
                          <div className="text-white font-medium truncate">{track.name}</div>
                          <div className="text-gray-400 text-sm truncate">{track.artist}</div>
                        </div>

                        <div className="flex items-center gap-2">
                          <span className="text-gray-400 text-sm">{formatTime(track.duration)}</span>
                          <a
                            href={`https://open.spotify.com/track/${track.id}`}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="p-2 text-gray-400 hover:text-white transition-colors"
                            title="Open in Spotify"
                          >
                            <ExternalLink className="w-4 h-4" />
                          </a>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Quick Stats */}
      <div className="grid grid-cols-3 gap-4">
        <div className={`rounded-xl p-4 text-center border ${theme.softBg} ${theme.accentBorder}`}>
          <div className={`text-2xl font-bold ${theme.accentText}`}>{tracks.length}</div>
          <div className="text-sm text-gray-400">Tracks</div>
        </div>
        <div className={`rounded-xl p-4 text-center border ${theme.softBg} ${theme.accentBorder}`}>
          <div className={`text-2xl font-bold capitalize ${theme.accentText}`}>{playlistMood}</div>
          <div className="text-sm text-gray-400">Playlist Mood</div>
        </div>
        <div className={`rounded-xl p-4 text-center border ${theme.softBg} ${theme.accentBorder}`}>
          <div className={`text-2xl font-bold ${theme.accentText}`}>
            {expressions ? Math.round(Math.max(...Object.values(expressions)) * 100) : 0}%
          </div>
          <div className="text-sm text-gray-400">Confidence</div>
        </div>
      </div>
      {detectedMood !== playlistMood && (
        <div className="text-sm text-gray-400 text-center">
          Detected mood is <span className="capitalize text-white">{detectedMood}</span>. Playlist is set to{' '}
          <span className="capitalize text-white">{playlistMood}</span>.
        </div>
      )}
    </div>
  );
}
