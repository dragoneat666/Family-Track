import { useEffect, useState } from 'react';
import { NewMark, useNews, useSeen } from '../news.jsx';
import { api } from '../api.js';
import { photoUrl } from '../recipes/data.js';
import {
  playStory, pauseStory, resumeStory, seekStory, setStoryTimer, stopStory, savedPosition, storyState, onStoryState, storyKey
} from './storyPlayer.js';

// A kid's bedtime stories (server/src/stories.js): a picture of each book to
// pick from, then the story's own window to play it, with a sleep timer
// (20 minutes unless they pick another) that pauses it where it is, so the
// next night it can go on from there. It keeps playing after they leave
// this screen or lock the tablet, next to any sleep sounds.

export const SLEEP_TIMERS = [
  { min: 0, label: 'Off' },
  { min: 10, label: '10 min' },
  { min: 20, label: '20 min' },
  { min: 30, label: '30 min' },
  { min: 45, label: '45 min' },
  { min: 60, label: '1 hour' }
];
export const DEFAULT_TIMER = 20;
const listKey = () => `ft.stories.${api.serverUrl}`;
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const keep = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* fine */ } };

export function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
export const lengthText = (seconds) => (seconds >= 3600 ? `${Math.floor(seconds / 3600)} h ${Math.round((seconds % 3600) / 60)} min` : `${Math.max(1, Math.round(seconds / 60))} min`);
export const byLine = (s) => [s.author && `by ${s.author}`, s.narrator && `read by ${s.narrator}`].filter(Boolean).join(' · ');

export function useStory() {
  const [s, setS] = useState(storyState);
  useEffect(() => onStoryState(setS), []);
  return s;
}

export function Cover({ story, big = false }) {
  const [url, setUrl] = useState(null);
  const path = big ? story.cover : story.thumb;
  useEffect(() => {
    let live = true;
    setUrl(null);
    if (path) photoUrl(path).then((u) => live && setUrl(u)).catch(() => {});
    return () => { live = false; };
  }, [path]);
  return (
    <span className={`story-cover${big ? ' big' : ''}`}>
      {url ? <img src={url} alt="" /> : <span className="story-cover-none">📖</span>}
    </span>
  );
}

export default function StoriesScreen({ profile, onExit }) {
  const [stories, setStories] = useState(() => read(listKey(), null));
  const [open, setOpen] = useState(null); // the story whose window is open
  const [dark, setDark] = useState(false);
  const player = useStory();

  useEffect(() => {
    api.get('/api/stories').then((r) => {
      setStories(r.stories);
      keep(listKey(), r.stories);
    }).catch(() => { /* no server: the kept list */ });
  }, []);

  const news = useNews(profile);
  useSeen(news, 'story', stories?.map((s) => s.id));
  const current = stories?.find((s) => storyKey(s) === player.key) || null;

  if (dark) {
    return (
      <div className="sleep-dark" onClick={() => setDark(false)}>
        <span className="sleep-dark-moon">📖</span>
        {player.playing && player.stopAt > 0 && <span className="sleep-dark-note">Stops in {Math.max(1, Math.ceil((player.stopAt - Date.now()) / 60000))} min</span>}
        <span className="sleep-dark-note small">Tap to wake the screen</span>
      </div>
    );
  }

  return (
    <div className="kid-page sleep-page" style={{ '--c': profile.color }}>
      <header className="kid-page-header">
        <button data-back className="btn" onClick={onExit}>← Back</button>
        <h1>📖 Bedtime stories</h1>
      </header>

      {!stories && <div className="spinner" />}
      {stories && !stories.length && <p className="muted">No stories yet. Ask a grown-up to add some.</p>}

      {stories?.length > 0 && (
        <div className="story-grid">
          {stories.map((s) => (
            <button key={s.id} className={`story-tile${current?.id === s.id ? ' on' : ''}`} onClick={() => setOpen(s)}>
              <Cover story={s} />
              <span className="story-name">{s.name}</span>
              <span className="story-sub">{s.author || lengthText(s.seconds)}</span>
              {current?.id === s.id && <span className="sleep-check">{player.playing ? '🔊' : '⏸'}</span>}
              {news.isNew('story', s.id) && <NewMark corner />}
            </button>
          ))}
        </div>
      )}

      {current && !open && (
        <button className="story-now" onClick={() => setOpen(current)}>
          <Cover story={current} />
          <span className="story-now-text">
            <b>{current.name}</b>
            <small>{player.loading ? 'Getting the story…' : player.playing ? (player.stopAt ? `Playing · stops in ${Math.max(1, Math.ceil((player.stopAt - Date.now()) / 60000))} min` : 'Playing') : `Paused at ${clock(player.position)}`}</small>
          </span>
          <span className="story-now-go">{player.playing ? '⏸' : '▶'}</span>
        </button>
      )}

      {open && <StoryWindow story={open} profile={profile} player={player} onClose={() => setOpen(null)} onDim={() => setDark(true)} />}
    </div>
  );
}

