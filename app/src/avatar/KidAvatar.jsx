import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { Sheet } from '../lists/ui.jsx';
import BackgroundPicker from '../scenes/BackgroundPicker.jsx';
import { scenePicture } from '../scenes/picture.js';
import AvatarStage from './AvatarStage.jsx';
import AvatarCreator from './AvatarCreator.jsx';
import Presets, { presetPicture } from './Presets.jsx';
import { NewMark, useNews, useSeen } from '../news.jsx';

// A kid's avatar: standing about in front of their background, doing
// things now and then. Tap it (or a button) and it does something; swipe
// to turn it. They can pick another avatar, and their background (the same
// one their characters stand in front of). Moves what they wear rules out
// (the diamond chest's shoulder boxes) have no button, and the pieces they
// wear can leave actions out, change them or add their own (the flame
// sword's Ward off). Presets keep the avatar as it's dressed now, to put on
// again later.
export default function KidAvatar({ profile, onExit }) {
  const [data, setData] = useState(null); // { avatars, moves, chosen }
  const [background, setBackground] = useState(undefined);
  const [backdrop, setBackdrop] = useState(null);
  const [picking, setPicking] = useState(null); // 'avatar' | 'background' | 'presets' | 'newpreset'
  const news = useNews(profile);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  // Move keys and ids what it wears rules out; null until the look is on
  // (no buttons till then, so none disappear in front of them).
  const [ruledOut, setRuledOut] = useState(null);
  // The actions it has with what it wears ([key, label]), once the look is on.
  const [actions, setActions] = useState([]);
  const sceneRef = useRef(null);
  const lookCheck = useRef(0);
  const lookIsOn = useRef(false); // for a preset's picture

  // A look is on: which moves it rules out (the newest look's answer wins).
  function lookOn(scene) {
    const n = ++lookCheck.current;
    lookIsOn.current = true;
    const now = scene.actions();
    scene.ruledOut().catch(() => []).then((list) => { if (n === lookCheck.current) { setActions(now); setRuledOut(list); } });
  }
  // Another avatar, or back from Make it mine: the stage loads again.
  useEffect(() => { lookCheck.current++; setRuledOut(null); }, [data?.chosen, creating]);

  useEffect(() => {
    api.get(`/api/avatars?kid=${profile.id}`).then(setData).catch((e) => setError(e.message));
    api.get(`/api/kids/${profile.id}/state`).then((s) => setBackground(s.background || null)).catch(() => setBackground(null));
  }, [profile.id]);

  useEffect(() => {
    let live = true;
    setBackdrop(null);
    if (background) scenePicture(background).then((p) => live && setBackdrop(p.url)).catch(() => {});
    return () => { live = false; };
  }, [background?.id, background?.version]);

  async function choose(id) {
    try {
      setData(await api.put(`/api/avatars/kid/${profile.id}`, { avatarId: id }));
      setPicking(null);
    } catch (e) {
      setError(e.message);
    }
  }

  const avatar = data?.avatars.find((a) => a.id === data.chosen);
  const extra = (data?.moves || []).filter((m) => m.kind !== 'idle');
  const look = avatar ? data.looks?.[avatar.id] : null;

  const lookKey = JSON.stringify([avatar?.id, look, creating]);
  useEffect(() => { lookIsOn.current = false; }, [lookKey]);

  // New moves are the buttons here; new avatars are in the Change list (with
  // one avatar there's no list: it's the one they see).
  useSeen(news, 'move', data && !creating ? extra.map((m) => m.id) : null);
  useSeen(news, 'avatar', data && (picking === 'avatar' || data.avatars.length < 2) ? data.avatars.map((a) => a.id) : null);
  const newPieces = !!avatar?.parts?.slots.some((s) => s.options.some((o) => news.isNew('piece', `${avatar.id}/${s.id}/${o.id}`)));
  const newAvatars = !!data?.avatars.some((a) => news.isNew('avatar', a.id));

  // Buying a piece keeps the creator open (they still Save to wear it).
  async function buy(slot, option) {
    setData(await api.post(`/api/avatars/kid/${profile.id}/buy`, { avatarId: avatar.id, slot, option }));
  }

  // asPreset: then ask what to call it.
  async function saveLook(next, asPreset) {
    setData(await api.put(`/api/avatars/kid/${profile.id}/look`, { avatarId: avatar.id, look: next }));
    doneCreating();
    if (asPreset) setPicking('newpreset');
  }
  function doneCreating() {
    setCreating(false);
    news.reload(); // the pieces they've seen in there
  }

  // A grown-up can turn Make it mine off for a while.
  const canMake = avatar?.parts && data?.makeItMine !== false;

  if (creating && canMake) {
    return <AvatarCreator avatar={avatar} look={look} backdrop={backdrop} owned={data.owned?.[avatar.id] || {}} credits={data.credits ?? 0}
      news={news} onBuy={buy} onSave={saveLook} onClose={doneCreating} />;
  }

  return (
    <div className="build-screen avatar-screen" style={{ '--c': profile.color }}>
      <header className="build-header">
        <button data-back className="btn" onClick={onExit}>← Back</button>
        <div className="build-title grow">{avatar ? avatar.name : 'My avatar'}</div>
        {canMake && (
          <button className="btn primary" title="Make it mine" onClick={() => setCreating(true)}>✏️<span className="btn-words"> Make it mine</span>{newPieces && <NewMark />}</button>
        )}
        {canMake && (
          <button className="btn" title="My presets" onClick={() => setPicking('presets')}>⭐<span className="btn-words"> Presets</span></button>
        )}
        {data?.avatars.length > 1 && (
          <button className="btn" title="Change avatar" onClick={() => setPicking('avatar')}>🔁<span className="btn-words"> Change</span>{newAvatars && <NewMark />}</button>
        )}
        <button className="btn" title="Background" onClick={() => setPicking('background')}>🖼️<span className="btn-words"> Background</span></button>
      </header>
      {error && <p className="error">{error}</p>}
      {!data && !error && <div className="stage-msg"><div className="spinner" />Loading…</div>}
      {data && !avatar && <div className="stage-msg">No avatars yet. Ask a grown-up to add one!</div>}
      {avatar && background !== undefined && (
        <AvatarStage avatar={avatar} moves={data.moves} look={look} backdrop={backdrop} sceneRef={sceneRef} onLook={lookOn} />
      )}
      {avatar && (
        <footer className="avatar-moves">
          {actions.filter(([key]) => ruledOut && !ruledOut.includes(key)).map(([key, label]) => (
            <button key={key} className="btn" onClick={() => sceneRef.current?.play(key)}>{label}</button>
          ))}
          {extra.filter((m) => ruledOut && !ruledOut.includes(m.id)).map((m) => (
            <button key={m.id} className="btn" onClick={() => sceneRef.current?.play(m.id)}>
              {m.kind === 'dance' ? '💃' : '⭐'} {m.name}{news.isNew('move', m.id) && <NewMark />}
            </button>
          ))}
        </footer>
      )}
      {picking === 'avatar' && (
        <Sheet title="🔁 Pick your avatar" onClose={() => setPicking(null)} closeLabel="Close">
          <div className="avatar-pick">
            {data.avatars.map((a) => (
              <button key={a.id} className={`btn big${a.id === data.chosen ? ' primary' : ''}`} onClick={() => choose(a.id)}>
                {a.id === data.chosen ? '✓ ' : ''}{a.name}{news.isNew('avatar', a.id) && <NewMark />}
              </button>
            ))}
          </div>
        </Sheet>
      )}
      {(picking === 'presets' || picking === 'newpreset') && canMake && (
        <Presets profile={profile} data={data} onData={setData} naming={picking === 'newpreset'}
          takePicture={() => presetPicture(sceneRef, () => lookIsOn.current)} onClose={() => setPicking(null)} />
      )}
      {picking === 'background' && (
        <BackgroundPicker profile={profile} current={background} onClose={() => setPicking(null)}
          onPicked={(b) => { setBackground(b); setPicking(null); }} />
      )}
    </div>
  );
}
