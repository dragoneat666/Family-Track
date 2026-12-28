import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { photoUrl } from '../recipes/data.js';

// Pictures a grown-up sent (Kids Setup -> Pictures): a grid, newest first,
// and a picture opens full screen; swipe (or the arrows) for the next one.
// Kids only look. Opening the album marks them all seen, so the home tile's
// "new" count goes away; the ones that were new keep a dot while they're here.
// The tablet keeps each picture once it's been shown (photoUrl).

const listKey = () => `ft.pictures.${(api.url('') || 'here').replace(/[^\w]/g, '_').slice(-40)}`;
function readList() {
  try { return JSON.parse(localStorage.getItem(listKey())); } catch { return null; }
}

export function dayText(at) {
  const d = new Date(`${String(at).replace(' ', 'T')}Z`);
  if (Number.isNaN(d.getTime())) return '';
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86400000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: days < 7 ? 'long' : undefined, month: 'long', day: 'numeric', year: days > 300 ? 'numeric' : undefined });
}

export function Photo({ path, className = '', alt = '' }) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    let live = true;
    setUrl(null);
    if (path) photoUrl(path).then((u) => live && setUrl(u)).catch(() => {});
    return () => { live = false; };
  }, [path]);
  return url ? <img className={className} src={url} alt={alt} draggable="false" /> : <span className={`${className} picture-wait`} />;
}

// How many pictures are new to this kid (for the home tile), and whether
// there are any at all.
export function usePictureCount(profileId) {
  const [count, setCount] = useState(null);
  useEffect(() => {
    api.get(`/api/pictures/new?profile=${profileId}`).then(setCount).catch(() => {});
  }, [profileId]);
  return count;
}

export default function PicturesScreen({ profile, onExit }) {
  const [pictures, setPictures] = useState(readList);
  const [seenUpTo, setSeenUpTo] = useState(null); // as it was when they came in
  const [open, setOpen] = useState(null); // index of the picture shown big

  useEffect(() => {
    api.get(`/api/pictures?profile=${profile.id}`).then((r) => {
      setPictures(r.pictures);
      setSeenUpTo(r.seenUpTo ?? 0);
      try { localStorage.setItem(listKey(), JSON.stringify(r.pictures)); } catch { /* full */ }
      const top = r.pictures[0]?.id || 0;
      if (top > (r.seenUpTo ?? 0)) api.post('/api/pictures/seen', { profile: profile.id, upTo: top }).catch(() => {});
    }).catch(() => { /* no server: the kept list */ });
  }, [profile.id]);

  return (
    <div className="kid-page pictures-page" style={{ '--c': profile.color }}>
      <header className="kid-page-header">
        <button data-back className="btn" onClick={onExit}>← Back</button>
        <h1>📸 Pictures</h1>
      </header>

      {!pictures && <div className="spinner" />}
      {pictures && !pictures.length && <p className="muted">No pictures yet.</p>}

      {pictures?.length > 0 && (
        <div className="picture-grid">
          {pictures.map((p, i) => (
            <button key={p.id} className="picture-tile" onClick={() => setOpen(i)} aria-label={p.caption || 'Picture'}>
              <Photo path={p.thumb} />
              {seenUpTo != null && p.id > seenUpTo && <span className="picture-new">New</span>}
            </button>
          ))}
        </div>
      )}

      {open != null && pictures?.[open] && (
        <Viewer pictures={pictures} index={open} onIndex={setOpen} onClose={() => setOpen(null)} />
      )}
    </div>
  );
}

function Viewer({ pictures, index, onIndex, onClose }) {
  const p = pictures[index];
  const start = useRef(null);
  const [shift, setShift] = useState(0); // px, while a finger drags it
  const go = (d) => {
    const n = index + d;
    if (n >= 0 && n < pictures.length) onIndex(n);
  };

  useEffect(() => {
    const key = (e) => {
      if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  // The next ones load while this one is looked at.
  useEffect(() => {
    for (const n of [index + 1, index - 1]) if (pictures[n]) photoUrl(pictures[n].full).catch(() => {});
  }, [index]);

  function down(e) {
    start.current = { x: e.clientX, y: e.clientY };
  }
  function move(e) {
    if (start.current) setShift(e.clientX - start.current.x);
  }
  function up(e) {
    if (!start.current) return;
    const dx = e.clientX - start.current.x;
    const dy = e.clientY - start.current.y;
    start.current = null;
    setShift(0);
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1);
    else if (dy > 120 && Math.abs(dy) > Math.abs(dx) * 1.5) onClose();
  }

  return (
    <div className="picture-viewer" role="dialog" aria-label={p.caption || 'Picture'}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { start.current = null; setShift(0); }}>
      <div className="picture-big" style={{ transform: shift ? `translateX(${shift}px)` : undefined }}>
        <Photo key={p.id} path={p.full} />
      </div>
      <button data-back className="btn picture-close" onClick={onClose} aria-label="Close">✕</button>
      {index > 0 && <button className="btn picture-arrow left" onClick={() => go(-1)} aria-label="Newer">‹</button>}
      {index < pictures.length - 1 && <button className="btn picture-arrow right" onClick={() => go(1)} aria-label="Older">›</button>}
      <div className="picture-caption">
        {p.caption && <b>{p.caption}</b>}
        <small>{dayText(p.at)} · {index + 1} of {pictures.length}</small>
      </div>
    </div>
  );
}
