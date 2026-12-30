import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { dayTitle, addDays, todayDay, shortDay } from '../calendar/data.js';
import { streakLine } from '../brush/credits.js';
import { num, isBrush, weekLine } from './data.js';
import { NewMark, useNews, useSeen } from '../news.jsx';

// A kid's Credits page: their credits, and the daily list for a day (today
// to start; back through earlier days). Brushing ticks itself, a chore
// checked off in Chores ticks the chore one, and for the rest they tap
// "I did it!" and a grown-up OKs it. Today and yesterday can be asked for.
export default function KidCredits({ profile, onExit, onBrush }) {
  const [day, setDay] = useState(todayDay());
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(null); // an item id
  const [history, setHistory] = useState(null);
  const [showHistory, setShowHistory] = useState(false);

  async function load(d = day) {
    setError('');
    try {
      setData(await api.get(`/api/credits/${profile.id}/day?day=${d}`));
    } catch (e) {
      setError(e.message);
    }
  }
  useEffect(() => { load(day); }, [day, profile.id]);
  useEffect(() => {
    if (showHistory) api.get(`/api/credits/${profile.id}/history`).then(setHistory).catch((e) => setError(e.message));
  }, [showHistory, data?.credits]);

  async function ask(item, undo) {
    setBusy(item.id);
    setError('');
    try {
      setData(undo
        ? await api.del(`/api/credits/${profile.id}/ask?itemId=${item.id}&day=${day}`)
        : await api.post(`/api/credits/${profile.id}/ask`, { itemId: item.id, day }));
    } catch (e) {
      setError(e.message);
    }
    setBusy(null);
  }

  const isToday = day === (data?.today || todayDay());
  const items = data?.items || [];
  const news = useNews(profile);
  useSeen(news, 'daily', data?.items.map((i) => i.id));
  const counting = items.filter((i) => i.status !== 'skipped');
  const done = counting.filter((i) => i.status === 'done').length;
  const streak = streakLine(data?.streak);
  const week = weekLine(data?.week);

  return (
    <div className="kid-page kid-credits" style={{ '--c': profile.color }}>
      <header className="kid-page-header">
        <button data-back className="btn" onClick={onExit}>← Back</button>
        <h1>🪙 Credits</h1>
      </header>
      {data && (
        <div className="kid-money credits-total">
          <span className="kid-money-label">My credits</span>
          <span className="kid-money-amount">{num(data.credits)}</span>
          <span className="kid-money-week">{data.credits >= data.piecePrice ? 'Enough for a puzzle piece!' : `A puzzle piece is ${num(data.piecePrice)}`}</span>
        </div>
      )}

      <div className="credits-daynav">
        <button className="btn" onClick={() => setDay(addDays(day, -1))} disabled={!data || day <= data.earliest} aria-label="The day before">◀</button>
        <h2>{dayTitle(day, data?.today)}</h2>
        <button className="btn" onClick={() => setDay(addDays(day, 1))} disabled={isToday} aria-label="The next day">▶</button>
      </div>
      {!isToday && <button className="btn link credits-back-today" onClick={() => setDay(data?.today || todayDay())}>Back to today</button>}

      {error && <p className="error">{error}</p>}
      {!data && !error && <div className="spinner" />}
      {data && (
        <>
          {!items.length && <p className="muted">Nothing on the list this day.</p>}
          {items.length > 0 && (
            <p className={`credits-day-bonus${data.gotDayBonus ? ' got' : ''}`}>
              {data.gotDayBonus
                ? `⭐ Everything done! +${num(data.dayBonus)} bonus`
                : `${done} of ${counting.length} done${data.dayBonus > 0 ? ` · do them all for +${num(data.dayBonus)}!` : ''}`}
            </p>
          )}
          <ul className="credits-list">
            {items.map((i) => (
              <li key={i.id} className={`credits-item ${i.status || 'todo'}`}>
                <span className="credits-item-emoji">{i.emoji || '⭐'}</span>
                <span className="credits-item-name">{i.name}{news.isNew('daily', i.id) && <NewMark />}{i.time && <span className="credits-item-time">{i.time}</span>}</span>
                <span className="credits-item-pay">+{num(i.credits)}</span>
                <span className="credits-item-state">
                  <KidItemState item={i} day={data} isToday={isToday} busy={busy === i.id} onAsk={ask} onBrush={onBrush} />
                </span>
              </li>
            ))}
          </ul>
          {!data.canAsk && items.some((i) => !i.status && !isBrush(i)) && (
            <p className="muted">That was a while ago: ask a grown-up if something's missing.</p>
          )}
          <div className="stack credits-lines">
            {week && <p className="credits-line">{week}</p>}
            {streak && <p className="credits-line">{streak}</p>}
          </div>

          <button className="btn" onClick={() => setShowHistory((x) => !x)}>{showHistory ? 'Hide what I earned' : '📜 What I earned and spent'}</button>
          {showHistory && history && (
            <ul className="kid-money-list">
              {!history.history.length && <li><span /><span className="muted">Nothing yet.</span><span /></li>}
              {history.history.slice(0, 60).map((h) => (
                <li key={h.id}>
                  <b className={h.amount < 0 ? 'money-out' : 'money-in'}>{h.amount > 0 ? '+' : ''}{num(h.amount)}</b>
                  <span>{h.text}</span>
                  <span className="muted small">{h.day ? shortDay(h.day) : ''}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function KidItemState({ item: i, day, isToday, busy, onAsk, onBrush }) {
  if (i.status === 'done') return <b className="credits-done">✓ Done</b>;
  if (i.status === 'skipped') return <span className="muted">Not needed today</span>;
  if (i.status === 'asked') {
    return (
      <>
        <span className="credits-waiting">⏳ Waiting for a grown-up</span>
        <button className="btn link small" onClick={() => onAsk(i, true)} disabled={busy}>Take it back</button>
      </>
    );
  }
  if (isBrush(i)) {
    if (isToday && onBrush) return <button className="btn small" onClick={onBrush}>🪥 Brush to earn it</button>;
    return <span className="muted">Not brushed</span>;
  }
  if (i.kind === 'chore') return <span className="muted">{isToday ? 'A grown-up checks chores off' : 'No chore'}</span>;
  if (!day.canAsk) return <span className="muted">Not done</span>;
  return (
    <>
      {i.status === 'no' && <span className="muted small">Not this time.</span>}
      <button className="btn primary" onClick={() => onAsk(i, false)} disabled={busy}>{i.status === 'no' ? 'Ask again' : 'I did it!'}</button>
    </>
  );
}