function StoryWindow({ story, profile, player, onClose, onDim }) {
  const mine = player.key === storyKey(story);
  const [saved, setSaved] = useState(null); // where they got to last time (ms)
  const [timer, setTimer] = useState(DEFAULT_TIMER); // minutes, before it plays
  const [picking, setPicking] = useState(false);
  const [drag, setDrag] = useState(null); // the slider while it's dragged
  const [, tick] = useState(0);

  // Where they got to (again when it stops: the timer ran out, say).
  useEffect(() => {
    if (!mine) savedPosition(profile, story).then(setSaved);
  }, [story.id, mine]);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    const esc = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => { clearInterval(t); window.removeEventListener('keydown', esc); };
  }, [story.id]);

  const duration = (mine && player.duration) || story.seconds * 1000;
  const position = drag ?? (mine ? player.position : saved || 0);
  // The timer: counting down while playing, waiting while paused.
  const timerMs = mine ? (player.playing ? (player.stopAt ? Math.max(0, player.stopAt - Date.now()) : 0) : player.timerLeft) : timer * 60000;
  const timerOn = mine ? (player.playing ? player.stopAt > 0 : player.timerLeft > 0) : timer > 0;
  const canGoOn = !mine && saved > 30000 && saved < duration - 60000;

  function start(from) {
    playStory(story, profile, from, timer * 60000);
  }
  function pickTimer(min) {
    setPicking(false);
    setTimer(min);
    if (mine) setStoryTimer(min * 60000);
  }
  function jump(by) {
    seekStory(Math.max(0, Math.min(duration - 1000, position + by)));
  }

  return (
    <div className="story-window-back" onClick={onClose}>
      <div className="story-window" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={story.name}>
        <button className="btn story-close" onClick={onClose} aria-label="Close">✕</button>
        <Cover story={story} big />
        <h2>{story.name}</h2>
        {byLine(story) && <p className="story-by">{byLine(story)}</p>}

        {mine && player.loading && <p className="sleep-status">Getting the story… {Math.round((player.got || 0) * 100)}% (only the first time)</p>}
        {mine && player.error && <p className="error">{player.error}</p>}

        <div className="story-bar">
          <input type="range" min="0" max={Math.max(1, duration)} step="1000" value={Math.min(position, duration)} disabled={!mine || player.loading}
            onChange={(e) => setDrag(Number(e.target.value))}
            onPointerUp={() => { if (drag != null) { seekStory(drag); setDrag(null); } }}
            onKeyUp={() => { if (drag != null) { seekStory(drag); setDrag(null); } }} />
          <div className="story-times"><span>{clock(position)}</span><span>{clock(duration)}</span></div>
        </div>

        {mine && !player.loading ? (
          <div className="story-controls">
            <button className="btn" onClick={() => jump(-30000)} aria-label="Back 30 seconds">⏪ 30</button>
            {player.playing
              ? <button className="btn primary story-play" onClick={() => pauseStory()} aria-label="Pause">⏸</button>
              : <button className="btn primary story-play" onClick={() => resumeStory()} aria-label="Play">▶</button>}
            <button className="btn" onClick={() => jump(30000)} aria-label="On 30 seconds">30 ⏩</button>
          </div>
        ) : !mine ? (
          <div className="story-controls">
            {canGoOn ? (
              <>
                <button className="btn primary sleep-big" onClick={() => start(saved)}>▶ Keep listening from {clock(saved)}</button>
                <button className="btn" onClick={() => start(0)}>↺ Start over</button>
              </>
            ) : <button className="btn primary sleep-big" onClick={() => start(0)}>▶ Play</button>}
          </div>
        ) : null}

        <div className="story-timer">
          <button className={`btn${timerOn ? ' primary' : ''}`} onClick={() => setPicking(!picking)}>
            😴 Sleep timer: {!timerOn ? 'off' : mine ? `${Math.max(1, Math.ceil(timerMs / 60000))} min${player.playing ? ' left' : ''}` : `${timer} min`}
          </button>
          {picking && (
            <div className="row wrap story-timer-pick">
              {SLEEP_TIMERS.map((t) => (
                <button key={t.min} className={`btn${(mine ? (timerOn ? null : 0) : timer) === t.min ? ' primary' : ''}`} onClick={() => pickTimer(t.min)}>{t.label}</button>
              ))}
            </div>
          )}
          {timerOn && <p className="muted small">It fades out and stops after that. Next time it can go on from there.</p>}
        </div>

        {mine && (
          <div className="row story-more">
            {player.playing && <button className="btn" onClick={onDim}>🌙 Dim the screen</button>}
            <button className="btn" onClick={() => { stopStory(); onClose(); }}>⏹ Stop</button>
          </div>
        )}
      </div>
    </div>
  );
}
