// client/src/App.jsx
import { useState } from 'react';
import MoodDJ from './components/MoodDj';
import SpotifyApiPlayground from './components/SpotifyApiPlayground';

export default function App() {
  const [tab, setTab] = useState('mood'); // 'mood' | 'playground'

  return (
    <div className="bg-[#0b0b0b] min-h-screen">
      <div className="flex gap-3 p-3 px-4 border-b border-[#1b1b1b] sticky top-0 bg-[#0b0b0b] z-10">
        <button
          onClick={() => setTab('mood')}
          className={navBtn(tab === 'mood')}
        >
          🎭 MoodDJ
        </button>
        <button
          onClick={() => setTab('playground')}
          className={navBtn(tab === 'playground')}
        >
          🧪 Spotify API Playground
        </button>
      </div>
      {tab === 'mood' ? <MoodDJ /> : <SpotifyApiPlayground />}
    </div>
  );
}

function navBtn(active) {
  return [
    'px-3 py-2 rounded cursor-pointer text-white border transition-colors duration-200',
    active
      ? 'bg-[#122f22] border-[#3ecf8e]'
      : 'bg-[#111] border-[#333]'
  ].join(' ');
}
