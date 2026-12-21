import { useEffect, useState } from 'react';
import { api } from '../api.js';
import AvatarStage, { partUrl } from './AvatarStage.jsx';
import { fullLook, tabPiece } from './look.js';
import { num } from '../credits/data.js';

// "Make it mine": a kid trying on colors, hairstyles, eye and eyebrow
// styles, a mouth and clothes for their avatar, from its parts set. The
// avatar wears each choice straight away; Save keeps it. Pieces with a
// price show a lock until the kid buys them (owned: { <slot>: [options] },
// credits: what they have, onBuy(slot, option)); they can try them on, but
// only save what's theirs. Colors are free.
const NO_MOVES = [];

export default function AvatarCreator({ avatar, look, backdrop, owned, credits, onBuy, onSave, onClose }) {
  const parts = avatar.parts;
  const [draft, setDraft] = useState(() => fullLook(parts, look));
  const sections = sectionsOf(parts);
  const [at, setAt] = useState(sections[0]?.key);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const section = sections.find((s) => s.key === at) || sections[0];
  const changed = JSON.stringify(draft) !== JSON.stringify(fullLook(parts, look));

  const [buying, setBuying] = useState(false);
  const mine = (s, o) => !o.price || !owned || (owned[s.id] || []).includes(o.id);
  // The pieces it's wearing that the kid hasn't bought yet.
  const locked = parts.slots.map((s) => ({ s, o: s.options.find((o) => o.id === draft.slots[s.id]) })).filter(({ s, o }) => o && !mine(s, o));
  const lockedHere = section?.slot && locked.find((l) => l.s.id === section.slot.id);

  async function buy({ s, o }) {
    if (!window.confirm(`Buy the ${o.label} for ${num(o.price)} credits?`)) return;
    setBuying(true);
    setError('');
    try {
      await onBuy(s.id, o.id);
    } catch (e) {
      setError(e.message);
    }
    setBuying(false);
  }

  // hex null: back to how the piece is painted (a tab color).
  const setColor = (id, hex) => setDraft((d) => {
    const colors = { ...d.colors, [id]: hex };
    if (!hex) delete colors[id];
    return { ...d, colors };
  });
  const setSlot = (id, value) => setDraft((d) => ({ ...d, slots: { ...d.slots, [id]: value } }));

  async function save() {
    if (locked.length) {
      setError(`Buy the 🔒 ${locked.map((l) => l.o.label).join(' and the ')} first, or pick ${locked.length === 1 ? 'another one' : 'other ones'}.`);
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave(draft);
    } catch (e) {
      setError(e.message);
      setSaving(false);
    }
  }

  function close() {
    if (changed && !window.confirm('Leave without saving your changes?')) return;
    onClose();
  }

  return (
    <div className="build-screen avatar-screen avatar-creator">
      <header className="build-header">
        <button data-back className="btn" onClick={close}>← Back</button>
        <div className="build-title grow">✏️ Make it mine</div>
        {owned && credits != null && <span className="creator-credits" title="Your credits">🪙 {num(credits)}</span>}
        <button className="btn" title="Start again" onClick={() => setDraft(fullLook(parts, {}))}>↺<span className="btn-words"> Start again</span></button>
        <button className="btn primary" onClick={save} disabled={saving || !changed}>{saving ? 'Saving…' : 'Save'}</button>
      </header>
      {error && <p className="error">{error}</p>}
      {/* No added moves here: the built-in standing about keeps its hands away from its face. */}
      <AvatarStage avatar={avatar} moves={NO_MOVES} look={draft} backdrop={backdrop} auto={false} focus={section?.focus} />
      <div className="creator-panel">
        <div className="creator-tabs">
          {sections.map((s) => (
            <button key={s.key} className={`btn${s.key === section?.key ? ' primary' : ''}`} onClick={() => setAt(s.key)}>{s.label}</button>
          ))}
        </div>
        {section?.slot && (
          <div className="creator-options">
            {section.slot.options.filter((o) => !o.hidden).map((o) => (
              <button key={o.id} className={`creator-option${draft.slots[section.slot.id] === o.id ? ' active' : ''}`}
                onClick={() => setSlot(section.slot.id, o.id)}>
                {o.thumb ? <AuthImg src={partUrl(avatar, o.thumb)} alt="" /> : <span className="creator-noimg">{o.label[0]}</span>}
                <span>{o.label}</span>
                {!mine(section.slot, o) && <span className="creator-price">🔒 {num(o.price)}</span>}
              </button>
            ))}
          </div>
        )}
        {lockedHere && (
          <div className="creator-buy">
            <span className="grow">🔒 The <b>{lockedHere.o.label}</b> is {num(lockedHere.o.price)} credits. You have {num(credits)}.</span>
            {credits >= lockedHere.o.price
              ? <button className="btn primary" onClick={() => buy(lockedHere)} disabled={buying}>{buying ? 'Buying…' : '🪙 Buy it'}</button>
              : <span className="small">Brush your teeth and do your daily list to earn more!</span>}
          </div>
        )}
        {(section?.colors || []).map((c) => {
          if (c.onlyWith && draft.slots[c.onlyWith.slot] !== c.onlyWith.option) return null;
          // A tab color: the swatches of the piece worn now, and first its own
          // painted look; a locked piece has none.
          const piece = c.byOption && tabPiece(c, draft.slots);
          if (c.byOption && (!piece || piece.locked)) return null;
          let swatches = piece ? piece.swatches.filter((hex) => hex !== piece.default) : c.swatches;
          // The color they have now stays to pick, even when it's not in the row (any more).
          const now = draft.colors[c.id];
          if (now && !swatches.includes(now) && now !== piece?.default) swatches = [now, ...swatches];
          return (
            <div key={c.id} className="creator-swatches" aria-label={c.label}>
              {section.slot && <span className="small muted">{c.label}</span>}
              {piece && (
                <button className={`creator-swatch painted${!draft.colors[c.id] ? ' active' : ''}`}
                  style={{ background: piece.default }} title="As it comes" onClick={() => setColor(c.id, null)}>✨</button>
              )}
              {swatches.map((hex) => (
                <button key={hex} className={`creator-swatch${draft.colors[c.id] === hex ? ' active' : ''}`}
                  style={{ background: hex }} title={hex} onClick={() => setColor(c.id, hex)} />
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// The creator's tabs: colors on their own (skin, hair), then each slot with
// the colors that go with it (eyes: style + color; top: the tab color, or
// the color of the top that's picked, from the colors' onlyWith).
export function sectionsOf(parts) {
  const out = [];
  const paired = (s) => parts.colors.filter((c) => c.id === s.preview || c.onlyWith?.slot === s.id || c.slot === s.id);
  const inSlot = new Set(parts.slots.flatMap(paired));
  for (const c of parts.colors) {
    if (inSlot.has(c)) continue;
    out.push({ key: `c-${c.id}`, label: c.label, colors: [c], focus: c.id === 'skin' ? 'body' : 'face' });
  }
  for (const s of parts.slots) {
    // The slot's own focus if it has one; else clothes (slots with their
    // own colors) are seen whole and the rest up close.
    const clothes = parts.colors.some((c) => c.onlyWith?.slot === s.id || c.slot === s.id);
    out.push({ key: `s-${s.id}`, label: s.label, slot: s, colors: paired(s), focus: s.focus || (clothes ? 'body' : 'face') });
  }
  return out;
}

// A picture from the server (which needs the sign-in, so not a plain <img src>).
const loaded = new Map();
export function AuthImg({ src, alt }) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    let live = true;
    if (!loaded.has(src)) {
      loaded.set(src, fetch(src, { headers: api.authHeaders() })
        .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(r.status))))
        .then((b) => URL.createObjectURL(b))
        .catch((e) => { loaded.delete(src); throw e; }));
    }
    loaded.get(src).then((u) => live && setUrl(u)).catch(() => {});
    return () => { live = false; };
  }, [src]);
  return url ? <img src={url} alt={alt} /> : <span className="creator-noimg" />;
}
