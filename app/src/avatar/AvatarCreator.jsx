import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import AvatarStage, { partUrl } from './AvatarStage.jsx';
import { finishSet, fullLook, hiddenSlots, pick, shownSlots, tabPiece } from './look.js';
import { num } from '../credits/data.js';
import { NewMark, useSeen } from '../news.jsx';

// "Make it mine": a kid trying on colors, hairstyles, eye and eyebrow
// styles, a mouth and clothes for their avatar, from its parts set. The
// avatar wears each choice straight away; Save keeps it. Pieces with a
// price show a lock until the kid buys them (owned: { <slot>: [options] },
// credits: what they have, onBuy(slot, option)); they can try them on, but
// only save what's theirs. Colors are free. Finishes (the Minecraft chest in
// diamond, copper, iron or gold) are one piece with a row of swatches, each
// its own option with its own price. A piece that hides a slot (the chest
// hides the top) comes off when the kid picks something in that slot. A
// piece other pieces cover all of (a shirt under the robot chest and robot
// arms) stays picked, with a note that it shows when they come off. A finish
// set with a row (the flame sword: "Where") has word buttons, not color
// dots, and with samePrice it's one piece with one price. A choice a worn
// piece swaps (the sword at the hip under the Minecraft chest, which shows
// it in the hand) can't be picked then, and comes back when it's off.
// New pieces (news, from useNews) have a mark, and so do the tabs with some
// the kid hasn't opened yet. "Save as preset" saves the look and then asks
// what to call it (onSave(look, true)).
const NO_MOVES = [];

