import { db } from './db.js';

// The "New" mark kids see on things a grown-up added (or showed again, or
// marked as new by hand): songs, backgrounds, stories, sleep sounds, avatars
// and their pieces and moves, exercises, chores and the daily list. (Pictures
// have their own count, pictures.js.)
//
// news has a row per thing: when it became new. news_seen has when each kid
// last had it in front of them, so it's new to a kid until they've opened the
// screen that shows it. Times (ms) are compared, so an id that's used again
// after a delete, or a thing marked again, is new again. Nothing stays new
// longer than NEW_DAYS, and what was there before a kid joined isn't new to
// them. Whether a thing can be seen at all (not hidden, still there) is up to
// whoever asks (index.js, /api/kids/:id/new).

const NEW_DAYS = 30;
export const NEWS_KINDS = ['song', 'songgroup', 'character', 'story', 'sleep', 'avatar', 'piece', 'move', 'exercise', 'chore', 'daily'];

export function markNew(kind, items) {
  const add = db.prepare(`INSERT INTO news (kind, item, at) VALUES (?, ?, ?)
    ON CONFLICT (kind, item) DO UPDATE SET at = excluded.at`);
  const at = Date.now();
  for (const i of [].concat(items)) add.run(kind, String(i), at);
}

// What's new to a kid: { <kind>: Set of item ids (text) }. New songs count
// twice: 'song' until they've opened the list of songs, and 'songgroup'
// (song ids too) until they've opened the picker of song groups.
export function newsFor(profileId) {
  const joined = db.prepare("SELECT CAST(strftime('%s', created_at) AS INTEGER) * 1000 AS at FROM profiles WHERE id = ?").get(profileId)?.at ?? 0;
  const from = Math.max(joined, Date.now() - NEW_DAYS * 86400000);
  const seen = new Map(db.prepare('SELECT kind, item, at FROM news_seen WHERE profile_id = ?').all(profileId).map((r) => [`${r.kind}|${r.item}`, r.at]));
  const out = Object.fromEntries(NEWS_KINDS.map((k) => [k, new Set()]));
  for (const r of db.prepare('SELECT kind, item, at FROM news WHERE at >= ?').all(from)) {
    for (const kind of r.kind === 'song' ? ['song', 'songgroup'] : [r.kind]) {
      if (out[kind] && !((seen.get(`${kind}|${r.item}`) ?? -1) >= r.at)) out[kind].add(r.item);
    }
  }
  return out;
}

export function markSeen(profileId, kind, items) {
  const add = db.prepare(`INSERT INTO news_seen (profile_id, kind, item, at) VALUES (?, ?, ?, ?)
    ON CONFLICT (profile_id, kind, item) DO UPDATE SET at = excluded.at`);
  const at = Date.now();
  db.transaction(() => { for (const i of items) add.run(profileId, kind, String(i), at); })();
}
