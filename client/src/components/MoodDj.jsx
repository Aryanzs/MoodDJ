// src/components/MoodDJ.jsx
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Music, Brain, Zap, TrendingUp, Activity, Sparkles } from 'lucide-react';
import MoodDetection from './MoodDetection';
import SpotifyPlayer from './SpotifyPlayer';

// Display meta for cards
const MOOD_ANALYTICS = {
  happy:    { emoji: '😊', color: 'yellow', description: 'Upbeat and energetic' },
  sad:      { emoji: '😢', color: 'blue',   description: 'Melancholic and reflective' },
  angry:    { emoji: '😠', color: 'red',    description: 'Intense and powerful' },
  surprised:{ emoji: '😲', color: 'purple', description: 'Dynamic and unexpected' },
  fearful:  { emoji: '😨', color: 'gray',   description: 'Atmospheric and mysterious' },
  neutral:  { emoji: '😐', color: 'green',  description: 'Balanced and calm' },
};

// Soft, full-page gradient wash that reacts to mood
const GRADIENT_BACKGROUNDS = {
  happy:     'from-yellow-400/20 via-orange-500/20 to-red-500/20',
  sad:       'from-blue-400/20 via-indigo-500/20 to-purple-600/20',
  angry:     'from-red-500/20 via-red-600/20 to-red-700/20',
  surprised: 'from-purple-400/20 via-pink-500/20 to-red-500/20',
  fearful:   'from-gray-500/20 via-gray-600/20 to-gray-700/20',
  neutral:   'from-green-400/20 via-teal-500/20 to-cyan-600/20',
};