export default function AvatarCreator({ avatar, look, backdrop, owned, credits, news, onBuy, onSave, onClose }) {
  const parts = avatar.parts;
  const [draft, setDraft] = useState(() => fullLook(parts, look));
  const sections = sectionsOf(parts);
  const [at, setAt] = useState(sections[0]?.key);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const section = sections.find((s) => s.key === at) || sections[0];
  const changed = JSON.stringify(draft) !== JSON.stringify(fullLook(parts, look));

  const [buying, setBuying] = useState(false);
  // What the avatar wearing the draft can't show (AvatarLook.covered()).
  const [covered, setCovered] = useState({});
  const mine = (s, o) => !o.price || !owned || (owned[s.id] || []).includes(o.id);
  const isNew = (s, o) => !o.hidden && news.isNew('piece', `${avatar.id}/${s.id}/${o.id}`);
  const [opened, setOpened] = useState(() => new Set()); // the tabs they've been on
  useEffect(() => { setOpened((o) => new Set(o).add(section?.key)); }, [section?.key]);
  useSeen(news, 'piece', section?.slot?.options.filter((o) => !o.hidden).map((o) => `${avatar.id}/${section.slot.id}/${o.id}`));
  // The first new piece on a tab is brought into view (the row can be long).
  const firstNew = useRef(null);
  useEffect(() => { firstNew.current?.scrollIntoView({ inline: 'center', block: 'nearest' }); }, [section?.key, news.loaded]);
  // What kids call a piece: a samePrice set's name (the Flame sword), else its own.
  const nameOf = (o) => { const f = o.finish && finishSet(parts, o.finish); return f?.samePrice ? f.label : o.label; };
  // The pieces it's wearing that the kid hasn't bought yet.
  const locked = parts.slots.map((s) => ({ s, o: s.options.find((o) => o.id === draft.slots[s.id]) })).filter(({ s, o }) => o && !mine(s, o));
  const lockedHere = section?.slot && locked.find((l) => l.s.id === section.slot.id);

  async function buy({ s, o }) {
    if (!window.confirm(`Buy the ${nameOf(o)} for ${num(o.price)} credits?`)) return;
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
  const setSlot = (id, value) => setDraft((d) => ({ ...d, slots: pick(parts, d.slots, id, value) }));
  const under = hiddenSlots(parts, draft.slots);
  const s = section?.slot;
  const underHere = s && under[s.id];
  const coveredHere = s && !underHere && covered[s.id]?.length ? covered[s.id] : null;
  // The slot's pieces as kids see them: each finish set is one tile.
  const tiles = [];
  if (s) {
    const visible = s.options.filter((o) => !o.hidden);
    const done = new Set();
    for (const o of visible) {
      const set = o.finish && finishSet(parts, o.finish);
      if (!set) {
        tiles.push({ key: o.id, o, label: o.label, active: !underHere && draft.slots[s.id] === o.id, price: mine(s, o) ? 0 : o.price, fresh: isNew(s, o) });
      } else if (!done.has(set.id)) {
        done.add(set.id);
        const opts = visible.filter((x) => x.finish === set.id);
        const worn = opts.find((x) => x.id === draft.slots[s.id]);
        const shown = worn || opts.find((x) => mine(s, x)) || opts[0];
        const free = opts.some((x) => mine(s, x));
        tiles.push({ key: `f-${set.id}`, o: shown, label: set.label, active: !underHere && !!worn, price: free ? 0 : Math.min(...opts.map((x) => x.price)), fresh: opts.some((x) => isNew(s, x)) });
      }
    }
  }
  // The finish row of the piece worn on this tab (none: it has no finishes).
  const wornHere = s && !underHere && s.options.find((o) => o.id === draft.slots[s.id]);
  const finishes = wornHere?.finish && finishSet(parts, wornHere.finish);
  // Choices here a piece shown now swaps for another (the sword at the hip,
  // under a Minecraft chest): { <option>: what's swapping it, by name }.
  const { shown: showing, swapped } = shownSlots(parts, draft.slots);
  const blocked = {};
  for (const x of s ? parts.slots : []) {
    const o = showing[x.id] != null && x.options.find((y) => y.id === showing[x.id]);
    const set = o?.finish && finishSet(parts, o.finish);
    for (const k of Object.keys(o?.swaps?.[s.id] || {})) blocked[k] ??= set ? `${set.label} ${x.label.toLowerCase()}` : o.label;
  }
  const swappedHere = s && swapped[s.id];

  async function save(asPreset) {
    if (locked.length) {
      setError(`Buy the 🔒 ${locked.map((l) => nameOf(l.o)).join(' and the ')} first, or pick ${locked.length === 1 ? 'another one' : 'other ones'}.`);
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave(draft, asPreset);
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
        <button className="btn" title="Save as a preset" onClick={() => save(true)} disabled={saving}>⭐<span className="btn-words"> Save as preset</span></button>
        <button className="btn primary" onClick={() => save(false)} disabled={saving || !changed}>{saving ? 'Saving…' : 'Save'}</button>
      </header>
      {error && <p className="error">{error}</p>}
      {/* No added moves here: the built-in standing about keeps its hands away from its face. */}
      <AvatarStage avatar={avatar} moves={NO_MOVES} look={draft} backdrop={backdrop} auto={false} focus={section?.focus}
        onLook={(scene) => setCovered(scene.appearance?.covered() || {})} />
      <div className="creator-panel">
        <div className="creator-tabs">
          {sections.map((s) => (
            <button key={s.key} className={`btn${s.key === section?.key ? ' primary' : ''}`} onClick={() => setAt(s.key)}>{s.label}{!opened.has(s.key) && s.slot?.options.some((o) => isNew(s.slot, o)) && <NewMark />}</button>
          ))}
        </div>
        {s && (
          <div className="creator-options">
            {tiles.map(({ key, o, label, active, price, fresh }, i) => (
              <button key={key} ref={fresh && i === tiles.findIndex((t) => t.fresh) ? firstNew : undefined} className={`creator-option${active ? ' active' : ''}`}
                onClick={() => { if (!active) setSlot(s.id, o.id); }}>
                {o.thumb ? <AuthImg src={partUrl(avatar, o.thumb)} alt="" /> : <span className="creator-noimg">{label[0]}</span>}
                <span>{label}</span>
                {price > 0 && <span className="creator-price">🔒 {num(price)}</span>}
                {fresh && <NewMark corner />}
              </button>
            ))}
          </div>
        )}
        {underHere && <p className="small muted creator-under">🙈 Hidden under the {underHere.option.label}: picking one here takes it off.</p>}
        {coveredHere && <p className="small muted creator-under">🙈 Under the {coveredHere.map((c) => c.option.label).join(' and the ')}: what you pick here shows when {coveredHere.length === 1 ? 'it comes' : 'they come'} off.</p>}
        {swappedHere && (
          <p className="small muted creator-under">🔁 With the {blocked[swappedHere.from] || swappedHere.by.option.label} on, this shows as “{finishes?.options.find((f) => f.id === swappedHere.to)?.label || s.options.find((o) => o.id === swappedHere.to)?.label}”. Your pick comes back when it comes off.</p>
        )}
        {finishes?.row && (
          <div className="creator-swatches creator-words" aria-label={finishes.label}>
            <span className="small muted">{finishes.row}</span>
            {s.options.filter((o) => !o.hidden && o.finish === finishes.id).map((o) => {
              const f = finishes.options.find((x) => x.id === o.id);
              const no = blocked[o.id];
              return (
                <button key={o.id} className={`btn small${draft.slots[s.id] === o.id ? ' primary' : ''}`} disabled={!!no}
                  title={no ? `Not with the ${no}` : undefined} onClick={() => setSlot(s.id, o.id)}>
                  {mine(s, o) ? '' : '🔒 '}{f?.label || o.label}{no ? <span className="small"> · not with the {no}</span> : null}{isNew(s, o) && <NewMark />}
                </button>
              );
            })}
          </div>
        )}
        {finishes && !finishes.row && (
          <div className="creator-swatches" aria-label={finishes.label}>
            <span className="small muted">{finishes.label}</span>
            {s.options.filter((o) => !o.hidden && o.finish === finishes.id).map((o) => {
              const f = finishes.options.find((x) => x.id === o.id);
              return (
                <button key={o.id} className={`creator-finish${draft.slots[s.id] === o.id ? ' active' : ''}`} onClick={() => setSlot(s.id, o.id)}>
                  <span className="creator-swatch" style={{ background: f?.swatch || '#cccccc' }}>{mine(s, o) ? '' : '🔒'}</span>
                  <span>{f?.label || o.label}</span>
                  {isNew(s, o) && <NewMark />}
                </button>
              );
            })}
          </div>
        )}
        {lockedHere && (
          <div className="creator-buy">
            <span className="grow">🔒 The <b>{nameOf(lockedHere.o)}</b> is {num(lockedHere.o.price)} credits. You have {num(credits)}.</span>
            {credits >= lockedHere.o.price
              ? <button className="btn primary" onClick={() => buy(lockedHere)} disabled={buying}>{buying ? 'Buying…' : '🪙 Buy it'}</button>
              : <span className="small">Brush your teeth and do your daily list to earn more!</span>}
          </div>
        )}
        {(underHere ? [] : section?.colors || []).map((c) => {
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
