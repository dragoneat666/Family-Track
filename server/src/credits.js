import express from 'express';
import { db, getSettings } from './db.js';
import { httpError, requireAdult } from './auth.js';
import { today } from './config.js';
import { logEvent } from './log.js';
import { fromDay, dayKey } from './weeks.js';
import { markNew } from './news.js';

// Credits: what the kids earn and spend.
//
// Each kid has a daily list (the same list for everyone unless an item is
// for some kids only): brushing in the morning and evening, homework, a
// chore, exercises, reading... Each item is worth some credits and has a
// time it's meant for ("Before bed"); some are only on some weekdays.
//  - Brushing ticks itself: a counted brush (brush.js rules: finished, and
//    at least hoursBetween after the last one that counted) before
//    brushSplitHour ticks the morning brushing, after it the evening one.
//  - A chore checked off in Chores (money) ticks the "chore" item too.
//  - Everything else a kid asks for ("I did it!"), today or yesterday, and a
//    grown-up OKs (or says not this time). Grown-ups can also tick, untick
//    or say "not today" for any item on any day.
// Bonuses: every streakBrushes-th counted brush in a row (each within 17
// hours of the one before) earns streakBonus; both brushings ticked 7 days
// in a row earns weekBonus (again after 14, 21...); everything on a day's
// list done (or "not today") earns dayBonus. Day and week bonuses follow the
// ticks: unticking something takes that day's bonus back.
//
// Every credit is a row in brush_credits (the name is from when only
// brushing earned them): amount (+/-), kind, and what it was for. Kinds:
// task (a daily item), bonus (streak), week, day, given / taken (a grown-up,
// with a note), spent (a piece), brush / given (before the daily list).

const STREAK_GAP_MS = 17 * 3600e3;
const WEEK = 7; // days in a row for the week bonus
const KID_BACK = 1; // a kid can ask for today and yesterday
const SHOW_BACK = 60; // days back anyone can look at
const MAX_CREDITS = 100000;
const KINDS = ['ask', 'chore', 'brush_am', 'brush_pm'];

export const sqlTime = (s) => Date.parse(s.replace(' ', 'T') + 'Z');
const sqlStamp = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const addDays = (day, n) => { const d = fromDay(day); d.setDate(d.getDate() + n); return dayKey(d); };
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d ?? '')) && dayKey(fromDay(d)) === d;
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function kidRow(id) {
  const k = db.prepare('SELECT * FROM profiles WHERE id = ? AND is_parent = 0').get(Number(id));
  if (!k) throw httpError(404, 'No such kid');
  return k;
}
const kidList = () => db.prepare('SELECT id, name, emoji, color FROM profiles WHERE is_parent = 0 AND is_test = 0 ORDER BY sort, id').all();

// ---------- brushing ----------

// The counted brushes, oldest first: [{ id, t }]: finished brushes at least
// hoursBetween after the last counted one, and brushes given by a grown-up.
// The test kid's all count.
export function countedBrushes(profileId, settings = getSettings(), isTest = false) {
  const rows = db.prepare(`SELECT id, finished_at, manual FROM brush_sessions
    WHERE profile_id = ? AND completed = 1 AND finished_at >= datetime('now', '-400 days') ORDER BY finished_at, id`).all(profileId);
  const gapMs = isTest ? 0 : settings.hoursBetween * 3600e3;
  const out = [];
  let last = null;
  for (const r of rows) {
    const t = sqlTime(r.finished_at);
    if (r.manual || last == null || t - last >= gapMs) {
      out.push({ id: r.id, t });
      last = t;
    }
  }
  return out;
}

// How many brushes in a row end with the last counted one.
function runOf(counted) {
  let run = 0;
  for (let i = counted.length - 1; i >= 0; i--) {
    run++;
    if (i === 0 || counted[i].t - counted[i - 1].t > STREAK_GAP_MS) break;
  }
  return run;
}

export const creditsOf = (profileId) => db.prepare('SELECT COALESCE(SUM(amount), 0) AS n FROM brush_credits WHERE profile_id = ?').get(profileId).n;

