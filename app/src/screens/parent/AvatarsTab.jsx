import { useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { useParentCall } from './useParentCall.js';
import AvatarStage, { builtInActions, MOVE_KINDS } from '../../avatar/AvatarStage.jsx';
import AvatarParts from './AvatarParts.jsx';
import AvatarColors from './AvatarColors.jsx';

// Avatars: each kid's own character, made in VRoid Studio (free) and
// exported as a .vrm file. Kids see an Avatar button once there's at least
// one; each kid has one (they can pick another on their Avatar screen).
// Moves are animations any avatar can do: Mixamo downloads (.fbx), .glb
// animations, VRM Animations (.vrma), or a character's dance copied over.
export default function AvatarsTab({ onAuthLost }) {
  const { error, setError, call } = useParentCall(onAuthLost);
  const [data, setData] = useState(null); // { avatars, moves }
  const [kids, setKids] = useState([]); // [{ id, name, emoji, avatar }]
  const [previewId, setPreviewId] = useState(null);
  const [progress, setProgress] = useState(null);
  const [renaming, setRenaming] = useState(null); // { what: 'avatar' | 'move', id, name }
  const [dances, setDances] = useState(null);
  const [auto, setAuto] = useState(true);
  const [viewing, setViewing] = useState(null); // avatar id in the parts viewer
  const sceneRef = useRef(null);
  const nameRef = useRef(null);
  const vrmRef = useRef(null);
  const movesRef = useRef(null);
  const replaceRef = useRef(null);
  const replaceId = useRef(null);
  const zipRef = useRef(null);
  const partsRef = useRef(null);
  const partsId = useRef(null);
  const [warnings, setWarnings] = useState([]);

  async function load() {
    const [d, profiles] = await Promise.all([call(() => api.get('/api/avatars')), call(() => api.get('/api/parent/profiles'))]);
    if (!d) return;
    setData(d);
    const kidList = (profiles || []).filter((p) => !p.isParent);
    const picks = await Promise.all(kidList.map((k) => api.get(`/api/avatars?kid=${k.id}`).then((r) => r.chosen).catch(() => null)));
    setKids(kidList.map((k, i) => ({ ...k, avatar: picks[i] })));
  }
  useEffect(() => { load(); }, []);

  // Whether kids can change their avatar's look (Make it mine).
  const [canMake, setCanMake] = useState(null);
  const [colorRows, setColorRows] = useState(null); // settings.avatarColors
  const [finishNames, setFinishNames] = useState({}); // settings.avatarFinishNames
  useEffect(() => {
    call(() => api.get('/api/settings')).then((s) => {
      if (!s) return;
      setCanMake(s.makeItMine !== false);
      setColorRows(s.avatarColors);
      setFinishNames(s.avatarFinishNames || {});
    });
  }, []);
  async function setMake(on) {
    const s = await call(() => api.put('/api/parent/settings', { makeItMine: on }));
    if (s) setCanMake(s.makeItMine !== false);
  }
  // New rows change the swatches in every parts set, so the avatars load again.
  async function saveColorRows(rows) {
    const s = await call(() => api.put('/api/parent/settings', { avatarColors: rows }));
    if (s) {
      setColorRows(s.avatarColors);
      await load();
    }
  }

  // A finish's new name (empty: the parts set's own), in every avatar that has it.
  async function renameFinish(setId, finishId, name) {
    const names = { ...finishNames, [setId]: { ...(finishNames[setId] || {}), [finishId]: name } };
    const s = await call(() => api.put('/api/parent/settings', { avatarFinishNames: names }));
    if (s) {
      setFinishNames(s.avatarFinishNames || {});
      await load();
    }
  }

  // Prices set from a finish's sheet: [{ avatarId, slot, option, price }].
  async function setPrices(list) {
    let ok = true;
    for (const p of list) {
      if (!(await call(() => api.put(`/api/avatars/${p.avatarId}/parts/edit`, { slot: p.slot, option: p.option, price: p.price })))) { ok = false; break; }
    }
    await load();
    return ok;
  }

  async function upload(path, form, method = 'POST') {
    setProgress(0);
    const r = await call(() => api.upload(method, path, form, setProgress));
    setProgress(null);
    if (r?.failed?.length) setError(`Some files didn’t work: ${r.failed.join('; ')}`);
    setWarnings(r?.warnings || []);
    if (r) await load();
    return r;
  }

  async function addAvatar(e) {
    e.preventDefault();
    const file = vrmRef.current?.files?.[0];
    if (!file) return setError('Pick a .vrm file first');
    const form = new FormData();
    form.append('name', nameRef.current.value);
    form.append('vrm', file);
    const zip = zipRef.current?.files?.[0];
    if (zip) form.append('parts', zip);
    if (await upload('/api/avatars', form)) {
      nameRef.current.value = '';
      vrmRef.current.value = '';
      if (zipRef.current) zipRef.current.value = '';
    }
  }

  async function addParts(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !partsId.current) return;
    const form = new FormData();
    form.append('parts', file);
    await upload(`/api/avatars/${partsId.current}/parts`, form);
  }

  async function removeParts(a) {
    if (!window.confirm(`Take the parts set off ${a.name}? Kids' choices for it are kept in case you add one again.`)) return;
    if (await call(() => api.del(`/api/avatars/${a.id}/parts`))) load();
  }

  async function replaceFile(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !replaceId.current) return;
    const form = new FormData();
    form.append('vrm', file);
    await upload(`/api/avatars/${replaceId.current}/file`, form);
  }

  async function addMoves(e) {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    if (!files.length) return;
    const form = new FormData();
    for (const f of files) form.append('moves', f);
    await upload('/api/avatars/moves', form);
  }

  async function copyDance(id) {
    if (!id) return;
    if (await call(() => api.post('/api/avatars/moves/from-dance', { danceId: Number(id) }))) {
      setDances(null);
      load();
    }
  }

  async function rename(e) {
    e.preventDefault();
    const path = renaming.what === 'avatar' ? `/api/avatars/${renaming.id}` : `/api/avatars/moves/${renaming.id}`;
    if (await call(() => api.put(path, { name: renaming.name }))) {
      setRenaming(null);
      load();
    }
  }

  async function remove(what, x) {
    const text = what === 'avatar'
      ? `Delete the avatar ${x.name}? Kids who had it get another one.`
      : `Delete the move ${x.name}?`;
    if (!window.confirm(text)) return;
    if (await call(() => api.del(what === 'avatar' ? `/api/avatars/${x.id}` : `/api/avatars/moves/${x.id}`))) load();
  }

  async function setKind(m, kind) {
    if (await call(() => api.put(`/api/avatars/moves/${m.id}`, { kind }))) load();
  }

  async function setKidAvatar(kid, id) {
    if (await call(() => api.put(`/api/avatars/kid/${kid.id}`, { avatarId: Number(id) }))) load();
  }

  if (!data) return <div className="stack">{error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>}</div>;

  const inViewer = data.avatars.find((a) => a.id === viewing && a.parts);
  if (inViewer) {
    return <AvatarParts avatar={inViewer} call={call} error={error} setError={setError} onData={setData}
      onClose={() => { setError(''); setViewing(null); }} />;
  }

  const preview = data.avatars.find((a) => a.id === previewId) || data.avatars[0];
  const renameForm = (what, x) => renaming?.what === what && renaming.id === x.id && (
    <form className="row wrap grow" onSubmit={rename}>
      <input autoFocus value={renaming.name} maxLength={what === 'avatar' ? 40 : 60}
        onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} />
      <button className="btn primary">Save</button>
      <button type="button" className="btn" onClick={() => setRenaming(null)}>Cancel</button>
    </form>
  );

  return (
    <div className="stack">
      {error && <p className="error">{error}</p>}
      {progress != null && (
        <div className="card">Uploading… {Math.round(progress * 100)}%
          <div className="progress"><i style={{ width: `${progress * 100}%` }} /></div>
        </div>
      )}
      <p className="muted">Each kid’s own character, standing about and doing things like in a video game, in front of their background.
        Make one in VRoid Studio (free, for Windows and Mac), then use <b>Export → Export as VRM</b> and add the .vrm file here.
        Kids get an Avatar button on their home screen once there’s at least one.
        Add the avatar’s parts set too (a zip of its parts folder, with parts.json) and kids can change its colors, hair, eyes, eyebrows, mouth and clothes with <b>Make it mine</b>.
        <b> 🧩 Parts</b> shows every choice in it: rename them, pick the starting ones, set what kids pay for them in credits, hide pieces and take their pictures.</p>
      {canMake != null && (
        <label className="card inline check">
          <input type="checkbox" checked={canMake} onChange={(e) => setMake(e.target.checked)} />
          <span><b>Kids can use Make it mine</b><br />
            <span className="muted small">{canMake
              ? 'Turn this off to hide it for now: kids still pick an avatar and see it move, in the look they have.'
              : 'Hidden from the kids: they can pick an avatar, watch it move and pick a background, but not change its look.'}</span></span>
        </label>
      )}
      {colorRows && <AvatarColors rows={colorRows} onSave={saveColorRows} finishSets={finishSetsOf(data.avatars)} onRenameFinish={renameFinish} avatars={data.avatars} onPrices={setPrices} />}

      {preview && (
        <section className="card stack">
          <div className="row wrap">
            <h3 className="grow">👀 {preview.name}</h3>
            <label className="row"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Moves by itself</label>
          </div>
          <AvatarStage avatar={preview} moves={data.moves} auto={auto} sceneRef={sceneRef} className="avatar-preview" />
          <div className="avatar-moves">
            {builtInActions().map(([key, label]) => (
              <button key={key} className="btn small" onClick={() => sceneRef.current?.play(key)}>{label}</button>
            ))}
          </div>
          <p className="muted small">Tap the avatar to make it do something; swipe to turn it around.</p>
        </section>
      )}

      <section className="card stack">
        <h3>🧍 Avatars</h3>
        {!data.avatars.length && <p className="muted">None yet.</p>}
        {data.avatars.map((a) => (
          <div key={a.id} className="row wrap avatar-row">
            {renameForm('avatar', a) || (
              <>
                <span className="grow">
                  <b>{a.name}</b>{preview?.id === a.id && <span className="muted small"> · showing</span>}
                  <br /><span className="muted small">{partsLine(a.parts)}</span>
                </span>
                {preview?.id !== a.id && <button className="btn small" onClick={() => setPreviewId(a.id)}>👀 Show</button>}
                {a.parts && <button className="btn small primary" onClick={() => { setError(''); setWarnings([]); setViewing(a.id); }}>🧩 Parts</button>}
                <button className="btn small" onClick={() => setRenaming({ what: 'avatar', id: a.id, name: a.name })}>Rename</button>
                <button className="btn small" onClick={() => { replaceId.current = a.id; replaceRef.current.click(); }}>New file</button>
                <button className="btn small" onClick={() => { partsId.current = a.id; partsRef.current.click(); }}>{a.parts ? 'New parts' : 'Add parts'}</button>
                {a.parts && <button className="btn small" onClick={() => removeParts(a)}>No parts</button>}
                <button className="btn small danger" onClick={() => remove('avatar', a)}>Delete</button>
              </>
            )}
          </div>
        ))}
        <input ref={replaceRef} type="file" accept=".vrm" hidden onChange={replaceFile} />
        <input ref={partsRef} type="file" accept=".zip" hidden onChange={addParts} />
        {warnings.map((w) => <p key={w} className="warning">⚠️ {w}</p>)}
        <form className="row wrap" onSubmit={addAvatar}>
          <input ref={nameRef} placeholder="Name (or the one in the file)" maxLength={40} />
          <label className="small">Avatar (.vrm) <input ref={vrmRef} type="file" accept=".vrm" /></label>
          <label className="small">Parts (.zip, if it has them) <input ref={zipRef} type="file" accept=".zip" /></label>
          <button className="btn primary" disabled={progress != null}>＋ Add avatar</button>
        </form>
      </section>

      {data.avatars.length > 0 && kids.length > 0 && (
        <section className="card stack">
          <h3>🧒 Who has which</h3>
          {kids.map((k) => (
            <label key={k.id} className="row wrap">
              <span className="grow">{k.emoji} {k.name}{k.isTest ? ' (test)' : ''}</span>
              <select value={k.avatar ?? ''} onChange={(e) => setKidAvatar(k, e.target.value)}>
                {data.avatars.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </label>
          ))}
          <p className="muted small">Kids can change theirs on their Avatar screen too.</p>
        </section>
      )}

      <section className="card stack">
        <h3>💃 Moves</h3>
        <p className="muted small">Extra animations every avatar can do, on top of the built-in ones (waving, jumping, spinning, …).
          Download them from Mixamo (pick any character, then <b>Download → FBX, Without Skin</b>), or add .vrma files, or copy a character’s dance.
          <b> Standing about</b> replaces how the avatars stand around; <b>Now and then</b> and <b>Dance</b> ones happen at random and when a kid taps, and get a button on the kid’s screen.</p>
        {data.moves.map((m) => (
          <div key={m.id} className="row wrap avatar-row">
            {renameForm('move', m) || (
              <>
                <span className="grow">{m.name}{m.type === 'vrma' && <span className="muted small"> · VRMA</span>}</span>
                <select value={m.kind} onChange={(e) => setKind(m, e.target.value)}>
                  {Object.entries(MOVE_KINDS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                </select>
                {m.kind !== 'idle' && preview && <button className="btn small" onClick={() => sceneRef.current?.play(m.id)}>▶ Try</button>}
                <button className="btn small" onClick={() => setRenaming({ what: 'move', id: m.id, name: m.name })}>Rename</button>
                <button className="btn small danger" onClick={() => remove('move', m)}>Delete</button>
              </>
            )}
          </div>
        ))}
        <div className="row wrap">
          <label className="btn">＋ Add move files
            <input ref={movesRef} type="file" accept=".fbx,.glb,.vrma" multiple hidden onChange={addMoves} />
          </label>
          {dances === null ? (
            <button className="btn" onClick={async () => setDances((await call(() => api.get('/api/avatars/dances')))?.dances || [])}>
              Copy a character’s dance…
            </button>
          ) : (
            <select defaultValue="" onChange={(e) => copyDance(e.target.value)}>
              <option value="" disabled>{dances.length ? 'Pick a dance' : 'No dances yet'}</option>
              {dances.map((d) => <option key={d.id} value={d.id}>{d.character}: {d.name}</option>)}
            </select>
          )}
        </div>
      </section>
    </div>
  );
}

// "Kids can change: Eyes (4), Eyebrows (3), Mouth (6), Skin, Hair, …"
// (hidden pieces not counted).
function partsLine(parts) {
  if (!parts) return 'No parts set: kids can’t change how it looks';
  const slots = parts.slots.map((s) => `${s.label} (${s.options.filter((o) => !o.hidden).length})`);
  const colors = parts.colors.map((c) => c.label);
  return `Kids can change: ${[...slots, ...colors].join(', ')}`;
}

// The finish sets (the Minecraft armor's looks) in the avatars' parts, each once.
function finishSetsOf(avatars) {
  const out = new Map();
  for (const a of avatars) for (const f of a.parts?.finishes || []) if (!out.has(f.id)) out.set(f.id, f);
  return [...out.values()];
}
