import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Sheet, Reorder } from '../lists/ui.jsx';
import { useParentCall } from '../screens/parent/useParentCall.js';
import { dayTitle, addDays, todayDay, shortDay, WEEKDAYS, fromDay } from '../calendar/data.js';
import { num, creditsText, isBrush, KINDS, kindLabel } from './data.js';

const DAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const HOURS = Array.from({ length: 23 }, (_, h) => h + 1);
const hourName = (h) => (h === 12 ? 'noon' : h < 12 ? `${h} AM` : `${h - 12} PM`);
const TIMES = ['Morning', 'After school', 'Before dinner', 'Before bed', 'In bed'];
const daysText = (days) => (!days ? 'Every day' : days.join() === '1,2,3,4,5' ? 'School days' : days.join() === '0,6' ? 'Weekends' : days.map((d) => WEEKDAYS[d].slice(0, 3)).join(', '));
const askDay = (day) => {
  const t = todayDay();
  return day === t ? 'today' : day === addDays(t, -1) ? 'yesterday' : `${WEEKDAYS[fromDay(day).getDay()]} ${shortDay(day)}`;
};
const SOURCE = { brush: 'by brushing', chore: 'by a chore', ask: 'asked + OK’d', 'grown-up': 'by a grown-up' };

// Grown-ups' Credits screen: asks waiting for an OK, each kid's daily list
// on any day (tick, "not today", undo), giving or taking credits, and the
// list itself and its amounts, all editable.
export default function CreditsScreen({ onAuthLost }) {
  const { error, call } = useParentCall(onAuthLost);
  const [asks, setAsks] = useState(null);
  const [list, setList] = useState(null); // { items, kids, amounts }
  const [kidId, setKidId] = useState(null);
  const [day, setDay] = useState(todayDay());
  const [data, setData] = useState(null);
  const [editing, setEditing] = useState(null); // an item, or {} for a new one
  const [adjusting, setAdjusting] = useState(false);
  const [history, setHistory] = useState(null);
  const [amounts, setAmounts] = useState(false);

  async function loadAsks() {
    const r = await call(() => api.get('/api/credits/asks'));
    if (r) setAsks(r.asks);
  }
  async function loadList() {
    const r = await call(() => api.get('/api/credits/items'));
    if (r) {
      setList(r);
      setKidId((k) => k ?? r.kids[0]?.id ?? null);
    }
  }
  async function loadDay(id = kidId, d = day) {
    if (id == null) return;
    const r = await call(() => api.get(`/api/credits/${id}/day?day=${d}`));
    if (r) setData(r);
  }
  useEffect(() => {
    loadAsks();
    loadList();
    const again = () => { if (document.visibilityState === 'visible') { loadAsks(); loadDay(); } };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, []);
  useEffect(() => { setData(null); loadDay(kidId, day); }, [kidId, day]);

  async function answer(a, yes) {
    const r = await call(() => api.post(`/api/credits/marks/${a.id}/${yes ? 'ok' : 'no'}`));
    if (r) {
      setAsks(r.asks);
      if (a.kid.id === kidId) loadDay();
    }
  }
  async function okAll() {
    for (const a of asks) await answer(a, true);
  }
  async function setMark(item, status) {
    const r = await call(() => api.post(`/api/credits/${kidId}/set`, { itemId: item.id, day, status }));
    if (r) {
      setData(r);
      loadAsks();
    }
  }
  async function saveList(fn) {
    const r = await call(fn);
    if (r) {
      setList(r);
      loadDay();
      return true;
    }
    return false;
  }

  const kid = list?.kids.find((k) => k.id === kidId);
  const isToday = data && day === data.today;
  const realAsks = asks?.filter((a) => !a.kid.isTest) || [];

  return (
    <div className="stack credits-screen">
      {error && <p className="error">{error}</p>}

      {realAsks.length > 0 && (
        <section className="card stack credits-asks">
          <div className="row wrap">
            <h3>⏳ Waiting for your OK</h3>
            {realAsks.length > 1 && <button className="btn small primary" onClick={okAll}>✓ OK all {realAsks.length}</button>}
          </div>
          <ul className="credits-ask-list">
            {realAsks.map((a) => (
              <li key={a.id} style={{ '--c': a.kid.color }}>
                <span className="credits-ask-text">
                  <b>{a.kid.emoji} {a.kid.name}</b>: {a.item.emoji} {a.item.name} <span className="muted small">({askDay(a.day)})</span>
                </span>
                <span className="row">
                  <button className="btn small primary" onClick={() => answer(a, true)}>✓ OK +{num(a.item.credits)}</button>
                  <button className="btn small" onClick={() => answer(a, false)}>Not this time</button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {list && !list.kids.length && <p className="muted">No kid accounts yet.</p>}
      {list && list.kids.length > 0 && (
        <section className="card stack" style={{ '--c': kid?.color }}>
          <div className="row wrap credits-kids">
            {list.kids.map((k) => (
              <button key={k.id} className={`btn${k.id === kidId ? ' primary' : ''}`} onClick={() => setKidId(k.id)}>{k.emoji} {k.name}</button>
            ))}
          </div>
          {data && (
            <div className="row wrap credits-kid-total">
              <b>🪙 {creditsText(data.credits)}</b>
              <button className="btn small" onClick={() => setAdjusting(true)}>Give or take</button>
              <button className="btn small" onClick={() => setHistory(true)}>History</button>
            </div>
          )}
          <div className="credits-daynav small-nav">
            <button className="btn small" onClick={() => setDay(addDays(day, -1))} disabled={!data || day <= data.earliest} aria-label="The day before">◀</button>
            <h3>{dayTitle(day, data?.today)}</h3>
            <button className="btn small" onClick={() => setDay(addDays(day, 1))} disabled={!data || isToday} aria-label="The next day">▶</button>
          </div>
          {!data && <div className="spinner" />}
          {data && (
            <>
              {!data.items.length && <p className="muted">Nothing on the list this day.</p>}
              <ul className="credits-admin-list">
                {data.items.map((i) => (
                  <li key={i.id} className={`credits-admin-item ${i.status || 'todo'}`}>
                    <span className="credits-admin-name">{i.emoji} {i.name} <span className="muted small">+{num(i.credits)}{i.time ? ` · ${i.time}` : ''}</span></span>
                    <span className="credits-admin-state">
                      {i.status === 'done' && <><b className="credits-done">✓ Done</b> <span className="muted small">{SOURCE[i.source] || ''}</span></>}
                      {i.status === 'skipped' && <span className="muted">Not today</span>}
                      {i.status === 'asked' && <span className="credits-waiting">⏳ Asked</span>}
                      {i.status === 'no' && <span className="muted small">You said not this time</span>}
                    </span>
                    <span className="row credits-admin-buttons">
                      {i.status === 'asked' ? (
                        <>
                          <button className="btn small primary" onClick={() => answer({ id: i.markId, kid: { id: kidId } }, true)}>✓ OK</button>
                          <button className="btn small" onClick={() => answer({ id: i.markId, kid: { id: kidId } }, false)}>Not this time</button>
                        </>
                      ) : i.status === 'done' || i.status === 'skipped' ? (
                        <button className="btn small" onClick={() => setMark(i, null)}>Undo</button>
                      ) : (
                        <>
                          <button className="btn small primary" onClick={() => setMark(i, 'done')}>✓ Done</button>
                          <button className="btn small" onClick={() => setMark(i, 'skipped')} title="Not needed this day: still counts for the day bonus">Not today</button>
                        </>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
              {data.items.length > 0 && (
                <p className="muted small">
                  {data.gotDayBonus ? `⭐ Everything done: +${num(data.dayBonus)} day bonus. ` : data.dayBonus > 0 ? `All done (or “not today”) earns +${num(data.dayBonus)}. ` : ''}
                  Earned this day: {num(data.earned)}.
                  {data.week?.days > 0 && ` Brushed twice a day ${data.week.days} ${data.week.days === 1 ? 'day' : 'days'} in a row.`}
                  {data.streak?.run > 0 && ` ${data.streak.run} ${data.streak.run === 1 ? 'brush' : 'brushes'} in a row.`}
                </p>
              )}
              <p className="muted small">Ticking a brushing counts as a brush (and toward brushes in a row). Undo takes back its credits, and the day’s or week’s bonus if it made one.</p>
            </>
          )}
        </section>
      )}

      {list && (
        <section className="card stack">
          <div className="row wrap">
            <h3>📋 The daily list</h3>
            <button className="btn small primary" onClick={() => setEditing({})}>＋ Add</button>
            <button className="btn small" onClick={() => setAmounts(true)}>Bonuses + prices</button>
          </div>
          {!list.items.length && <p className="muted">Nothing on the list. Add things like “Read for 15 minutes”.</p>}
          <Reorder ids={list.items.map((i) => i.id)} onOrder={(ids) => saveList(() => api.put('/api/credits/items/order', { ids }))}>
            {(id) => {
              const i = list.items.find((x) => x.id === id);
              return (
                <button className="credits-list-row" onClick={() => setEditing(i)}>
                  <span><b>{i.emoji} {i.name}</b> <span className="credits-list-pay">+{num(i.credits)}</span></span>
                  <span className="muted small">
                    {[i.time, daysText(i.days), i.kids ? i.kids.map((k) => list.kids.find((x) => x.id === k)?.emoji).join('') : '', i.kind === 'ask' ? '' : kindLabel(i.kind)].filter(Boolean).join(' · ')}
                  </span>
                </button>
              );
            }}
          </Reorder>
          <p className="muted small">
            Kids tap “I did it!” on theirs (today or yesterday) and you OK it here or from the phone notification.
            Brushing and chores tick themselves. Changes show on earlier days too; what was already earned stays.
          </p>
        </section>
      )}

      {editing && (
        <ItemEditor item={editing} kids={list.kids} onClose={() => setEditing(null)}
          onSave={async (body) => {
            const ok = await saveList(() => (editing.id ? api.put(`/api/credits/items/${editing.id}`, body) : api.post('/api/credits/items', body)));
            if (ok) setEditing(null);
          }}
          onDelete={editing.id && (async () => {
            if (!window.confirm(`Take “${editing.name}” off the list?\n\nIt goes from today on. Earlier days keep it, and what it earned.`)) return;
            if (await saveList(() => api.del(`/api/credits/items/${editing.id}`))) setEditing(null);
          })} />
      )}
      {amounts && list && (
        <AmountsSheet amounts={list.amounts} call={call} onClose={() => setAmounts(false)}
          onSaved={() => { loadList(); loadDay(); setAmounts(false); }} />
      )}
      {adjusting && kid && (
        <AdjustSheet kid={kid} onClose={() => setAdjusting(false)}
          onSave={async (amount, note) => {
            const r = await call(() => api.post(`/api/credits/${kid.id}/adjust`, { amount, note }));
            if (r) { setAdjusting(false); loadDay(); }
          }} />
      )}
      {history && kid && <HistorySheet kid={kid} call={call} onChanged={() => loadDay()} onClose={() => setHistory(null)} />}
    </div>
  );
}

function ItemEditor({ item, kids, onSave, onDelete, onClose }) {
  const [name, setName] = useState(item.name || '');
  const [emoji, setEmoji] = useState(item.emoji || '');
  const [kind, setKind] = useState(item.kind || 'ask');
  const [credits, setCredits] = useState(item.credits ?? 50);
  const [time, setTime] = useState(item.time || '');
  const [days, setDays] = useState(item.days || null);
  const [who, setWho] = useState(item.kids || null);
  const [busy, setBusy] = useState(false);
  const toggleDay = (d) => setDays((x) => (x.includes(d) ? x.filter((y) => y !== d) : [...x, d].sort()));
  const toggleKid = (id) => setWho((x) => (x?.includes(id) ? x.filter((y) => y !== id) : [...(x || []), id]));
  const n = Number(credits);
  const ok = name.trim() && Number.isFinite(n) && n >= 0 && (!days || days.length) && (!who || who.length);

  return (
    <Sheet title={item.id ? `Change ${item.name}` : 'New thing to do'} onClose={onClose} closeLabel="Cancel">
      <div className="row">
        <label className="credits-emoji-field">Emoji
          <input value={emoji} maxLength={8} placeholder="📚" onChange={(e) => setEmoji(e.target.value)} />
        </label>
        <label className="grow">What
          <input autoFocus={!item.id} value={name} maxLength={40} placeholder="e.g. Read for 15 minutes" onChange={(e) => setName(e.target.value)} />
        </label>
      </div>
      <label>Credits each time
        <input type="number" inputMode="numeric" min="0" step="10" value={credits} onChange={(e) => setCredits(e.target.value)} />
      </label>
      <label>When (shows on the list)
        <input value={time} maxLength={30} list="credit-times" placeholder="e.g. Before bed" onChange={(e) => setTime(e.target.value)} />
        <datalist id="credit-times">{TIMES.map((t) => <option key={t} value={t} />)}</datalist>
      </label>
      <label>What ticks it
        <select value={kind} onChange={(e) => setKind(e.target.value)}>
          {KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
        </select>
      </label>
      {isBrush({ kind }) && <p className="muted small">A brush the camera counts ticks it by itself (morning or evening by the time, set under Bonuses + prices).</p>}
      {kind === 'chore' && <p className="muted small">Ticked when any chore is checked off for that kid in Chores (the money stays separate).</p>}

      <div className="field">Days
        <div className="row wrap">
          <button className={`btn small${!days ? ' primary' : ''}`} onClick={() => setDays(null)}>Every day</button>
          <button className={`btn small${days ? ' primary' : ''}`} onClick={() => setDays(days || [1, 2, 3, 4, 5])}>Some days</button>
        </div>
        {days && (
          <div className="row wrap">
            {DAY_LETTERS.map((letter, d) => (
              <button type="button" key={d} className={`rem-day${days.includes(d) ? ' on' : ''}`} onClick={() => toggleDay(d)}
                aria-label={WEEKDAYS[d]} aria-pressed={days.includes(d)}>{letter}</button>
            ))}
          </div>
        )}
        {days && !days.length && <span className="error small">Pick at least one day</span>}
      </div>

      {kids.length > 1 && (
        <div className="field">For
          <div className="row wrap">
            <button className={`btn small${!who ? ' primary' : ''}`} onClick={() => setWho(null)}>Every kid</button>
            {kids.map((k) => (
              <button key={k.id} className={`btn small${who?.includes(k.id) ? ' primary' : ''}`} onClick={() => toggleKid(k.id)}
                style={{ '--c': k.color }}>{k.emoji} {k.name}</button>
            ))}
          </div>
        </div>
      )}

      <div className="row wrap">
        <button className="btn primary" disabled={!ok || busy}
          onClick={async () => { setBusy(true); await onSave({ name, emoji, kind, credits: Math.round(n), time, days, kids: who }); setBusy(false); }}>
          {item.id ? 'Save' : 'Add it'}
        </button>
        {onDelete && <button className="btn danger" onClick={onDelete}>Take off the list</button>}
      </div>
    </Sheet>
  );
}

function AmountsSheet({ amounts, call, onClose, onSaved }) {
  const [a, setA] = useState(amounts);
  const set = (k) => (e) => setA({ ...a, [k]: e.target.value });
  async function save() {
    if (await call(() => api.put('/api/parent/settings', a))) onSaved();
  }
  return (
    <Sheet title="Bonuses + prices" onClose={onClose} closeLabel="Cancel">
      <label className="inline">Everything on a day’s list done
        <input type="number" min="0" step="10" value={a.dayBonus} onChange={set('dayBonus')} />
      </label>
      <label className="inline">Streak: every … brushes in a row
        <input type="number" min="0" max="20" value={a.streakBrushes} onChange={set('streakBrushes')} />
      </label>
      <label className="inline">… earns
        <input type="number" min="0" step="10" value={a.streakBonus} onChange={set('streakBonus')} />
      </label>
      <label className="inline">Both brushings 7 days in a row
        <input type="number" min="0" step="50" value={a.weekBonus} onChange={set('weekBonus')} />
      </label>
      <label className="inline">A puzzle piece costs
        <input type="number" min="1" step="10" value={a.piecePrice} onChange={set('piecePrice')} />
      </label>
      <label className="inline">A brush before
        <select value={a.brushSplitHour} onChange={set('brushSplitHour')}>
          {HOURS.map((h) => <option key={h} value={h}>{hourName(h)}</option>)}
        </select>
        is the morning one
      </label>
      <p className="muted small">Bonuses are credits on top of what each thing earns. “In a row” means no morning or bedtime brush
        missed (each within 17 hours of the last). 0 turns a bonus off.</p>
      <div className="row"><button className="btn primary" onClick={save}>Save</button></div>
    </Sheet>
  );
}

function AdjustSheet({ kid, onSave, onClose }) {
  const [give, setGive] = useState(true);
  const [amount, setAmount] = useState('100');
  const [note, setNote] = useState('');
  const n = Math.round(Number(amount));
  return (
    <Sheet title={`${kid.emoji} ${kid.name}: give or take credits`} onClose={onClose} closeLabel="Cancel">
      <div className="row">
        <button className={`btn small${give ? ' primary' : ''}`} onClick={() => setGive(true)}>Give</button>
        <button className={`btn small${!give ? ' primary' : ''}`} onClick={() => setGive(false)}>Take</button>
      </div>
      <label>Credits
        <input type="number" inputMode="numeric" min="1" step="10" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      <label>What for (they see this)
        <input value={note} maxLength={80} placeholder={give ? 'e.g. Helped with the groceries' : 'e.g. Fixing a mistake'} onChange={(e) => setNote(e.target.value)} />
      </label>
      <div className="row">
        <button className="btn primary" disabled={!(n > 0)} onClick={() => onSave(give ? n : -n, note)}>{give ? `Give ${num(n || 0)}` : `Take ${num(n || 0)}`}</button>
      </div>
    </Sheet>
  );
}

function HistorySheet({ kid, call, onChanged, onClose }) {
  const [h, setH] = useState(null);
  useEffect(() => { call(() => api.get(`/api/credits/${kid.id}/history`)).then((r) => r && setH(r)); }, [kid.id]);
  async function undo(e) {
    if (!window.confirm(`Undo ${e.amount > 0 ? 'giving' : 'taking'} ${num(Math.abs(e.amount))}?`)) return;
    const r = await call(() => api.del(`/api/credits/${kid.id}/adjust/${e.id}`));
    if (r) { setH(r); onChanged(); }
  }
  return (
    <Sheet title={`${kid.emoji} ${kid.name}'s credits`} onClose={onClose}>
      {!h && <div className="spinner" />}
      {h && <p><b>🪙 {creditsText(h.credits)}</b></p>}
      {h && !h.history.length && <p className="muted">Nothing yet.</p>}
      <ul className="credits-history">
        {h?.history.map((e) => (
          <li key={e.id}>
            <b className={e.amount < 0 ? 'money-out' : 'money-in'}>{e.amount > 0 ? '+' : ''}{num(e.amount)}</b>
            <span>{e.text}</span>
            <span className="muted small">{e.day ? shortDay(e.day) : ''}</span>
            {e.canUndo ? <button className="btn link small" onClick={() => undo(e)}>Undo</button> : <span />}
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