export default function MoodDJ() {
  // Core state
  const [currentMood, setCurrentMood] = useState('neutral');
  const [playlistMood, setPlaylistMood] = useState('neutral');
  const [expressions, setExpressions] = useState(null);
  const [moodHistory, setMoodHistory] = useState([]); // [{mood, timestamp, confidence}]
  const [sessionStart] = useState(() => Date.now());
  const [moodChanges, setMoodChanges] = useState(0);
  const [autoSwitchPlaylist, setAutoSwitchPlaylist] = useState(true);
  const [moodNotice, setMoodNotice] = useState(null);

  // UI state
  const [activeView, setActiveView] = useState('dashboard'); // 'dashboard' | 'detection' | 'player'
  const [animateTransition, setAnimateTransition] = useState(false);
  const [nowTs, setNowTs] = useState(Date.now()); // tick for session timer
  const pulseTimerRef = useRef(null);
  const noticeTimerRef = useRef(null);

  // ---- Derived values ----
  const currentMoodData = MOOD_ANALYTICS[currentMood] || MOOD_ANALYTICS.neutral;
  const noticeMoodData = moodNotice
    ? (MOOD_ANALYTICS[moodNotice.mood] || MOOD_ANALYTICS.neutral)
    : null;

  const topMood = useMemo(() => {
    if (!moodHistory.length) return 'neutral';
    const counts = moodHistory.reduce((acc, { mood }) => {
      acc[mood] = (acc[mood] || 0) + 1;
      return acc;
    }, {});
    return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
  }, [moodHistory]);

  const sessionDuration = useMemo(() => {
    const diff = Math.max(0, nowTs - sessionStart);
    const m = Math.floor(diff / 60000);
    const s = Math.floor((diff % 60000) / 1000).toString().padStart(2, '0');
    return `${m}:${s}`;
  }, [nowTs, sessionStart]);

  const currentConfidence = useMemo(() => {
    if (!expressions) return 0;
    const vals = Object.values(expressions);
    if (!vals.length) return 0;
    return Math.round(Math.max(...vals) * 100);
  }, [expressions]);

  // ---- Effects ----
  // Smooth timer tick for the session clock
  useEffect(() => {
    const t = setInterval(() => setNowTs(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // Small quality-of-life touch
  useEffect(() => {
    document.title = `MoodDJ — ${currentMood}`;
  }, [currentMood]);

  useEffect(() => {
    if (!moodNotice) return;
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => {
      setMoodNotice(null);
    }, 9000);
    return () => clearTimeout(noticeTimerRef.current);
  }, [moodNotice]);

  useEffect(() => {
    return () => {
      if (pulseTimerRef.current) clearTimeout(pulseTimerRef.current);
    };
  }, []);

  // ---- Handlers passed to MoodDetection ----
  const handleExpressionsChange = useCallback((newExpressions) => {
    setExpressions(newExpressions);
  }, []);

  const handleMoodChange = useCallback((newMood) => {
    if (!newMood || newMood === currentMood) return;

    // subtle pulse on change
    setAnimateTransition(true);
    if (pulseTimerRef.current) clearTimeout(pulseTimerRef.current);
    pulseTimerRef.current = setTimeout(() => setAnimateTransition(false), 450);

    // compute confidence snapshot from the latest expressions (if any)
    const conf = expressions
      ? Math.max(...Object.values(expressions))
      : 0;

    // build next history (keep last 9 + new = 10)
    setMoodHistory((prev) => {
      const next = [...prev.slice(-9), { mood: newMood, timestamp: Date.now(), confidence: conf }];
      return next;
    });

    // increment changes counter
    setMoodChanges((c) => c + 1);

    // update current mood last so downstream UI reads fresh values
    setCurrentMood(newMood);

    if (autoSwitchPlaylist) {
      setPlaylistMood(newMood);
    }
    setMoodNotice({
      id: Date.now(),
      mood: newMood,
      autoApplied: autoSwitchPlaylist,
    });
  }, [currentMood, expressions, autoSwitchPlaylist]);

  // ---- Helpers ----
  const timeAgo = (ts) => {
    const diff = Math.max(0, Date.now() - ts);
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ago`;
  };

  return (
    <div className={`min-h-screen bg-gradient-to-br from-gray-950 via-gray-900 to-blue-950 transition-all duration-700 ${animateTransition ? 'animate-pulse' : ''}`}>
      {/* Reactive ambience layer */}
      <div className={`fixed inset-0 bg-gradient-to-br ${GRADIENT_BACKGROUNDS[currentMood]} transition-all duration-700 pointer-events-none`} />

      {/* Header */}
      <header className="relative z-10 bg-gray-900/70 backdrop-blur-lg border-b border-gray-700/50 sticky top-0">
        <div className="max-w-7xl mx-auto px-6 py-4">
          <div className="flex items-center justify-between">
            {/* Brand */}
            <div className="flex items-center gap-4">
              <div className="relative">
                <div className="w-12 h-12 bg-gradient-to-br from-blue-500 to-purple-600 rounded-2xl flex items-center justify-center shadow-lg">
                  <Music className="w-7 h-7 text-white" />
                </div>
                <div className="absolute -top-1 -right-1 w-4 h-4 bg-green-400 rounded-full animate-pulse" />
              </div>
              <div>
                <h1 className="text-3xl font-bold text-white">MoodDJ</h1>
                <p className="text-sm text-gray-400">AI-Powered Emotional Music Experience</p>
              </div>
            </div>

            {/* Nav */}
            <nav className="flex items-center gap-2">
              <button
                onClick={() => setActiveView('dashboard')}
                className={`px-4 py-2 rounded-xl font-medium transition-all
                  ${activeView === 'dashboard' ? 'bg-blue-600 text-white shadow-lg' : 'text-gray-400 hover:text-white hover:bg-gray-800'}`}
              >
                Dashboard
              </button>
              <button
                onClick={() => setActiveView('detection')}
                className={`px-4 py-2 rounded-xl font-medium transition-all
                  ${activeView === 'detection' ? 'bg-purple-600 text-white shadow-lg' : 'text-gray-400 hover:text-white hover:bg-gray-800'}`}
              >
                Detection
              </button>
              <button
                onClick={() => setActiveView('player')}
                className={`px-4 py-2 rounded-xl font-medium transition-all
                  ${activeView === 'player' ? 'bg-green-600 text-white shadow-lg' : 'text-gray-400 hover:text-white hover:bg-gray-800'}`}
              >
                Player
              </button>
            </nav>
          </div>
        </div>
      </header>

      {/* Main */}
      <main className="relative z-10 max-w-7xl mx-auto px-6 py-8">
        {moodNotice && (
          <div className="mb-6 bg-gray-900/70 border border-blue-500/40 rounded-2xl p-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between shadow-lg">
            <div className="flex items-center gap-3">
              <span className="text-2xl">{noticeMoodData?.emoji}</span>
              <div>
                <div className="text-white font-semibold">
                  New mood detected: <span className="capitalize">{moodNotice.mood}</span>
                </div>
                <div className="text-sm text-gray-400">
                  {moodNotice.autoApplied
                    ? 'Playlist updated automatically.'
                    : 'Want to switch the playlist to match?'}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {!moodNotice.autoApplied && (
                <button
                  onClick={() => {
                    setPlaylistMood(moodNotice.mood);
                    setMoodNotice(null);
                  }}
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium transition-colors"
                >
                  Switch playlist
                </button>
              )}
              <button
                onClick={() => setMoodNotice(null)}
                className="px-4 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 text-white text-sm font-medium transition-colors"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
        {/* DASHBOARD */}
        {activeView === 'dashboard' && (
          <div className="space-y-8">
            {/* Current Status */}
            <section className="bg-gray-900/60 backdrop-blur-lg rounded-3xl p-8 border border-gray-700/50 shadow-2xl">
              <div className="text-center mb-8">
                <div className="inline-flex items-center gap-4 p-6 bg-gradient-to-r from-blue-600 to-purple-600 rounded-2xl shadow-xl">
                  <span className="text-4xl">{currentMoodData.emoji}</span>
                  <div className="text-left">
                    <div className="text-3xl font-bold text-white capitalize">{currentMood}</div>
                    <div className="text-blue-100">{currentMoodData.description}</div>
                  </div>
                  <Sparkles className="w-8 h-8 text-yellow-300 animate-pulse" />
                </div>
                <p className="text-gray-400 mt-4 text-lg">Current mood detected and music matched</p>
              </div>

              {/* Quick Stats */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-6">
                <div className="bg-gray-800/50 rounded-2xl p-6 text-center border border-gray-600/50">
                  <Activity className="w-8 h-8 text-blue-400 mx-auto mb-3" />
                  <div className="text-2xl font-bold text-white">{sessionDuration}</div>
                  <div className="text-sm text-gray-400">Session Time</div>
                </div>

                <div className="bg-gray-800/50 rounded-2xl p-6 text-center border border-gray-600/50">
                  <TrendingUp className="w-8 h-8 text-green-400 mx-auto mb-3" />
                  <div className="text-2xl font-bold text-white">{moodChanges}</div>
                  <div className="text-sm text-gray-400">Mood Changes</div>
                </div>

                <div className="bg-gray-800/50 rounded-2xl p-6 text-center border border-gray-600/50">
                  <Brain className="w-8 h-8 text-purple-400 mx-auto mb-3" />
                  <div className="text-2xl font-bold text-white capitalize">{topMood}</div>
                  <div className="text-sm text-gray-400">Dominant Mood</div>
                </div>

                <div className="bg-gray-800/50 rounded-2xl p-6 text-center border border-gray-600/50">
                  <Zap className="w-8 h-8 text-yellow-400 mx-auto mb-3" />
                  <div className="text-2xl font-bold text-white">{currentConfidence}%</div>
                  <div className="text-sm text-gray-400">Confidence</div>
                </div>
              </div>
            </section>

            {/* Mood Timeline */}
            {moodHistory.length > 0 && (
              <section className="bg-gray-900/60 backdrop-blur-lg rounded-3xl p-8 border border-gray-700/50 shadow-2xl">
                <h3 className="text-2xl font-bold text-white mb-6 flex items-center gap-3">
                  <TrendingUp className="w-6 h-6 text-blue-400" />
                  Mood Timeline
                </h3>

                <div className="relative">
                  <div className="absolute left-6 top-0 bottom-0 w-px bg-gradient-to-b from-blue-500 to-purple-500" />
                  <div className="space-y-4">
                    {moodHistory.slice(-5).reverse().map((entry) => {
                      const moodData = MOOD_ANALYTICS[entry.mood] || MOOD_ANALYTICS.neutral;
                      return (
                        <div key={`${entry.timestamp}-${entry.mood}`} className="flex items-center gap-4 relative">
                          <div className="w-12 h-12 bg-gray-800 rounded-full flex items-center justify-center border-2 border-blue-500 relative z-10">
                            <span className="text-xl">{moodData.emoji}</span>
                          </div>
                          <div className="flex-1 bg-gray-800/50 rounded-xl p-4">
                            <div className="flex items-center justify-between">
                              <div>
                                <div className="font-medium text-white capitalize">{entry.mood}</div>
                                <div className="text-sm text-gray-400">{moodData.description}</div>
                              </div>
                              <div className="text-right">
                                <div className="text-sm text-gray-300">{timeAgo(entry.timestamp)}</div>
                                <div className="text-xs text-gray-500">{Math.round((entry.confidence || 0) * 100)}% confidence</div>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </section>
            )}

            {/* Compact previews */}
            <div className="grid lg:grid-cols-2 gap-8">
              <div className="bg-gray-900/60 backdrop-blur-lg rounded-3xl p-6 border border-gray-700/50 shadow-2xl">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-xl font-bold text-white">Face Detection</h3>
                  <button
                    onClick={() => setActiveView('detection')}
                    className="px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-lg text-sm font-medium transition-colors"
                  >
                    View Full
                  </button>
                </div>
                <div className="space-y-3">
                  {expressions && Object.entries(expressions)
                    .sort(([, a], [, b]) => b - a)
                    .slice(0, 3)
                    .map(([expr, value]) => (
                      <div key={expr} className="flex items-center justify-between">
                        <span className="text-gray-300 capitalize">{expr}</span>
                        <div className="flex items-center gap-2">
                          <div className="w-20 h-2 bg-gray-700 rounded-full overflow-hidden">
                            <div
                              className="h-full bg-gradient-to-r from-purple-400 to-blue-500 transition-all duration-300"
                              style={{ width: `${Math.round((value || 0) * 100)}%` }}
                            />
                          </div>
                          <span className="text-sm text-gray-400 w-12">{Math.round((value || 0) * 100)}%</span>
                        </div>
                      </div>
                    ))}
                </div>
              </div>

              <div className="bg-gray-900/60 backdrop-blur-lg rounded-3xl p-6 border border-gray-700/50 shadow-2xl">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-xl font-bold text-white">Music Player</h3>
                  <button
                    onClick={() => setActiveView('player')}
                    className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg text-sm font-medium transition-colors"
                  >
                    View Full
                  </button>
                </div>
                <div className="text-center py-6">
                  <div className="w-16 h-16 bg-gradient-to-br from-green-400 to-teal-500 rounded-2xl flex items-center justify-center mx-auto mb-4">
                    <Music className="w-8 h-8 text-white" />
                  </div>
                  <p className="text-gray-300 font-medium">Playing {playlistMood} music</p>
                  <p className="text-sm text-gray-500">Mood-matched recommendations</p>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* DETECTION (kept mounted; only visible when selected) */}
        <section className={activeView === 'detection' ? '' : 'hidden'}>
          <MoodDetection
            onMoodChange={handleMoodChange}
            onExpressionsChange={handleExpressionsChange}
          />
        </section>

        {/* PLAYER */}
        {activeView === 'player' && (
          <section>
            <div className="mb-6 bg-gray-900/60 backdrop-blur-lg rounded-2xl p-6 border border-gray-700/50 shadow-2xl">
              <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                <div>
                  <h3 className="text-xl font-bold text-white">Playlist Control</h3>
                  <p className="text-sm text-gray-400">
                    Detected mood: <span className="capitalize text-white">{currentMood}</span> ·
                    Playlist mood: <span className="capitalize text-white">{playlistMood}</span>
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    onClick={() => setPlaylistMood(currentMood)}
                    disabled={playlistMood === currentMood}
                    className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-gray-700 disabled:text-gray-400 text-white text-sm font-medium transition-colors"
                  >
                    Sync playlist to detected mood
                  </button>
                  <label className="flex items-center gap-2 text-sm text-gray-300">
                    <input
                      type="checkbox"
                      checked={autoSwitchPlaylist}
                      onChange={(e) => setAutoSwitchPlaylist(e.target.checked)}
                      className="accent-blue-500"
                    />
                    Auto-switch on mood change
                  </label>
                </div>
              </div>
            </div>
            <SpotifyPlayer playlistMood={playlistMood} detectedMood={currentMood} expressions={expressions} />
          </section>
        )}
      </main>

      {/* Footer */}
      <footer className="relative z-10 bg-gray-900/50 backdrop-blur-lg border-t border-gray-700/50 mt-16">
        <div className="max-w-7xl mx-auto px-6 py-8">
          <div className="text-center">
            <div className="flex items-center justify-center gap-2 mb-4">
              <div className="w-8 h-8 bg-gradient-to-br from-blue-500 to-purple-600 rounded-lg flex items-center justify-center">
                <Music className="w-5 h-5 text-white" />
              </div>
              <span className="text-xl font-bold text-white">MoodDJ</span>
            </div>
            <p className="text-gray-400 mb-2">
              Experience music that matches your emotions through advanced AI facial recognition
            </p>
            <p className="text-sm text-gray-500">Built with React, Tailwind CSS, and Spotify Web API</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
