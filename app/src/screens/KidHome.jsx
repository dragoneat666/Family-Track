import { useEffect, useState } from 'react';
import { api, canUseCamera } from '../api.js';
import { preloadTracker } from '../brush/tracker.js';
import UpdateBanner from '../UpdateBanner.jsx';
import { MyDayCard } from '../kids/MyDay.jsx';
import { money } from '../chores/money.js';
import { streakLine, creditWord } from '../brush/credits.js';

export default function KidHome({ profile, onBrush, onBuild, onCharacters, onCharacter, onExercises, onChores, onCredits, onAvatar, onWeek, onContacts, onSettings }) {
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const [chores, setChores] = useState(null);
  useEffect(() => {
    if (onChores) api.get('/api/chores').then(setChores).catch(() => { /* the button still works */ });
  }, [profile.id]);
  const myMoney = chores?.kids.find((k) => k.id === profile.id)?.balance;

  useEffect(() => {
    if (canUseCamera) preloadTracker();
    api.get(`/api/kids/${profile.id}/state`).then(setState).catch((e) => setError(e.message));
  }, [profile.id]);

  const c = state?.character;
  const ready = c?.status === 'ready';
  const placed = ready ? c.pieces.filter((p) => p.placed).length : 0;
  const waiting = ready ? c.pieces.filter((p) => p.unlocked && !p.placed).length : 0;
  const credits = state?.credits ?? 0;
  const price = state?.piecePrice ?? 200;
  const canBuy = credits >= price;
  const streakText = streakLine(state?.streak);
  const list = state?.todayList;
  // A grown-up turned the 3D characters off: only backgrounds (picture
  // puzzles) show.
  const puzzlesOnly = state?.buildCharacters === false;
  // Nothing waiting to build but enough credits for a piece: open the
  // character's page (where the unlock button is) instead of an empty build.
  const openBuild = () => (ready && !waiting && c.nextPiece && canBuy && onCharacter ? onCharacter(c.id) : onBuild());

  return (
    <div className="kid-home" style={{ '--c': profile.color }}>
      <UpdateBanner />
      <header className="kid-header">
        <span className="avatar">{profile.emoji}</span>
        <h1>Hi {profile.name}!</h1>
        {onContacts && <button className="btn kid-contacts" onClick={onContacts} title="Contacts">📇</button>}
        <button className="btn gear" onClick={onSettings} title="Settings">⚙️</button>
      </header>

      <div className="kid-main">
      {onWeek && <MyDayCard profile={profile} onWeek={onWeek} />}
      {error && <p className="error">{error}</p>}
      {!state && !error && <div className="spinner" />}

      {state && (
        <div className="kid-actions">
          <button className="big-action brush" onClick={onBrush}>
            <span className="big-emoji">🪥</span>
            <span className="big-label">Brush my teeth</span>
            {state.brushedToday && <span className="badge done">Done today ✓</span>}
            {streakText && <span className="streak-chip">{streakText}</span>}
          </button>

          {ready ? (
            <button className="big-action build" onClick={openBuild}>
              <span className="big-emoji">{c.kind === 'scene' ? '🖼️' : c.kind === 'dress' ? '👗' : '🤖'}</span>
              <span className="big-label">{c.complete
                ? (c.kind === 'scene' ? `Look at ${c.name}` : `Play with ${c.name}`)
                : `${c.kind === 'scene' ? 'Put together' : c.kind === 'dress' ? 'Dress up' : 'Build'} ${c.name}`}</span>
              <span className="progress"><i style={{ width: `${(placed / Math.max(1, c.pieces.length)) * 100}%` }} /></span>
              <span className="small">{placed} of {c.pieces.length} pieces</span>
              {waiting > 0 && <span className="badge new">{waiting === 1 ? 'New piece!' : `${waiting} new pieces!`}</span>}
              {canBuy && <span className="streak-chip">🪙 {creditWord(credits)} to spend</span>}
            </button>
          ) : c?.status === 'processing' ? (
            <div className="big-action disabled">
              <span className="big-emoji">🧩</span>
              <span className="big-label">Getting your build ready…</span>
            </div>
          ) : onCharacters && (
            <button className="big-action build" onClick={onCharacters}>
              <span className="big-emoji">🧩</span>
              <span className="big-label">{puzzlesOnly ? 'Pick a background to unlock!' : 'Pick a character to unlock!'}</span>
              {canBuy && <span className="streak-chip">🪙 {creditWord(credits)} to spend</span>}
            </button>
          )}

          {onCredits && (
            <button className="big-action credits" onClick={onCredits}>
              <span className="big-emoji">🪙</span>
              <span className="big-label">Credits</span>
              <span className="small">{creditWord(credits)}</span>
              {list?.total > 0 && (
                <span className={`badge${list.done >= list.total ? ' done' : ''}`}>
                  {list.done >= list.total ? 'All done today ✓' : `${list.done} of ${list.total} done today`}
                </span>
              )}
            </button>
          )}

          {onAvatar && state.hasAvatar && (
            <button className="big-action my-avatar" onClick={onAvatar}>
              <span className="big-emoji">🧍</span>
              <span className="big-label">My avatar</span>
            </button>
          )}

          {onCharacters && (
            <button className="big-action characters" onClick={onCharacters}>
              <span className="big-emoji">{puzzlesOnly ? '🖼️' : '⭐'}</span>
              <span className="big-label">{puzzlesOnly ? 'Backgrounds' : 'Characters'}</span>
            </button>
          )}

          {onExercises && (
            <button className="big-action exercise" onClick={onExercises}>
              <span className="big-emoji">🏃</span>
              <span className="big-label">Exercises</span>
            </button>
          )}

          {onChores && (
            <button className="big-action chores" onClick={onChores}>
              <span className="big-emoji">🧹</span>
              <span className="big-label">Chores</span>
              {myMoney != null && <span className="small">My money: {money(myMoney)}</span>}
            </button>
          )}
        </div>
      )}
      </div>
    </div>
  );
}
