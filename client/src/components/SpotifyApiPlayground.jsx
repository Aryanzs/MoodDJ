import React, { useMemo, useState } from 'react';

const API_BASE = 'http://127.0.0.1:5000';

/* ---------- Tiny UI helpers ---------- */
function Section({ title, children, raw }) {
  const [open, setOpen] = useState(true);
  const [showRaw, setShowRaw] = useState(false);
  return (
    <div style={{ background:'#121212', padding:16, borderRadius:12, border:'1px solid #222', marginBottom:16 }}>
      <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:12 }}>
        <h3 style={{ margin:0 }}>{title}</h3>
        <div style={{ display:'flex', gap:8 }}>
          {raw && (
            <button onClick={() => setShowRaw(s => !s)} style={btn('secondary')}>
              {showRaw ? 'Hide JSON' : 'Show JSON'}
            </button>
          )}
          <button onClick={() => setOpen(o => !o)} style={btn('secondary')}>
            {open ? 'Collapse' : 'Expand'}
          </button>
        </div>
      </div>
      {open && (
        <div style={{ marginTop:12 }}>
          {children}
          {showRaw && raw && (
            <pre style={preStyle}>{JSON.stringify(raw, null, 2)}</pre>
          )}
        </div>
      )}
    </div>
  );
}

const btn = (variant='primary') => ({
  padding:'8px 12px',
  borderRadius:8,
  border:'1px solid ' + (variant === 'primary' ? '#3ecf8e' : '#333'),
  background: variant === 'primary' ? '#1f8f5f' : '#1a1a1a',
  color:'#fff',
  cursor:'pointer'
});

const input = {
  background:'#0d0d0d',
  color:'#fff',
  border:'1px solid #333',
  borderRadius:8,
  padding:'8px 10px'
};

const preStyle = {
  marginTop:12,
  background:'#0a0a0a',
  color:'#d9d9d9',
  border:'1px solid #222',
  borderRadius:8,
  padding:12,
  maxHeight:300,
  overflow:'auto'
};

