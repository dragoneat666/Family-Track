import { useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import AvatarStage, { builtInActions, partUrl } from '../../avatar/AvatarStage.jsx';
import { AuthImg, sectionsOf } from '../../avatar/AvatarCreator.jsx';
import { finishSet, fullLook, hiddenSlots, nodesOf, pick } from '../../avatar/look.js';
import { num } from '../../credits/data.js';
import { MarkNewButton } from '../../news.jsx';

// The parts viewer (Kids Setup -> Avatars -> 🧩 Parts): every choice in an
// avatar's parts set, worn on the avatar when tapped. Grown-ups can rename
// the choices, groups and colors, pick each group's starting choice, hide
// pieces from kids (and bring them back from Hidden pieces), set what a
// piece costs in credits (free ones are every kid's straight away; the
// starting choice is always free), set how each piece takes color (the
// grown-up's row of colors, its own, or none: always as it's painted), and
// have the app take each piece's picture. The changes are kept on the
// server apart from the parts set, so a new parts zip keeps them.
const NO_MOVES = [];
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

// What to fit in a piece's picture (see AvatarScene.snapshot), and how much
// room around it: eye and eyebrow pictures close up, mouths by VRoid's mouth
// material (or where a mouth usually is), head pieces (hair, faces, hats:
// the groups Make it mine shows close up) down to the shoulders, clothes
// whole.
const VROID_MOUTH = 'N00_000_00_FaceMouth_00_FACE';
function framesFor(slot, option, focus) {
  if (slot.kind === 'texture') return [[{ materials: [slot.material] }, 1.25]];
  if (slot.kind === 'restingFace') return [[{ materials: [VROID_MOUTH] }, 1.4], ['mouth', 1]];
  const nodes = nodesOf(option);
  return nodes.length ? [[{ nodes, head: focus === 'face' }, 1.25]] : [];
}

const modeText = (c, mode) => ({
  palette: c.palette ? '🎨 Avatar colors' : '🖌️ Its own colors',
  own: '🖌️ Its own colors',
  none: '🔒 No color change'
}[mode]);
// What the choices mean, under a group that has a color.
const modeHelp = (c) => `${c.palette ? `🎨 Avatar colors: the ${c.palette} row on the Avatars page. 🖌️ Its own: the colors it came with.`
  : '🖌️ Its own colors: the colors it came with.'} 🔒 No color change: always as it’s painted. Until a kid picks a color, each piece is as it’s painted.`;

const KIND_TEXT = {
  show: 'Pieces of the avatar: one of them is shown at a time.',
  texture: 'Pictures put on the avatar (eyes, eyebrows).',
  restingFace: 'How its face rests.'
};

export default function AvatarParts({ avatar, call, error, setError, onData, onClose }) {
  const parts = avatar.parts;
  const sections = sectionsOf(parts);
  const [tab, setTab] = useState(parts.slots[0]?.id || 'colors');
  const [look, setLook] = useState(() => fullLook(parts, {}, { hidden: true }));
  const [renaming, setRenaming] = useState(null); // { key, body, name, fileLabel }
  const [pricing, setPricing] = useState(null); // { key, slot, option, price }
  const [busy, setBusy] = useState(null); // what it's doing, e.g. 'Taking pictures… 3 of 30'
  const sceneRef = useRef(null);
  const [ruledOut, setRuledOut] = useState([]); // moves the pieces worn now rule out
  const [actions, setActions] = useState(builtInActions()); // what it can do with what it wears: [key, label]
  const lookCheck = useRef(0);
  function lookOn(scene) {
    const n = ++lookCheck.current;
    const now = scene.actions();
    scene.ruledOut().then((list) => { if (n === lookCheck.current) { setActions(now); setRuledOut(list); } }).catch(() => {});
  }
  const stopRef = useRef(false);
  const topRef = useRef(null);
  useEffect(() => { topRef.current?.scrollIntoView({ block: 'start' }); }, []);

  const slot = parts.slots.find((s) => s.id === tab);
  const tabColor = slot && parts.colors.find((c) => c.slot === slot.id);
  const focus = slot ? sections.find((s) => s.slot?.id === slot.id)?.focus || 'face' : 'body';
  const hidden = parts.slots.flatMap((s) => s.options.filter((o) => o.hidden).map((o) => ({ slot: s, option: o })));

  async function edit(body) {
    const d = await call(() => api.put(`/api/avatars/${avatar.id}/parts/edit`, body));
    if (d) onData(d);
    return d;
  }

  async function rename(e) {
    e.preventDefault();
    if (await edit({ ...renaming.body, label: renaming.name.trim() })) setRenaming(null);
  }

  // As kids get it: a piece that hides this slot (the Minecraft chest, the top) comes off.
  const wear = (s, o) => setLook((l) => ({ ...l, slots: pick(parts, l.slots, s.id, o.id) }));

  // Puts the piece on (with what its group's pictures are taken with, and
  // what its own are), takes its picture and saves it. False if there's
  // nothing of it to see.
  async function picture(s, o, turn = 0) {
    const scene = sceneRef.current;
    if (!scene?.vrm) return false;
    const frames = framesFor(s, o, sections.find((x) => x.slot?.id === s.id)?.focus);
    if (!frames.length) return false;
    const want = fullLook(parts, { colors: look.colors, slots: { ...look.slots, ...(s.previewWith || {}), ...(o.previewWith || {}), [s.id]: o.id } }, { hidden: true });
    setLook(want);
    await scene.setLook(parts, want, (p) => partUrl(avatar, p), api.authHeaders(), { hidden: true });
    await wait(300); // swinging hair and clothes settle
    let blob = null;
    for (const [frame, margin] of frames) {
      blob = await scene.snapshot(frame, { turn, margin });
      if (blob) break;
    }
    if (!blob) return false;
    const form = new FormData();
    form.append('slot', s.id);
    form.append('option', o.id);
    form.append('picture', blob, 'picture.png');
    const d = await call(() => api.upload('POST', `/api/avatars/${avatar.id}/parts/picture`, form));
    if (d) onData(d);
    return !!d;
  }

  async function takeOne(s, o) {
    setBusy('Taking its picture…');
    const ok = await picture(s, o, sceneRef.current?.userTurn || 0);
    setBusy(null);
    if (!ok) setError(`Nothing of ${o.label} to take a picture of`);
  }

  async function takeAll() {
    const before = look;
    const all = parts.slots.flatMap((s) => s.options.map((o) => [s, o]));
    const missed = [];
    stopRef.current = false;
    for (let i = 0; i < all.length && !stopRef.current; i++) {
      setBusy(`Taking pictures… ${i + 1} of ${all.length}`);
      if (!(await picture(...all[i]))) missed.push(all[i][1].label);
    }
    setBusy(null);
    setLook(before);
    if (missed.length) setError(`No picture for: ${missed.join(', ')} (nothing of it to see)`);
  }

  const renameForm = (key) => renaming?.key === key && (
    <form className="row wrap grow" onSubmit={rename}>
      <input autoFocus value={renaming.name} maxLength={40} placeholder={renaming.fileLabel}
        onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} />
      <button className="btn primary small">Save</button>
      <button type="button" className="btn small" onClick={() => setRenaming(null)}>Cancel</button>
      <span className="muted small">Empty: the parts set’s own name{renaming.fileLabel ? ` (${renaming.fileLabel})` : ''}</span>
    </form>
  );
  const priceForm = (key) => pricing?.key === key && (
    <form className="row wrap grow" onSubmit={async (e) => {
      e.preventDefault();
      if (await edit({ slot: pricing.slot, option: pricing.option, price: Number(pricing.price) || 0 })) setPricing(null);
    }}>
      <span>🪙</span>
      <input autoFocus type="number" min="0" max="100000" step="10" value={pricing.price} placeholder="0"
        onChange={(e) => setPricing({ ...pricing, price: e.target.value })} style={{ width: '7em' }} />
      <span>credits</span>
      <button className="btn primary small">Save</button>
      <button type="button" className="btn small" onClick={() => setPricing(null)}>Cancel</button>
      <span className="muted small">0: free, every kid has it straight away</span>
    </form>
  );
  // A finish set's pieces in a group (the Minecraft chest in diamond, copper,
  // iron and gold) are one entry, as kids see them: its dots put a look on,
  // and its prices are set together.
  function finishGroup(s, set) {
    const key = `f-${s.id}-${set.id}`;
    const looks = s.options.filter((o) => o.finish === set.id && !o.hidden);
    const on = looks.find((o) => o.id === look.slots[s.id]);
    const shown = on || looks[0];
    const label = (o) => set.options.find((f) => f.id === o.id)?.label || o.label;
    const swatch = (o) => set.options.find((f) => f.id === o.id)?.swatch;
    const price = (o) => (s.default === o.id ? '⭐ free' : o.price ? num(o.price) : 'free');
    // One price for the set (the flame sword): one field, saved on every look.
    const priced = set.samePrice ? looks.slice(0, 1) : looks;
    return (
      <div key={key} className={`parts-piece${on ? ' active' : ''}`}>
        <button className="parts-thumb" title="Put it on" onClick={() => wear(s, shown)}>{thumb(shown)}</button>
        {pricing?.key === key ? (
          <form className="stack grow" onSubmit={async (e) => {
            e.preventDefault();
            for (const o of priced) {
              const p = Number(pricing.prices[o.id]) || 0;
              if (s.default !== o.id && p !== (o.price || 0) && !(await edit({ slot: s.id, option: o.id, price: p }))) return;
            }
            setPricing(null);
          }}>
            {priced.filter((o) => s.default !== o.id).map((o) => (
              <label key={o.id} className="row small finish-price">
                {!set.samePrice && <span className="finish-dots"><span style={{ background: swatch(o) }} /></span>}
                <span className="grow">{set.samePrice ? `${set.label} (${looks.map(label).join(' and ')})` : label(o)}</span>
                <input type="number" min="0" max="100000" step="10" placeholder="0" value={pricing.prices[o.id]} style={{ width: '7em' }}
                  onChange={(e) => setPricing({ ...pricing, prices: { ...pricing.prices, [o.id]: e.target.value } })} />
              </label>
            ))}
            <span className="row wrap">
              <button className="btn primary small">Save</button>
              <button type="button" className="btn small" onClick={() => setPricing(null)}>Cancel</button>
              <span className="muted small">0: free, every kid has it straight away</span>
            </span>
          </form>
        ) : (
          <>
            <span className="grow">
              <b>{set.label}</b>
              {set.row ? (
                <span className="row wrap finish-words"> <span className="muted small">{set.row}:</span>
                  {looks.map((o) => (
                    <button key={o.id} className={`btn small${o.id === look.slots[s.id] ? ' primary' : ''}`} onClick={() => wear(s, o)}>{label(o)}</button>
                  ))}
                </span>
              ) : (
                <span className="finish-dots finish-pick">
                  {looks.map((o) => (
                    <button key={o.id} className={o.id === look.slots[s.id] ? 'on' : ''} style={{ background: swatch(o) }}
                      title={`${label(o)}: put it on`} aria-label={label(o)} onClick={() => wear(s, o)} />
                  ))}
                </span>
              )}
              {shown.hides?.length > 0 && (
                <span className="muted small"> · takes off the {shown.hides.map((h) => parts.slots.find((x) => x.id === h)?.label || h).join(' and ')}</span>
              )}
              {looks.map((o) => <PieceNotes key={o.id} parts={parts} o={o} name={label(o)} />)}
              <br /><span className="small">🪙 {set.samePrice ? `${price(looks[0])}, both together` : looks.map((o) => `${label(o)} ${price(o)}`).join(' · ')}</span>
              <br /><span className="muted small">Rename it and its looks on the Avatars page (🎨 Avatar colors).</span>
            </span>
            <span className="row wrap parts-buttons">
              <button className="btn small" onClick={() => { setRenaming(null); setPricing({ key, prices: Object.fromEntries(looks.map((o) => [o.id, o.price || ''])) }); }}>🪙 Prices</button>
              <button className="btn small" disabled={!!busy} title={`Take the ${label(shown)} picture from the way the avatar is turned`} onClick={() => takeOne(s, shown)}>📷 {label(shown)}</button>
              {!looks.some((o) => s.default === o.id) && (
                <button className="btn small" onClick={async () => { for (const o of looks) if (!(await edit({ slot: s.id, option: o.id, hidden: true }))) return; }}>🙈 Hide all</button>
              )}
            </span>
          </>
        )}
      </div>
    );
  }

  const startRename = (key, body, x) => { setPricing(null); setRenaming({ key, body, name: x.label, fileLabel: x.fileLabel || x.label }); };
  const was = (x) => x.fileLabel && <span className="muted small"> · was {x.fileLabel}</span>;
  const thumb = (o) => (o.thumb ? <AuthImg src={partUrl(avatar, o.thumb)} alt="" /> : <span className="creator-noimg">{o.label[0]}</span>);

  // How a piece takes color, if its tab has a color for it.
  function colorChoice(s, o) {
    const c = parts.colors.find((x) => x.slot === s.id);
    const p = c?.byOption?.[o.id];
    if (!p) return null;
    const modes = c.palette ? ['palette', 'own', 'none'] : ['palette', 'none'];
    return (
      <span className="row wrap parts-color">
        <i className="parts-dot" style={{ background: p.default }} title="As it’s painted" />
        <select value={c.palette ? p.colorMode : p.colorMode === 'none' ? 'none' : 'palette'} aria-label={`${o.label}: colors`}
          onChange={(e) => edit({ slot: s.id, option: o.id, colorMode: e.target.value })}>
          {modes.map((m) => <option key={m} value={m}>{modeText(c, m)}</option>)}
        </select>
      </span>
    );
  }

  function piece(s, o, { inHidden = false } = {}) {
    const key = `o-${s.id}-${o.id}`;
    const starting = s.default === o.id;
    return (
      <div key={key} className={`parts-piece${look.slots[s.id] === o.id ? ' active' : ''}`}>
        <button className="parts-thumb" title="Put it on" onClick={() => wear(s, o)}>{thumb(o)}</button>
        {renameForm(key) || priceForm(key) || (
          <>
            <span className="grow">
              <b>{o.label}</b>{was(o)}
              {inHidden && <span className="muted small"> · in {s.label}</span>}
              {o.finish && finishSet(parts, o.finish) && (
                <span className="muted small finish-dots" title={finishSet(parts, o.finish).options.map((f) => f.label).join(', ')}> · {finishSet(parts, o.finish).label} colors
                  {finishSet(parts, o.finish).options.map((f) => <span key={f.id} className={f.id === o.id ? 'on' : ''} style={{ background: f.swatch }} />)}
                </span>
              )}
              {o.hides?.length > 0 && (
                <span className="muted small"> · takes off the {o.hides.map((h) => parts.slots.find((x) => x.id === h)?.label || h).join(' and ')}</span>
              )}
              <PieceNotes parts={parts} o={o} />
              <br /><span className="small">{starting ? '⭐ Starting choice · free' : o.price ? `🪙 ${num(o.price)} credits` : 'Free'}</span>
              {colorChoice(s, o)}
            </span>
            <span className="row wrap parts-buttons">
              <button className="btn small" onClick={() => startRename(key, { slot: s.id, option: o.id }, o)}>Rename</button>
              {!starting && <button className="btn small" onClick={() => { setRenaming(null); setPricing({ key, slot: s.id, option: o.id, price: o.price || '' }); }}>🪙 Price</button>}
              {!starting && !o.hidden && <button className="btn small" onClick={() => edit({ slot: s.id, default: o.id })}>⭐ Make starting</button>}
              <button className="btn small" disabled={!!busy} title="Take its picture from the way the avatar is turned" onClick={() => takeOne(s, o)}>📷</button>
              {o.hidden
                ? <button className="btn small primary" onClick={() => edit({ slot: s.id, option: o.id, hidden: false })}>Bring back</button>
                : !starting && <button className="btn small" onClick={() => edit({ slot: s.id, option: o.id, hidden: true })}>🙈 Hide</button>}
              {!o.hidden && <MarkNewButton kind="piece" item={`${avatar.id}/${s.id}/${o.id}`} call={call} />}
            </span>
          </>
        )}
      </div>
    );
  }

  function goesWith(c) {
    if (c.byOption) {
      const s = parts.slots.find((x) => x.id === c.slot);
      return `One color for ${s?.label || c.slot}, kept when they change pieces: set each piece’s colors in ${s?.label || c.slot}`;
    }
    if (c.onlyWith) {
      const s = parts.slots.find((x) => x.id === c.onlyWith.slot);
      return `With ${s?.label || c.onlyWith.slot}: ${s?.options.find((o) => o.id === c.onlyWith.option)?.label || c.onlyWith.option}`;
    }
    const s = parts.slots.find((x) => x.preview === c.id);
    return s ? `With ${s.label}` : 'Its own tab';
  }

  return (
    <div className="stack" ref={topRef}>
      <div className="row wrap">
        <button data-back className="btn" onClick={onClose}>← Back</button>
        <h3 className="grow parts-title">🧩 {avatar.name}: parts</h3>
        <button className="btn" onClick={takeAll} disabled={!!busy}>📷 Take all pictures</button>
      </div>
      {error && <p className="error">{error}</p>}
      {busy && (
        <div className="card row">
          <span className="grow">{busy}</span>
          {busy.startsWith('Taking pictures') && <button className="btn small" onClick={() => { stopRef.current = true; }}>Stop</button>}
        </div>
      )}
      <div className="parts-layout">
        <section className="card stack parts-stage-card">
          <AvatarStage avatar={avatar} moves={NO_MOVES} look={look} auto={false} focus={focus} allowHidden sceneRef={sceneRef}
            onLook={lookOn} className="avatar-preview parts-stage" />
          <div className="avatar-moves">
            {actions.filter(([key]) => !ruledOut.includes(key)).map(([key, label]) => (
              <button key={key} className="btn small" onClick={() => sceneRef.current?.play(key)}>{label}</button>
            ))}
          </div>
          {ruledOut.length > 0 && (
            <p className="muted small">Not with what it’s wearing (an arm would go through it): {actions
              .filter(([key]) => ruledOut.includes(key)).map(([, label]) => label).join(', ')}.</p>
          )}
          <p className="muted small">Tap a piece to put it on; try the moves to check nothing pokes through.
            Swipe the avatar to turn it: a piece’s 📷 takes its picture from that side.</p>
        </section>

        <div className="stack">
          <div className="creator-tabs">
            {parts.slots.map((s) => (
              <button key={s.id} className={`btn${tab === s.id ? ' primary' : ''}`} onClick={() => setTab(s.id)}>{s.label}</button>
            ))}
            <button className={`btn${tab === 'colors' ? ' primary' : ''}`} onClick={() => setTab('colors')}>🎨 Colors</button>
            <button className={`btn${tab === 'hidden' ? ' primary' : ''}`} onClick={() => setTab('hidden')}>🙈 Hidden pieces ({hidden.length})</button>
          </div>

          {slot && (
            <section className="card stack">
              <div className="row wrap">
                {renameForm(`s-${slot.id}`) || (
                  <>
                    <span className="grow"><b>{slot.label}</b>{was(slot)}<br /><span className="muted small">{KIND_TEXT[slot.kind]}</span></span>
                    <button className="btn small" onClick={() => startRename(`s-${slot.id}`, { slot: slot.id }, slot)}>Rename group</button>
                  </>
                )}
              </div>
              {tabColor && <p className="muted small">{tabColor.label}: one color for the group, kept when they change pieces. {modeHelp(tabColor)}</p>}

              {hiddenSlots(parts, look.slots)[slot.id] && (
                <p className="muted small">🙈 Hidden now under the {hiddenSlots(parts, look.slots)[slot.id].option.label}: putting one of these on takes it off.</p>
              )}
              <div className="parts-pieces">{slot.options.filter((o) => !o.hidden).map((o, i, shown) => {
                const set = o.finish && finishSet(parts, o.finish);
                if (!set) return piece(slot, o);
                // The set's entry where its first look is; its other looks are in it.
                return shown.findIndex((x) => x.finish === o.finish) === i ? finishGroup(slot, set) : null;
              })}</div>
              {slot.options.some((o) => o.hidden) && (
                <p className="muted small">{slot.options.filter((o) => o.hidden).length} hidden: see 🙈 Hidden pieces.</p>
              )}
            </section>
          )}

          {tab === 'colors' && (
            <section className="card stack">
              <p className="muted small">Colors kids can pick. They show up with the group they go with in Make it mine.
                The rows of avatar colors are on the Avatars page.</p>
              {parts.colors.map((c) => {
                const key = `c-${c.id}`;
                const dots = c.byOption ? Object.values(c.byOption).map((p) => p.default) : c.swatches;
                return (
                  <div key={key} className="parts-piece">
                    <span className="parts-swatches">{[...new Set(dots)].slice(0, 9).map((hex) => <i key={hex} style={{ background: hex }} />)}</span>
                    {renameForm(key) || (
                      <>
                        <span className="grow"><b>{c.label}</b>{was(c)}<br /><span className="muted small">{goesWith(c)}</span>
                          {c.palette && !c.byOption && (
                            <span className="row wrap parts-color" title={modeHelp(c)}>
                              <select value={c.colorMode} aria-label={`${c.label}: colors`}
                                onChange={(e) => edit({ color: c.id, colorMode: e.target.value })}>
                                {['palette', 'own'].map((m) => <option key={m} value={m}>{modeText(c, m)}</option>)}
                              </select>
                            </span>
                          )}
                        </span>
                        <button className="btn small" onClick={() => startRename(key, { color: c.id }, c)}>Rename</button>
                      </>
                    )}
                  </div>
                );
              })}
            </section>
          )}

          {tab === 'hidden' && (
            <section className="card stack">
              <p className="muted small">Kids don’t see hidden pieces, and anyone wearing one goes back to its group’s starting choice.
                Tap one to put it on here; <b>Bring back</b> gives it back to the kids.</p>
              {!hidden.length && <p className="muted">Nothing hidden.</p>}
              {hidden.map(({ slot: s, option: o }) => piece(s, o, { inHidden: true }))}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

// What a piece does besides showing: the slots it swaps (the Minecraft chest
// shows the sword in the hand) and the moves it changes. name: what to call
// it (a finish set's look).
function PieceNotes({ parts, o, name }) {
  const notes = [];
  for (const [slot, map] of Object.entries(o.swaps || {})) {
    const s = parts.slots.find((x) => x.id === slot);
    const opt = (id) => s?.options.find((x) => x.id === id)?.label || id;
    for (const [a, b] of Object.entries(map)) notes.push(`shows ${s?.label || slot} “${opt(b)}” in place of “${opt(a)}”`);
  }
  const built = Object.fromEntries(builtInActions());
  const moves = Object.entries(o.moves || {});
  const off = moves.filter(([, v]) => v === false).map(([k]) => built[k] || k);
  const own = moves.filter(([k, v]) => typeof v === 'string' && built[k]).map(([k]) => built[k]);
  const extra = moves.filter(([k, v]) => v && typeof v === 'object').map(([, v]) => v.label);
  if (off.length) notes.push(`no ${off.join(', ')}`);
  if (own.length) notes.push(`its own ${own.join(', ')}`);
  if (extra.length) notes.push(`adds ${extra.join(', ')}`);
  if (!notes.length) return null;
  return <><br /><span className="muted small">{name ? `${name}: ` : ''}{notes.join(' · ')}</span></>;
}
