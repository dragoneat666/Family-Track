import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { photoUrl } from '../recipes/data.js';
import { Sheet } from '../lists/ui.jsx';
import AvatarStage from '../avatar/AvatarStage.jsx';
import Presets, { presetPicture } from '../avatar/Presets.jsx';
import { songPath } from '../brush/song.js';
import { NewMark, useNews, useSeen } from '../news.jsx';

// Before a brush: the song that's up next (or one the kid picks, from any
// group), their avatar with its preset (and changing it), and Start. The
// camera and the countdown only begin with Start: onStart(song or null).
const STAGE = { actionGap: [2, 5], fitWidth: 0.6, maxFps: 30, maxPixelRatio: 1.5 };

export default function BrushStart({ profile, onStart, onExit }) {
  const news = useNews(profile);
  const [plan, setPlan] = useState(null); // { song, groups }
  const [song, setSong] = useState(null);
  const [data, setData] = useState(null); // the avatar screen's data
  const [picking, setPicking] = useState(null); // 'song' | 'preset'
  const [sawSongs, setSawSongs] = useState(false); // they've had the list open
  const [error, setError] = useState('');
  const sceneRef = useRef(null);
  const lookOn = useRef(false);

  useEffect(() => {
    api.get(`/api/kids/${profile.id}/brush-plan`).then((r) => { setPlan(r); setSong(r.song); })
      .catch((e) => { setPlan({ song: null, groups: [] }); setError(e.message); });
    api.get(`/api/avatars?kid=${profile.id}`).then(setData).catch(() => { /* brushing works without it */ });
  }, [profile.id]);

  // The song's file, so it's there when the brush starts.
  useEffect(() => { if (song) photoUrl(songPath(song)).catch(() => {}); }, [song?.id]);

  const avatar = data?.avatars.find((a) => a.id === data.chosen);
  const look = avatar ? data.looks?.[avatar.id] : null;
  const preset = data?.presets?.find((p) => p.id === data.preset);
  // Another avatar or look: not on yet (for a preset's picture).
  const lookKey = JSON.stringify([avatar?.id, look]);
  useEffect(() => { lookOn.current = false; }, [lookKey]);
  const canChange = avatar?.parts && data.makeItMine !== false;

  return (
    <div className="kid-page brush-start" style={{ '--c': profile.color }}>
      <header className="kid-page-header">
        <button data-back className="btn" onClick={onExit}>← Back</button>
        <h1>🪥 Ready to brush?</h1>
      </header>
      {error && <p className="error">{error}</p>}
      <div className={`brush-start-main${avatar ? '' : ' no-avatar'}`}>
        {avatar && (
          <AvatarStage avatar={avatar} moves={data.moves} look={look} sceneRef={sceneRef} options={STAGE} onLook={() => { lookOn.current = true; }} />
        )}
        <div className="brush-start-side">
          <section className="brush-start-card">
            <span className="brush-start-emoji">🎵</span>
            <span className="brush-start-text">
              <small>{song ? 'Your song' : 'Song'}</small>
              <b>{song ? song.name : plan ? 'No song' : '…'}</b>
              {song?.group && <span className="muted">{song.group}</span>}
            </span>
            {plan?.groups.length > 0 && (
              <button className="btn" onClick={() => { setPicking('song'); setSawSongs(true); }}>🔁 Change {news.tile('brush') && !sawSongs && <NewMark />}</button>
            )}
          </section>
          {avatar && (
            <section className="brush-start-card">
              <span className="brush-start-emoji">🧍</span>
              <span className="brush-start-text">
                <small>Your avatar</small>
                <b>{preset ? preset.name : avatar.name}</b>
                {preset && <span className="muted">{avatar.name}</span>}
              </span>
              {canChange && <button className="btn" onClick={() => setPicking('preset')}>🔁 Change</button>}
            </section>
          )}
          <button className="btn primary brush-go" disabled={!plan} onClick={() => onStart(song)}>▶ Start brushing</button>
        </div>
      </div>
      {picking === 'song' && (
        <SongSheet plan={plan} song={song} news={news} onClose={() => setPicking(null)} onPicked={(s) => { setSong(s); setPicking(null); }} />
      )}
      {picking === 'preset' && (
        <Presets profile={profile} data={data} onData={setData} takePicture={() => presetPicture(sceneRef, () => lookOn.current)} onClose={() => setPicking(null)} />
      )}
    </div>
  );
}

// Every song, by group: the kid's own songs first.
function SongSheet({ plan, song, news, onPicked, onClose }) {
  useSeen(news, 'song', plan.groups.flatMap((g) => g.songs.map((s) => s.id)));
  return (
    <Sheet title="🎵 Pick a song" onClose={onClose} closeLabel="Close" wide>
      {plan.groups.map((g) => (
        <section key={g.id ?? 'none'} className="song-group">
          <h4>{g.name}</h4>
          <div className="song-list">
            {g.songs.map((s) => (
              <button key={s.id} className={`btn song-pick${s.id === song?.id ? ' primary' : ''}`} onClick={() => onPicked(s)}>
                <span>{s.id === song?.id ? '✓ ' : ''}{s.name}</span>{news.isNew('song', s.id) && <NewMark />}
              </button>
            ))}
          </div>
        </section>
      ))}
    </Sheet>
  );
}