/* ---------- Main Component ---------- */
export default function SpotifyApiPlayground() {
  const [limit, setLimit] = useState(5);
  const [mood, setMood] = useState('neutral');
  const [q, setQ] = useState('pop');
  const [loading, setLoading] = useState(false);
  const [res, setRes] = useState(null);
  const [error, setError] = useState(null);

  const authed = useMemo(() => {
    if (!res) return true; // unknown yet
    // when not authed our backend returns { ok:false, error:{code:401,...} } or we never get 'me'
    return Boolean(res?.me?.id);
  }, [res]);

  async function run() {
    setLoading(true);
    setError(null);
    try {
      const url = `${API_BASE}/api/test?limit=${encodeURIComponent(limit)}&mood=${encodeURIComponent(mood)}&q=${encodeURIComponent(q)}`;
      const r = await fetch(url, { credentials: 'include' });
      const js = await r.json();
      setRes(js);
      if (!r.ok) setError(js?.error?.message || 'Request failed');
    } catch (e) {
      setError(e.message || 'Request failed');
    } finally {
      setLoading(false);
    }
  }

  function login() {
    window.location.href = `${API_BASE}/auth/spotify/login`;
  }

  return (
    <div style={{ maxWidth:1100, margin:'32px auto', padding:'0 16px', fontFamily:'system-ui, sans-serif', color:'#fff' }}>
      <h1 style={{ marginBottom:8 }}>Spotify API Playground</h1>
      <p style={{ color:'#aaa', marginTop:0 }}>Experiment with Web API endpoints through your backend.</p>

      <div style={{ display:'flex', gap:12, alignItems:'center', flexWrap:'wrap', margin:'12px 0 20px' }}>
        <label>Limit&nbsp;
          <input type="number" value={limit} min={1} max={20} onChange={e=>setLimit(Number(e.target.value||5))} style={input} />
        </label>
        <label>Mood&nbsp;
          <select value={mood} onChange={e=>setMood(e.target.value)} style={input}>
            <option>neutral</option>
            <option>happy</option>
            <option>sad</option>
            <option>angry</option>
            <option>surprised</option>
            <option>fearful</option>
          </select>
        </label>
        <label>Search&nbsp;
          <input value={q} onChange={e=>setQ(e.target.value)} placeholder="query (e.g. lofi)" style={{...input, width:220}} />
        </label>
        <button onClick={run} style={btn()} disabled={loading}>{loading ? 'Running…' : 'Run test'}</button>
        {!authed && (
          <button onClick={login} style={btn('secondary')}>Connect Spotify</button>
        )}
      </div>

      {/* Top-level messages */}
      {error && <div style={{ background:'#3a1111', border:'1px solid #5c1a1a', padding:12, borderRadius:8, marginBottom:16 }}>
        <b>Error:</b> {String(error)}
      </div>}

      {!res && !loading && (
        <div style={{ color:'#aaa' }}>Press “Run test” to fetch data.</div>
      )}

      {/* Results */}
      {res && (
        <>
          <Section title="Me" raw={res.me}>
            {res.me?.id ? (
              <div style={{ display:'grid', gap:6 }}>
                <div><b>{res.me.display_name}</b> · {res.me.id}</div>
                <div>Country: {res.me.country} · Product: {res.me.product}</div>
              </div>
            ) : (
              <div style={{ color:'#ffa07a' }}>No “me” — likely not authenticated or scope missing.</div>
            )}
          </Section>

          <Section title="Devices" raw={res.devices}>
            {Array.isArray(res.devices) ? (
              <ul style={{ margin:0, paddingLeft:18 }}>
                {res.devices.map(d => (
                  <li key={d.id || d.name}>
                    {d.is_active ? '🟢' : '⚪️'} {d.name} <span style={{ color:'#aaa' }}>({d.type})</span>
                  </li>
                ))}
              </ul>
            ) : <div style={{ color:'#ffa07a' }}>No devices or insufficient scope.</div>}
          </Section>

          <Section title="Top Artists" raw={res.topArtists}>
            {Array.isArray(res.topArtists) && res.topArtists.length ? (
              <ol style={{ margin:0, paddingLeft:18 }}>
                {res.topArtists.map(a => <li key={a.id}>{a.name}</li>)}
              </ol>
            ) : <div style={{ color:'#aaa' }}>None returned.</div>}
          </Section>

          <Section title="Top Tracks" raw={res.topTracks}>
            <TrackList items={res.topTracks}/>
          </Section>

          <Section title="Recently Played" raw={res.recentlyPlayed}>
            <TrackList items={res.recentlyPlayed}/>
          </Section>

          <Section title="Saved (Liked) Tracks" raw={res.savedTracks}>
            <TrackList items={res.savedTracks}/>
          </Section>

          <Section title="Your Playlists" raw={res.playlists}>
            {Array.isArray(res.playlists) && res.playlists.length ? (
              <div style={{ display:'grid', gap:6 }}>
                {res.playlists.map(p => (
                  <div key={p.id} style={{ display:'flex', justifyContent:'space-between', gap:8 }}>
                    <div>{p.name} <span style={{ color:'#888' }}>by {p.owner}</span></div>
                    <div style={{ color:'#888' }}>{p.tracks} tracks {p.isSpotifyOwned ? ' · Spotify' : ''}</div>
                  </div>
                ))}
              </div>
            ) : <div style={{ color:'#aaa' }}>None returned.</div>}
          </Section>

          <Section title="Demo: Recommendations" raw={res.demoRecommendations}>
            <TrackList items={res.demoRecommendations}/>
          </Section>

          <Section title="Demo: Search" raw={res.demoSearch}>
            <TrackList items={res.demoSearch}/>
          </Section>

          <Section title="Audio Features (sample)" raw={res.audioFeatures}>
            {Array.isArray(res.audioFeatures) && res.audioFeatures.length ? (
              <table style={{ width:'100%', borderCollapse:'collapse' }}>
                <thead>
                  <tr>
                    <Th>ID</Th><Th>Dance</Th><Th>Energy</Th><Th>Valence</Th><Th>Tempo</Th>
                  </tr>
                </thead>
                <tbody>
                  {res.audioFeatures.map(f => (
                    <tr key={f.id}>
                      <Td mono>{f.id}</Td>
                      <Td>{fmt01(f.danceability)}</Td>
                      <Td>{fmt01(f.energy)}</Td>
                      <Td>{fmt01(f.valence)}</Td>
                      <Td>{Math.round(f.tempo)}</Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <div style={{ color:'#aaa' }}>No features.</div>}
          </Section>

          <Section title="Sample Public Playlist: Today’s Top Hits" raw={res.samplePublicPlaylist}>
            <TrackList items={res.samplePublicPlaylist}/>
          </Section>
        </>
      )}
    </div>
  );
}

/* ---------- Little render helpers ---------- */
function TrackList({ items }) {
  if (!Array.isArray(items) || !items.length) return <div style={{ color:'#aaa' }}>None.</div>;
  return (
    <ol style={{ margin:0, paddingLeft:18 }}>
      {items.map(t => (
        <li key={t.uri} style={{ marginBottom:6 }}>
          <span>{t.name}</span> <span style={{ color:'#888' }}>— {t.artists}</span>{' '}
          <a href={`https://open.spotify.com/track/${(t.uri || '').split(':').pop()}`} target="_blank" rel="noreferrer">Open</a>
        </li>
      ))}
    </ol>
  );
}

function Th({ children }) {
  return <th style={{ textAlign:'left', borderBottom:'1px solid #333', padding:'6px 4px', color:'#aaa', fontWeight:600 }}>{children}</th>;
}
function Td({ children, mono }) {
  return <td style={{ borderBottom:'1px solid #1f1f1f', padding:'6px 4px', fontFamily: mono ? 'ui-monospace, SFMono-Regular, Menlo, monospace' : undefined }}>{children}</td>;
}
function fmt01(x) {
  if (typeof x !== 'number') return '-';
  return Math.round(x * 100) + '%';
}
