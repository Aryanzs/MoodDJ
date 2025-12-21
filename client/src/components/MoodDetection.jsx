// src/components/MoodDetection.jsx
import { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, Brain, Activity, Loader2 } from 'lucide-react';
import * as faceapi from '@vladmandic/face-api';

// === Tuning knobs ===
const FPS = 6;                 // desired analysis FPS (fallback if rVFC not supported)
const EMA_ALPHA = 0.45;        // smoothing factor (0..1)
const MIN_DOMINANCE = 0.12;    // dominant prob minus 2nd best
const MIN_CONF = 0.45;         // dominant prob must exceed this
const STABLE_FRAMES = 12;      // frames for streak display (~2s at 6fps)
const VOTE_WINDOW = 18;        // rolling vote window for stability
const VOTE_RATIO = 0.6;        // majority required to lock mood
const NO_FACE_RESET = 24;      // frames before clearing votes when no face
const UI_HZ = 4;               // max UI updates per second (avoid thrash)

// TinyFaceDetector options (fast + stable)
const TFD_OPTS = new faceapi.TinyFaceDetectorOptions({
  inputSize: 224,              // 160/224/320 — higher = more accurate, slower
  scoreThreshold: 0.5,
});

const EXPR_TO_MOOD = {
  happy: 'happy',
  sad: 'sad',
  angry: 'angry',
  disgusted: 'angry',
  surprised: 'surprised',
  fearful: 'fearful',
  neutral: 'neutral',
};

const MOOD_COLORS = {
  happy: 'from-yellow-400 to-orange-500',
  sad: 'from-blue-400 to-indigo-600',
  angry: 'from-red-500 to-red-700',
  surprised: 'from-purple-400 to-pink-500',
  fearful: 'from-gray-500 to-gray-700',
  neutral: 'from-green-400 to-teal-500',
};

const MOOD_ICONS = {
  happy: '😊',
  sad: '😢',
  angry: '😠',
  surprised: '😲',
  fearful: '😨',
  neutral: '😐',
};

const EPS = 0.002; // ignore tiny changes to reduce re-renders