// run = brushes in a row now (0 once the next brush would come too late);
// toStreak = brushes still needed for a streak; toBonus = brushes to the
// next streak bonus.
export function streakInfo(profileId, settings = getSettings()) {
  const counted = countedBrushes(profileId, settings, !!kidRow(profileId).is_test);
  const last = counted[counted.length - 1];
  const run = last && Date.now() - last.t <= STREAK_GAP_MS ? runOf(counted) : 0;
  const n = settings.streakBrushes;
  return {
    streakBrushes: n,
    bonus: settings.streakBonus,
    run,
    on: n > 0 && run >= n,
    toStreak: n > 0 && run < n ? n - run : 0,
    toBonus: n > 0 ? n - (run % n) : 0
  };
}

// When a finished brush can next count, if that's in the future. ISO time.
export function nextCreditTime(profileId, settings = getSettings()) {
  const counted = countedBrushes(profileId, settings, false);
  const last = counted[counted.length - 1];
  if (!last) return null;
  const at = last.t + settings.hoursBetween * 3600e3;
  return at > Date.now() ? new Date(at).toISOString() : null;
}

function addCredit(profileId, amount, kind, { sessionId = null, markId = null, day = null, note = null, by = null } = {}) {
  db.prepare('INSERT INTO brush_credits (profile_id, amount, kind, session_id, mark_id, day, note, by_account) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(profileId, amount, kind, sessionId, markId, day, note, by);
  logEvent('credits', { kid: profileId, amount: amount > 0 ? `+${amount}` : amount, kind, session: sessionId, mark: markId, day, by, total: creditsOf(profileId) });
}

// Takes credits back (a tick undone, a bonus no longer earned), a log line each.
function dropCredits(profileId, why, where, ...args) {
  for (const r of db.prepare(`SELECT id, amount, kind FROM brush_credits WHERE ${where}`).all(...args)) {
    db.prepare('DELETE FROM brush_credits WHERE id = ?').run(r.id);
    logEvent('credits taken back', { kid: profileId, amount: -r.amount, kind: r.kind, why, total: creditsOf(profileId) });
  }
}

// The streak bonus, if this brush (the last counted one) is a 4th (8th...)
// in a row.
function streakBonus(kid, sessionId, settings) {
  const counted = countedBrushes(kid.id, settings, !!kid.is_test);
  const n = settings.streakBrushes;
  const amount = settings.streakBonus;
  if (!(n > 0 && amount > 0) || counted[counted.length - 1]?.id !== sessionId || runOf(counted) % n) return 0;
  addCredit(kid.id, amount, 'bonus', { sessionId, day: today() });
  return amount;
}

// ---------- the daily list ----------

const toItem = (r) => ({
  id: r.id, name: r.name, emoji: r.emoji || '', kind: r.kind, credits: r.credits, time: r.time_label || '',
  days: r.days ? JSON.parse(r.days) : null, kids: r.kids ? JSON.parse(r.kids) : null
});
const itemRow = (id) => {
  const r = db.prepare('SELECT * FROM daily_items WHERE id = ?').get(Number(id));
  if (!r) throw httpError(404, 'That one is gone');
  return toItem(r);
};
const allItems = () => db.prepare('SELECT * FROM daily_items WHERE deleted_on IS NULL ORDER BY sort, id').all().map(toItem);

// A kid's list on a day: what was on the list then, on that weekday, for
// them (the test kid gets everything).
function itemsFor(kid, day) {
  const dow = fromDay(day).getDay();
  return db.prepare('SELECT * FROM daily_items WHERE created_on <= ? AND (deleted_on IS NULL OR deleted_on > ?) ORDER BY sort, id')
    .all(day, day).map(toItem)
    .filter((i) => (!i.days || i.days.includes(dow)) && (kid.is_test || !i.kids || i.kids.includes(kid.id)));
}

const markRow = (itemId, profileId, day) => db.prepare('SELECT * FROM daily_marks WHERE item_id = ? AND profile_id = ? AND day = ?').get(itemId, profileId, day);
const marksOn = (profileId, day) => new Map(db.prepare('SELECT * FROM daily_marks WHERE profile_id = ? AND day = ?').all(profileId, day).map((m) => [m.item_id, m]));

// Tick an item done: its credits, then the day's and week's bonuses.
// Already done: nothing more (except for the test kid, who earns every time).
function markDone(kid, item, day, { source, by, sessionId = null }) {
  const out = { credit: 0, dayBonus: 0, weekBonus: 0, already: false };
  let m = markRow(item.id, kid.id, day);
  if (m?.status === 'done') {
    if (!kid.is_test) return { ...out, already: true };
  } else if (m) {
    db.prepare("UPDATE daily_marks SET status = 'done', source = ?, by_account = ?, session_id = ?, done_at = datetime('now') WHERE id = ?")
      .run(source, by, sessionId, m.id);
  } else {
    m = { id: Number(db.prepare(`INSERT INTO daily_marks (item_id, profile_id, day, status, source, by_account, session_id, done_at)
      VALUES (?, ?, ?, 'done', ?, ?, ?, datetime('now'))`).run(item.id, kid.id, day, source, by, sessionId).lastInsertRowid) };
  }
  if (item.credits > 0) addCredit(kid.id, item.credits, 'task', { markId: m.id, sessionId, day, by });
  return { ...out, credit: item.credits, ...settle(kid, day) };
}

// Untick: its credits go, and so does a brush a grown-up gave for it (with
// any streak bonus that brush earned).
function clearMark(kid, m) {
  dropCredits(kid.id, 'unticked', 'mark_id = ?', m.id);
  if (m.session_id && db.prepare('SELECT manual FROM brush_sessions WHERE id = ?').get(m.session_id)?.manual) {
    dropCredits(kid.id, 'unticked', 'session_id = ?', m.session_id);
    db.prepare('DELETE FROM brush_sessions WHERE id = ?').run(m.session_id);
  }
  db.prepare('DELETE FROM daily_marks WHERE id = ?').run(m.id);
  settle(kid, m.day);
}

const settle = (kid, day) => ({ dayBonus: settleDay(kid, day), weekBonus: settleWeeks(kid, day) });

// The day bonus: everything on the day's list done (or "not today", as long
// as something was done). Returns credits newly earned.
function settleDay(kid, day) {
  const items = itemsFor(kid, day);
  const marks = marksOn(kid.id, day);
  const st = (i) => marks.get(i.id)?.status;
  const all = items.length > 0 && items.every((i) => st(i) === 'done' || st(i) === 'skipped') && items.some((i) => st(i) === 'done');
  const have = db.prepare("SELECT id FROM brush_credits WHERE profile_id = ? AND kind = 'day' AND day = ?").all(kid.id, day);
  const amount = getSettings().dayBonus;
  if (all && !have.length && amount > 0) {
    addCredit(kid.id, amount, 'day', { day });
    return amount;
  }
  if (!all && have.length) dropCredits(kid.id, 'day list not all done now', "profile_id = ? AND kind = 'day' AND day = ?", kid.id, day);
  return 0;
}

// Days both brushings were ticked, from `from` on.
const fullDays = (profileId, from) => new Set(db.prepare(`
  SELECT m.day FROM daily_marks m JOIN daily_items i ON i.id = m.item_id
  WHERE m.profile_id = ? AND m.status = 'done' AND i.kind IN ('brush_am', 'brush_pm') AND m.day >= ?
  GROUP BY m.day HAVING COUNT(DISTINCT i.kind) = 2`).all(profileId, from).map((r) => r.day));

// Week bonuses from `from` to today, brought in line with the ticks (a day
// ticked late can finish a week; unticking one takes its week back).
// Returns credits newly earned.
function settleWeeks(kid, from) {
  const amount = getSettings().weekBonus;
  if (!(amount > 0)) return 0;
  const full = fullDays(kid.id, addDays(from, -400));
  let run = 0;
  for (let d = addDays(from, -1); full.has(d); d = addDays(d, -1)) run++;
  let gained = 0;
  const end = today();
  for (let d = from; d <= end; d = addDays(d, 1)) {
    run = full.has(d) ? run + 1 : 0;
    const due = run > 0 && run % WEEK === 0;
    const have = db.prepare("SELECT id FROM brush_credits WHERE profile_id = ? AND kind = 'week' AND day = ?").get(kid.id, d);
    if (due && !have) {
      addCredit(kid.id, amount, 'week', { day: d });
      gained += amount;
    } else if (!due && have) {
      dropCredits(kid.id, 'week not all done now', 'id = ?', have.id);
    }
  }
  return gained;
}

// Days in a row with both brushings (to today, or to yesterday while today
// can still be finished).
function weekInfo(kid) {
  const full = fullDays(kid.id, addDays(today(), -400));
  let d = full.has(today()) ? today() : addDays(today(), -1);
  let days = 0;
  for (; full.has(d); d = addDays(d, -1)) days++;
  return { bonus: getSettings().weekBonus, length: WEEK, days, toBonus: WEEK - (days % WEEK), todayFull: full.has(today()) };
}

const brushItem = (kid, day, kind) => itemsFor(kid, day).find((i) => i.kind === kind);
const brushKindNow = (settings) => (new Date().getHours() < settings.brushSplitHour ? 'brush_am' : 'brush_pm');

// A finished brush was saved (index.js): if it counts, it ticks the morning
// or evening brushing (by the time) and may earn the streak bonus.
export function brushCredits(profileId, sessionId, settings = getSettings()) {
  const kid = kidRow(profileId);
  const out = { credit: 0, streakBonus: 0, dayBonus: 0, weekBonus: 0, already: false, item: null };
  const counted = countedBrushes(kid.id, settings, !!kid.is_test);
  if (counted[counted.length - 1]?.id !== sessionId) return out;
  const day = today();
  const item = brushItem(kid, day, brushKindNow(settings));
  if (item) Object.assign(out, markDone(kid, item, day, { source: 'brush', by: kid.id, sessionId }), { item: item.kind });
  out.streakBonus = streakBonus(kid, sessionId, settings);
  return out;
}

// A grown-up ticks a brushing: recorded as a brush given by a grown-up (so
// it counts toward brushes in a row), at 8 am or 8 pm that day (or now, if
// that's still to come).
function giveBrush(kid, item, day, account, settings = getSettings()) {
  const at = fromDay(day);
  at.setHours(item.kind === 'brush_am' ? 8 : 20, 0, 0, 0);
  const sessionId = Number(db.prepare(`INSERT INTO brush_sessions (profile_id, local_date, seconds_brushed, seconds_paused, completed, manual, finished_at)
    VALUES (?, ?, ?, 0, 1, 1, ?)`).run(kid.id, day, settings.mainSeconds + settings.frontSeconds, sqlStamp(Math.min(at.getTime(), Date.now()))).lastInsertRowid);
  const r = markDone(kid, item, day, { source: 'grown-up', by: account.id, sessionId });
  return { ...r, streakBonus: streakBonus(kid, sessionId, settings) };
}

// "Give a brush credit" from app builds before the daily list: ticks this
// time of day's brushing (or the other one, if that's done).
export function giveBrushNow(profileId, account) {
  const kid = kidRow(profileId);
  const settings = getSettings();
  const day = today();
  const first = brushKindNow(settings);
  for (const kind of [first, first === 'brush_am' ? 'brush_pm' : 'brush_am']) {
    const item = brushItem(kid, day, kind);
    if (item && markRow(item.id, kid.id, day)?.status !== 'done') {
      let r;
      db.transaction(() => { r = giveBrush(kid, item, day, account, settings); })();
      return { ...r, item: kind, bonusCredit: r.streakBonus, credits: creditsOf(kid.id) };
    }
  }
  throw httpError(409, 'Both brushings are already ticked today');
}

// ---------- chores ----------

// A chore was checked off for these kids (chores.js): their "chore" item
// that day is done.
export function choreChecked(kidIds, day, account) {
  for (const id of kidIds) {
    const kid = kidRow(id);
    const item = itemsFor(kid, day).find((i) => i.kind === 'chore');
    if (item && markRow(item.id, kid.id, day)?.status !== 'done') markDone(kid, item, day, { source: 'chore', by: account.id });
  }
}
// ... and undone (before the check-off is deleted, so this one is still
// counted): untick it if the check-off ticked it and it was their only chore that day.
export function choreUnchecked(doneId) {
  const done = db.prepare('SELECT day FROM chore_done WHERE id = ?').get(doneId);
  if (!done) return;
  for (const { profile_id: id } of db.prepare('SELECT profile_id FROM money WHERE done_id = ?').all(doneId)) {
    const others = db.prepare('SELECT COUNT(*) AS n FROM money m JOIN chore_done d ON d.id = m.done_id WHERE m.profile_id = ? AND d.day = ? AND d.id != ?')
      .get(id, done.day, doneId).n;
    if (others) continue;
    const kid = kidRow(id);
    for (const m of db.prepare(`SELECT m.* FROM daily_marks m JOIN daily_items i ON i.id = m.item_id
      WHERE m.profile_id = ? AND m.day = ? AND i.kind = 'chore' AND m.source = 'chore'`).all(id, done.day)) clearMark(kid, m);
  }
}

// ---------- what the screens get ----------

function dayView(kid, day) {
  const marks = marksOn(kid.id, day);
  const items = itemsFor(kid, day).map((i) => {
    const m = marks.get(i.id);
    return { ...i, status: m?.status || null, markId: m?.id ?? null, source: m?.source || null, at: m?.done_at || m?.asked_at || null };
  });
  const s = getSettings();
  return {
    day,
    today: today(),
    weekday: WEEKDAYS[fromDay(day).getDay()],
    items,
    canAsk: day <= today() && day >= addDays(today(), -KID_BACK),
    dayBonus: s.dayBonus,
    gotDayBonus: !!db.prepare("SELECT 1 FROM brush_credits WHERE profile_id = ? AND kind = 'day' AND day = ?").get(kid.id, day),
    earned: db.prepare('SELECT COALESCE(SUM(amount), 0) AS n FROM brush_credits WHERE profile_id = ? AND day = ? AND amount > 0').get(kid.id, day).n
  };
}

export const weekFor = (profileId) => weekInfo(kidRow(profileId));

// For the kid home screen: today's list so far.
export function todayProgress(profileId) {
  const kid = kidRow(profileId);
  const marks = marksOn(kid.id, today());
  const items = itemsFor(kid, today()).filter((i) => marks.get(i.id)?.status !== 'skipped');
  return {
    done: items.filter((i) => marks.get(i.id)?.status === 'done').length,
    total: items.length,
    asked: items.filter((i) => marks.get(i.id)?.status === 'asked').length
  };
}

// The ids of what's on a kid's list today (for the "New" marks).
export const todayItemIds = (profileId) => itemsFor(kidRow(profileId), today()).map((i) => i.id);

function screenData(kid, day) {
  const s = getSettings();
  return {
    ...dayView(kid, day),
    credits: creditsOf(kid.id),
    streak: streakInfo(kid.id, s),
    week: weekInfo(kid),
    piecePrice: s.piecePrice,
    earliest: addDays(today(), -SHOW_BACK)
  };
}

const pickDay = (v) => {
  const day = v == null || v === '' ? today() : String(v);
  if (!isDay(day) || day > today() || day < addDays(today(), -SHOW_BACK)) throw httpError(400, `Pick a day from the last ${SHOW_BACK} days`);
  return day;
};

// Asks waiting for a grown-up's OK, oldest first.
function waitingAsks() {
  return db.prepare(`
    SELECT m.id, m.day, m.asked_at, i.name, i.emoji, i.credits, p.id AS kidId, p.name AS kidName, p.emoji AS kidEmoji, p.color, p.is_test
    FROM daily_marks m JOIN daily_items i ON i.id = m.item_id JOIN profiles p ON p.id = m.profile_id
    WHERE m.status = 'asked' AND m.day >= ? ORDER BY m.asked_at, m.id`).all(addDays(today(), -SHOW_BACK)).map((a) => ({
    id: a.id, day: a.day, weekday: WEEKDAYS[fromDay(a.day).getDay()], askedAt: a.asked_at,
    item: { name: a.name, emoji: a.emoji || '', credits: a.credits },
    kid: { id: a.kidId, name: a.kidName, emoji: a.kidEmoji, color: a.color, isTest: !!a.is_test }
  }));
}
export const waitingCount = (profileId) => waitingAsks().filter((a) => a.kid.id === profileId).length;

// Phone notifications for grown-ups: each kid's ask, with an Approve button.
export function creditPlan(account) {
  if (!account.is_parent || account.is_test) return [];
  return waitingAsks().filter((a) => !a.kid.isTest).map((a) => ({
    id: `credit-ask-${a.id}`,
    at: sqlTime(a.askedAt),
    channel: 'reminders',
    quiet: false,
    title: `${a.item.emoji} ${a.kid.name}: ${a.item.name}`.trim(),
    body: `Asking for ${a.item.credits} credits${a.day === today() ? '' : ` (${a.weekday})`}`,
    actions: [{ id: 'ok', title: `Approve +${a.item.credits}`, post: { path: `/api/credits/marks/${a.id}/ok`, body: {} } }],
    tap: { screen: 'credits' }
  }));
}

// A kid's credits, newest first, each with what it was for.
function history(kid) {
  const rows = db.prepare(`
    SELECT c.*, i.name AS item, i.emoji, p.name AS piece, ch.name AS character
    FROM brush_credits c
    LEFT JOIN daily_marks m ON m.id = c.mark_id LEFT JOIN daily_items i ON i.id = m.item_id
    LEFT JOIN pieces p ON p.id = c.piece_id LEFT JOIN characters ch ON ch.id = c.character_id
    WHERE c.profile_id = ? ORDER BY c.created_at DESC, c.id DESC LIMIT 300`).all(kid.id);
  const s = getSettings();
  const what = (r) => {
    switch (r.kind) {
      case 'task': return `${r.emoji ? `${r.emoji} ` : ''}${r.item || 'Daily list'}`;
      case 'bonus': return `🔥 Streak bonus (${s.streakBrushes} brushes in a row)`;
      case 'week': return '🏆 Brushed twice a day for a week';
      case 'day': return '⭐ Everything on the list done';
      case 'spent': return `🧩 ${[r.piece, r.character].filter(Boolean).join(' of ') || 'A piece'}`;
      case 'brush': return '🪥 Brushing';
      case 'avatar': return `🧍 ${r.note || 'An avatar piece'}`;
      case 'refund': return `🔁 ${r.note || 'Character pieces traded in'}`;
      default:
        if (r.session_id) return '🪥 Brush given by a grown-up';
        return r.note || (r.amount > 0 ? '🎁 From a grown-up' : 'Taken off by a grown-up');
    }
  };
  return rows.map((r) => ({
    id: r.id, amount: r.amount, kind: r.kind, day: r.day || r.created_at.slice(0, 10), at: r.created_at, text: what(r), note: r.note || '',
    canUndo: (r.kind === 'given' || r.kind === 'taken') && !r.mark_id && !r.session_id
  }));
}

function cleanItem(b, was = {}) {
  const name = 'name' in b ? text(b.name, 40) : was.name;
  if (!name) throw httpError(400, 'Give it a name');
  const kind = 'kind' in b ? String(b.kind) : was.kind || 'ask';
  if (!KINDS.includes(kind)) throw httpError(400, 'Pick what ticks it');
  const credits = 'credits' in b ? Math.round(Number(b.credits)) : was.credits;
  if (!(credits >= 0 && credits <= MAX_CREDITS)) throw httpError(400, 'Check the credits');
  let days = 'days' in b ? b.days : was.days ?? null;
  if (days != null) {
    days = [...new Set((Array.isArray(days) ? days : []).map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
    if (!days.length) throw httpError(400, 'Pick at least one day');
    if (days.length === 7) days = null;
  }
  let kids = 'kids' in b ? b.kids : was.kids ?? null;
  if (kids != null) {
    const ok = new Set(kidList().map((k) => k.id));
    kids = [...new Set((Array.isArray(kids) ? kids : []).map(Number))].filter((id) => ok.has(id));
    if (!kids.length) throw httpError(400, 'Pick at least one kid');
    if (kids.length === ok.size) kids = null;
  }
  return {
    name, kind, credits, days, kids,
    emoji: 'emoji' in b ? text(b.emoji, 8) : was.emoji || '',
    time: 'time' in b ? text(b.time, 30) : was.time || ''
  };
}

function listData() {
  const s = getSettings();
  return {
    items: allItems(), kids: kidList(),
    amounts: { dayBonus: s.dayBonus, streakBrushes: s.streakBrushes, streakBonus: s.streakBonus, weekBonus: s.weekBonus, piecePrice: s.piecePrice, brushSplitHour: s.brushSplitHour }
  };
}

// ---------- routes ----------

export const creditsRouter = express.Router();

// Asks waiting for an OK, and answering one. (Before /:kid.)
creditsRouter.get('/asks', requireAdult, (req, res) => res.json({ asks: waitingAsks() }));

creditsRouter.post('/marks/:id/ok', requireAdult, (req, res) => {
  const m = db.prepare('SELECT * FROM daily_marks WHERE id = ?').get(Number(req.params.id));
  // Answered already (maybe on another phone): fine.
  if (m && m.status !== 'done') {
    db.transaction(() => markDone(kidRow(m.profile_id), itemRow(m.item_id), m.day, { source: 'ask', by: req.account.id }))();
  }
  res.json({ asks: waitingAsks() });
});

creditsRouter.post('/marks/:id/no', requireAdult, (req, res) => {
  db.prepare("UPDATE daily_marks SET status = 'no', by_account = ? WHERE id = ? AND status = 'asked'").run(req.account.id, Number(req.params.id));
  res.json({ asks: waitingAsks() });
});

// The daily list itself, and the amounts.
creditsRouter.get('/items', requireAdult, (req, res) => res.json(listData()));

creditsRouter.post('/items', requireAdult, (req, res) => {
  const i = cleanItem(req.body || {});
  const sort = db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM daily_items').get().n;
  const id = db.prepare('INSERT INTO daily_items (name, emoji, kind, credits, time_label, days, kids, sort, created_on) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(i.name, i.emoji, i.kind, i.credits, i.time, i.days && JSON.stringify(i.days), i.kids && JSON.stringify(i.kids), sort, today()).lastInsertRowid;
  markNew('daily', id);
  res.status(201).json(listData());
});

creditsRouter.put('/items/order', requireAdult, (req, res) => {
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number);
  const set = db.prepare('UPDATE daily_items SET sort = ? WHERE id = ?');
  db.transaction(() => ids.forEach((id, n) => set.run(n + 1, id)))();
  res.json(listData());
});

// A change shows on past days too (what was earned stays as it was).
creditsRouter.put('/items/:id', requireAdult, (req, res) => {
  const was = itemRow(req.params.id);
  const i = cleanItem(req.body || {}, was);
  db.prepare('UPDATE daily_items SET name = ?, emoji = ?, kind = ?, credits = ?, time_label = ?, days = ?, kids = ? WHERE id = ?')
    .run(i.name, i.emoji, i.kind, i.credits, i.time, i.days && JSON.stringify(i.days), i.kids && JSON.stringify(i.kids), was.id);
  // A change kids see is news.
  if (['name', 'credits', 'time', 'days', 'kids'].some((k) => JSON.stringify(i[k]) !== JSON.stringify(was[k]))) markNew('daily', was.id);
  res.json(listData());
});

// Off the list from today on; earlier days keep it (and what it earned).
creditsRouter.delete('/items/:id', requireAdult, (req, res) => {
  const i = itemRow(req.params.id);
  db.transaction(() => {
    db.prepare('UPDATE daily_items SET deleted_on = ? WHERE id = ?').run(today(), i.id);
    // Asks for it today go too.
    db.prepare("DELETE FROM daily_marks WHERE item_id = ? AND day >= ? AND status IN ('asked', 'no')").run(i.id, today());
  })();
  res.json(listData());
});

// One kid's things: kids only see their own.
creditsRouter.use('/:kid', (req, res, next) => {
  const id = Number(req.params.kid);
  if (!Number.isInteger(id)) return next('router');
  if (!req.account.is_parent && req.account.id !== id) throw httpError(403, "That's someone else's");
  req.kid = kidRow(id);
  next();
});

creditsRouter.get('/:kid/day', (req, res) => res.json(screenData(req.kid, pickDay(req.query.day))));

// A kid says they did something ("I did it!"), today or yesterday: it waits
// for a grown-up's OK. { itemId, day }
creditsRouter.post('/:kid/ask', (req, res) => {
  const kid = req.kid;
  const day = pickDay(req.body?.day);
  if (day < addDays(today(), -KID_BACK)) throw httpError(400, 'You can only check off today and yesterday');
  const item = itemsFor(kid, day).find((i) => i.id === Number(req.body?.itemId));
  if (!item) throw httpError(404, "That's not on the list that day");
  if (item.kind === 'brush_am' || item.kind === 'brush_pm') throw httpError(400, 'Brushing ticks itself when you brush');
  if (item.kind === 'chore') throw httpError(400, 'Ask a grown-up to check your chore off in Chores');
  const m = markRow(item.id, kid.id, day);
  if (m?.status === 'skipped') throw httpError(400, 'A grown-up said that one isn’t needed that day');
  if (m?.status !== 'done') {
    if (m) db.prepare("UPDATE daily_marks SET status = 'asked', source = 'ask', by_account = ?, asked_at = datetime('now') WHERE id = ?").run(req.account.id, m.id);
    else db.prepare("INSERT INTO daily_marks (item_id, profile_id, day, status, source, by_account, asked_at) VALUES (?, ?, ?, 'asked', 'ask', ?, datetime('now'))")
      .run(item.id, kid.id, day, req.account.id);
  }
  res.json(screenData(kid, day));
});

// Take an ask back (before a grown-up answers). ?itemId&day
creditsRouter.delete('/:kid/ask', (req, res) => {
  const day = pickDay(req.query.day);
  db.prepare("DELETE FROM daily_marks WHERE item_id = ? AND profile_id = ? AND day = ? AND status IN ('asked', 'no')").run(Number(req.query.itemId), req.kid.id, day);
  res.json(screenData(req.kid, day));
});

// A grown-up sets an item for a kid on a day: { itemId, day, status } with
// status 'done', 'skipped' ("not today") or null (back to not done).
creditsRouter.post('/:kid/set', requireAdult, (req, res) => {
  const kid = req.kid;
  const day = pickDay(req.body?.day);
  const item = itemsFor(kid, day).find((i) => i.id === Number(req.body?.itemId));
  if (!item) throw httpError(404, "That's not on the list that day");
  const status = req.body?.status ?? null;
  if (![null, 'done', 'skipped'].includes(status)) throw httpError(400, 'Done, not today, or not done');
  let r = null;
  db.transaction(() => {
    const m = markRow(item.id, kid.id, day);
    if (status === 'done') {
      if (m?.status === 'done') return;
      r = item.kind === 'brush_am' || item.kind === 'brush_pm'
        ? giveBrush(kid, item, day, req.account)
        : markDone(kid, item, day, { source: 'grown-up', by: req.account.id });
    } else if (status === 'skipped') {
      if (m?.status === 'skipped') return;
      if (m) clearMark(kid, m);
      db.prepare("INSERT INTO daily_marks (item_id, profile_id, day, status, source, by_account, done_at) VALUES (?, ?, ?, 'skipped', 'grown-up', ?, datetime('now'))")
        .run(item.id, kid.id, day, req.account.id);
      settle(kid, day);
    } else if (m) {
      clearMark(kid, m);
    }
  })();
  res.json({ ...screenData(kid, day), result: r });
});

// A grown-up gives or takes credits: { amount (+/-), note }.
creditsRouter.post('/:kid/adjust', requireAdult, (req, res) => {
  const amount = Math.round(Number(req.body?.amount));
  if (!amount || Math.abs(amount) > MAX_CREDITS) throw httpError(400, 'Check the amount');
  addCredit(req.kid.id, amount, amount > 0 ? 'given' : 'taken', { note: text(req.body?.note, 80) || null, by: req.account.id, day: today() });
  res.json({ credits: creditsOf(req.kid.id), history: history(req.kid) });
});

creditsRouter.get('/:kid/history', (req, res) => res.json({ credits: creditsOf(req.kid.id), history: history(req.kid) }));

// Undo a give or take.
creditsRouter.delete('/:kid/adjust/:id', requireAdult, (req, res) => {
  dropCredits(req.kid.id, 'give or take undone', "id = ? AND profile_id = ? AND kind IN ('given', 'taken') AND mark_id IS NULL AND session_id IS NULL",
    Number(req.params.id), req.kid.id);
  res.json({ credits: creditsOf(req.kid.id), history: history(req.kid) });
});
