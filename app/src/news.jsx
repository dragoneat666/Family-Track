import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';

// The "New" marks on a kid's screens (server: news.js): what a grown-up added
// or changed that this kid hasn't had in front of them yet. A screen button
// has one while there's something new behind it, and the new thing itself has
// one. Opening the screen that shows it is what counts as seen; its mark
// stays while they're there, so they can find it, and is gone next time.

export function NewMark({ corner = false }) {
  return <span className={corner ? 'new-mark corner' : 'new-mark'}>New</span>;
}

// Seen things on their way to the server: what's new is asked for after them.
let sending = Promise.resolve();

// profile: the kid (null: nothing's new). Returns { loaded, tile(name),
// isNew(kind, id), all(kind), group(id), see(kind, ids), reload() }. What's new is read
// once (and by reload), so marks don't go away while a kid is looking.
export function useNews(profile) {
  const id = profile?.id ?? null;
  const [news, setNews] = useState(null);
  const sent = useRef(new Set());

  async function reload() {
    if (id == null) return;
    await sending;
    try {
      const r = await api.get(`/api/kids/${id}/new`);
      sent.current = new Set();
      setNews({ ...r, id, items: Object.fromEntries(Object.entries(r.items).map(([k, v]) => [k, new Set(v)])) });
    } catch { /* no marks this time */ }
  }
  useEffect(() => { setNews(null); reload(); }, [id]);

  const now = news?.id === id ? news : null;
  const isNew = (kind, item) => !!now?.items[kind]?.has(String(item));
  return {
    loaded: !!now,
    tile: (name) => !!now?.tiles[name],
    group: (groupId) => !!now?.songGroups.includes(groupId),
    isNew,
    all: (kind) => now?.items[kind] || [],
    see(kind, items) {
      const fresh = items.map(String).filter((i) => isNew(kind, i) && !sent.current.has(`${kind}|${i}`));
      if (!fresh.length) return;
      for (const i of fresh) sent.current.add(`${kind}|${i}`);
      sending = sending.then(() => api.post(`/api/kids/${id}/seen`, { kind, items: fresh })).catch(() => {});
    },
    reload
  };
}

// These are in front of the kid now (items: null or undefined while loading).
export function useSeen(news, kind, items) {
  const key = items ? items.join('|') : null;
  useEffect(() => { if (news.loaded && items) news.see(kind, items); }, [news.loaded, key]);
}

// For grown-ups: a small button that marks a thing New for the kids again,
// after changing it.
export function MarkNewButton({ kind, item, call }) {
  const [done, setDone] = useState(false);
  async function mark() {
    if (await call(() => api.post('/api/parent/news', { kind, item: String(item) }))) setDone(true);
  }
  return (
    <button className="btn small" onClick={mark} disabled={done} title="Show the New mark on this to the kids again" aria-label="Mark as new">
      {done ? '✓ New' : '✨'}
    </button>
  );
}