export default function MoodDetection({ onMoodChange, onExpressionsChange }) {
  const videoRef = useRef(null);
  const canvasRef = useRef(null); // offscreen analysis surface
  const streamRef = useRef(null);
  const analysisRunning = useRef(false);
  const useRvfRef = useRef(false);
  const frameHandleRef = useRef(null);
  const timerRef = useRef(null);
  const pausedRef = useRef(false); // page-visibility

  const [modelsReady, setModelsReady] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // UI state (throttled)
  const [uiExpr, setUiExpr] = useState(null);
  const [stableMood, setStableMood] = useState('neutral');
  const [confidence, setConfidence] = useState(0);

  // Internals for smoothing and stability
  const emaRef = useRef(null);
  const dominantStreak = useRef(0);
  const currentCandidate = useRef('neutral');
  const moodWindow = useRef([]);
  const stableMoodRef = useRef('neutral');
  const noFaceFrames = useRef(0);
  const lastUiPushTs = useRef(0);

  // Load models once
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        setLoading(true);
        await Promise.all([
          faceapi.nets.tinyFaceDetector.loadFromUri('/models'),
          faceapi.nets.faceExpressionNet.loadFromUri('/models'),
        ]);
        if (!mounted) return;
        setModelsReady(true);
      } catch (e) {
        console.error(e);
        if (mounted) setError('Failed to load AI models. Ensure /models exists.');
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => { mounted = false; };
  }, []);

  // Setup camera once
  useEffect(() => {
    if (!modelsReady) return;

    let cancelled = false;

    const setupCamera = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 640 },
            height: { ideal: 480 },
            frameRate: { ideal: 24, max: 30 },
            facingMode: 'user',
          },
          audio: false,
        });
        if (cancelled) {
          // stop just in case
          stream.getTracks().forEach(t => t.stop());
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();
        // Try to apply constraints explicitly (more stable FPS on some cams)
        const [track] = stream.getVideoTracks();
        if (track?.applyConstraints) {
          try {
            await track.applyConstraints({
              frameRate: 24,
              width: 640,
              height: 480,
              facingMode: 'user',
            });
          } catch {
            // ignore if not supported
          }
        }
        setCameraReady(true);
      } catch (e) {
        console.error(e);
        setError(e.message || 'Camera access denied/unavailable.');
      }
    };

    setupCamera();

    return () => {
      cancelled = true;
      const s = streamRef.current;
      if (s) s.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    };
  }, [modelsReady]);

  // Page-visibility pause (prevents weird oscillations when tab hidden)
  useEffect(() => {
    const onVis = () => {
      pausedRef.current = document.hidden;
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // Analysis loop
  useEffect(() => {
    if (!modelsReady || !cameraReady) return;
    if (analysisRunning.current) return;
    analysisRunning.current = true;

    const video = videoRef.current;
    if (!video) return;

    // Prefer rVFC if supported; else use setTimeout(1/FPS)
    useRvfRef.current = typeof video.requestVideoFrameCallback === 'function';

    // Prepare a canvas matching the video’s *intrinsic* size
    const canvas = canvasRef.current || document.createElement('canvas');
    canvasRef.current = canvas;

    const scheduleNext = () => {
      if (!analysisRunning.current) return;
      if (useRvfRef.current) {
        frameHandleRef.current = video.requestVideoFrameCallback(onFrame);
      } else {
        timerRef.current = setTimeout(onFrame, 1000 / FPS);
      }
    };

    const stopLoop = () => {
      analysisRunning.current = false;
      if (frameHandleRef.current && useRvfRef.current && video.cancelVideoFrameCallback) {
        try { video.cancelVideoFrameCallback(frameHandleRef.current); } catch {}
      }
      if (timerRef.current) clearTimeout(timerRef.current);
    };

    const onFrame = async () => {
      if (!analysisRunning.current || pausedRef.current) {
        scheduleNext();
        return;
      }

      try {
        const vw = video.videoWidth || 640;
        const vh = video.videoHeight || 480;

        if (canvas.width !== vw || canvas.height !== vh) {
          canvas.width = vw;
          canvas.height = vh;
        }

        // Run fast detector + expressions
        const det = await faceapi
          .detectSingleFace(video, TFD_OPTS)
          .withFaceExpressions();

        const expressions = det?.expressions || null;
        if (expressions) {
          noFaceFrames.current = 0;
          // EMA smoothing
          if (!emaRef.current) {
            emaRef.current = { ...expressions };
          } else {
            for (const k of Object.keys(expressions)) {
              const prev = emaRef.current[k] ?? 0;
              const next = EMA_ALPHA * expressions[k] + (1 - EMA_ALPHA) * prev;
              emaRef.current[k] = next;
            }
          }

          const smoothed = emaRef.current;
          // pick top-2
          const sorted = Object.entries(smoothed).sort(([, a], [, b]) => b - a);
          const [topExpr, topConf] = sorted[0];
          const secondConf = sorted[1]?.[1] ?? 0;

          // mood candidate & dominance logic
          const candidateMood = EXPR_TO_MOOD[topExpr] || 'neutral';
          const isDominant =
            (topConf - secondConf) >= MIN_DOMINANCE && topConf >= MIN_CONF;

          if (isDominant) {
            if (currentCandidate.current === candidateMood) {
              dominantStreak.current += 1;
            } else {
              currentCandidate.current = candidateMood;
              dominantStreak.current = 1;
            }
            moodWindow.current.push(candidateMood);
            if (moodWindow.current.length > VOTE_WINDOW) {
              moodWindow.current.shift();
            }

            const counts = moodWindow.current.reduce((acc, mood) => {
              acc[mood] = (acc[mood] || 0) + 1;
              return acc;
            }, {});
            const [topMood, topCount] = Object.entries(counts)
              .sort((a, b) => b[1] - a[1])[0];
            const voteRatio = topCount / moodWindow.current.length;

            if (voteRatio >= VOTE_RATIO && stableMoodRef.current !== topMood) {
              stableMoodRef.current = topMood;
              setStableMood(topMood);
              onMoodChange?.(topMood);
            }
          } else {
            // gentle decay rather than reset
            dominantStreak.current = Math.max(0, dominantStreak.current - 1);
          }

          // Throttle UI updates to UI_HZ
          const now = performance.now();
          if (now - lastUiPushTs.current >= (1000 / UI_HZ)) {
            lastUiPushTs.current = now;

            // only update if changed meaningfully
            setConfidence(prev => (Math.abs(prev - (topConf || 0)) > EPS ? topConf || 0 : prev));

            setUiExpr(prev => {
              // shallow compare with EPS to avoid re-render storms
              if (!prev) return { ...smoothed };
              let changed = false;
              const next = { ...prev };
              for (const k of Object.keys(smoothed)) {
                if (Math.abs((prev[k] ?? 0) - smoothed[k]) > EPS) {
                  next[k] = smoothed[k];
                  changed = true;
                }
              }
              return changed ? next : prev;
            });

            onExpressionsChange?.({ ...(emaRef.current || {}) });
          }
        } else {
          // No face: slowly decay streak and eventually clear votes
          dominantStreak.current = Math.max(0, dominantStreak.current - 1);
          noFaceFrames.current += 1;
          if (noFaceFrames.current > NO_FACE_RESET) {
            moodWindow.current = [];
            if (stableMoodRef.current !== 'neutral') {
              stableMoodRef.current = 'neutral';
              setStableMood('neutral');
              onMoodChange?.('neutral');
            }
          }
        }
      } catch {
        // ignore per-frame errors
      } finally {
        scheduleNext();
      }
    };

    scheduleNext();
    return () => stopLoop();
  }, [modelsReady, cameraReady, onMoodChange, onExpressionsChange]);

  // Derived UI lists/progress
  const expressionsList = useMemo(() => {
    if (!uiExpr) return [];
    return Object.entries(uiExpr).sort(([, a], [, b]) => b - a);
  }, [uiExpr]);

  const stabilityProgress = useMemo(() => {
    return Math.min((dominantStreak.current / STABLE_FRAMES) * 100, 100);
  }, [stableMood]); // updates when mood locks; progress bar is mostly indicative

  // === Render ===
  if (error) {
    return (
      <div className="bg-gradient-to-br from-gray-900 to-gray-800 rounded-2xl p-8 shadow-2xl border border-red-500/30">
        <div className="text-center">
          <div className="w-16 h-16 bg-red-500/20 rounded-full flex items-center justify-center mx-auto mb-4">
            <Camera className="w-8 h-8 text-red-400" />
          </div>
          <h3 className="text-xl font-bold text-white mb-2">Camera / Model Error</h3>
          <p className="text-red-400 mb-4">{error}</p>
          <button
            onClick={() => window.location.reload()}
            className="bg-red-600 hover:bg-red-700 text-white px-6 py-2 rounded-lg transition-colors"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  const ready = modelsReady && cameraReady;

  return (
    <div className="bg-gradient-to-br from-gray-900 to-gray-800 rounded-2xl p-6 shadow-2xl border border-gray-700">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-gradient-to-br from-blue-500 to-purple-600 rounded-xl flex items-center justify-center">
            <Brain className="w-6 h-6 text-white" />
          </div>
          <div>
            <h2 className="text-2xl font-bold text-white">Mood Detection</h2>
            <p className="text-sm text-gray-400">AI-powered facial expression analysis</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className={`w-3 h-3 rounded-full ${ready ? 'bg-green-400 animate-pulse' : 'bg-yellow-400'}`}></div>
          <span className={`text-sm font-medium ${ready ? 'text-green-400' : 'text-yellow-400'}`}>
            {loading ? 'Loading models...' : ready ? 'Active' : 'Starting...'}
          </span>
        </div>
      </div>

      <div className="grid lg:grid-cols-2 gap-6">
        {/* Video Feed */}
        <div className="relative">
          <video
            ref={videoRef}
            muted
            playsInline
            className="w-full aspect-video bg-black rounded-xl shadow-lg border border-gray-600 transform -scale-x-100" // mirror selfie view
          />
          {/* offscreen canvas (not visible) */}
          <canvas ref={canvasRef} className="hidden" />

          {!ready && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/80 rounded-xl">
              <div className="text-center">
                <Loader2 className="w-8 h-8 animate-spin text-blue-400 mx-auto mb-2" />
                <div className="text-white text-sm">
                  {loading ? 'Loading AI models...' : 'Initializing camera...'}
                </div>
              </div>
            </div>
          )}

          {/* Mood Overlay */}
          {ready && (
            <div className="absolute top-4 left-4 bg-black/70 backdrop-blur-sm rounded-lg px-3 py-2">
              <div className="flex items-center gap-2 text-white text-sm">
                <span className="text-lg">{MOOD_ICONS[stableMood]}</span>
                <span className="font-medium capitalize">{stableMood}</span>
                <span className="text-gray-300">({Math.round(confidence * 100)}%)</span>
              </div>
            </div>
          )}
        </div>

        {/* Analysis Panel */}
        <div className="space-y-6">
          {/* Current Mood */}
          <div className="text-center">
            <div className="text-sm font-medium text-gray-400 mb-3">Detected Mood</div>
            <div className={`inline-flex items-center gap-3 px-6 py-4 rounded-2xl bg-gradient-to-r ${MOOD_COLORS[stableMood]} shadow-lg`}>
              <span className="text-2xl">{MOOD_ICONS[stableMood]}</span>
              <div className="text-white">
                <div className="font-bold text-2xl capitalize">{stableMood}</div>
                <div className="text-sm opacity-90">{Math.round(confidence * 100)}% confidence</div>
              </div>
            </div>

            {/* Stability Progress */}
            <div className="mt-4">
              <div className="text-xs text-gray-500 mb-2">Mood Stability: {Math.round(stabilityProgress)}%</div>
              <div className="h-1 bg-gray-700 rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-blue-400 to-green-500 transition-all duration-300"
                  style={{ width: `${stabilityProgress}%` }}
                />
              </div>
            </div>
          </div>

          {/* Expression Analysis */}
          {expressionsList.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-sm font-medium text-gray-400">
                <Activity className="w-4 h-4" />
                Live Expression Analysis
              </div>

              <div className="space-y-2">
                {expressionsList.map(([expression, value]) => (
                  <div key={expression} className="space-y-1">
                    <div className="flex justify-between text-sm">
                      <div className="flex items-center gap-2">
                        <span className="w-2 h-2 bg-blue-400 rounded-full"></span>
                        <span className="capitalize text-gray-300 font-medium">{expression}</span>
                      </div>
                      <span className="text-gray-400 font-mono">{Math.round(value * 100)}%</span>
                    </div>
                    <div className="h-2 bg-gray-700 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-cyan-400 via-blue-500 to-purple-500 transition-all duration-300 ease-out"
                        style={{ width: `${Math.round(value * 100)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Analysis Stats */}
          <div className="grid grid-cols-3 gap-4 pt-4 border-t border-gray-700">
            <div className="text-center">
              <div className="text-2xl font-bold text-blue-400">{FPS}</div>
              <div className="text-xs text-gray-500">Target FPS</div>
            </div>
            <div className="text-center">
              <div className="text-2xl font-bold text-green-400">{dominantStreak.current}</div>
              <div className="text-xs text-gray-500">Streak</div>
            </div>
            <div className="text-center">
              <div className="text-2xl font-bold text-purple-400">{STABLE_FRAMES}</div>
              <div className="text-xs text-gray-500">Stability Target</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
