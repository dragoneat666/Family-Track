import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { characterPicture } from '../three/thumbnail.js';
import SceneThumb from '../scenes/SceneThumb.jsx';
import { groupScenes } from '../scenes/BackgroundPicker.jsx';
import { wallpaper } from '../scenes/wallpaper.js';
import { Sheet } from '../lists/ui.jsx';
import { creditWord } from '../brush/credits.js';
import { NewMark, useNews, useSeen } from '../news.jsx';

// The kids' Characters screen: every character, how far along they are on
// each, and spending credits on pieces of any of them.

const KIND = {
  build: { emoji: '🤖', verb: 'Build', doing: 'Building now' },
  dress: { emoji: '👗', verb: 'Dress up', doing: 'Dressing up now' },
  scene: { emoji: '🖼️', verb: 'Put together' }
};
const kindOf = (c) => KIND[c.kind] ?? KIND.build;
const counts = (c) => ({
  placed: c.pieces.filter((p) => p.placed).length,
  waiting: c.pieces.filter((p) => p.unlocked && !p.placed).length,
  total: c.pieces.length
});

function Picture({ character, big }) {
  if (character.kind === 'scene') {
    return <div className={`char-picture scene${big ? ' big' : ''}`}><SceneThumb character={character} /></div>;
  }
  return <ModelPicture character={character} big={big} />;
}

function ModelPicture({ character, big }) {
  const [src, setSrc] = useState(null);
  useEffect(() => {
    let live = true;
    characterPicture(character, api.url(`/api/characters/${character.id}/build.glb?v=${character.version}`), api.authHeaders())
      .then((s) => live && setSrc(s))
      .catch(() => live && setSrc(''));
    return () => { live = false; };
  }, [character.id, character.version, character.pieces.map((p) => +p.placed).join('')]);
  return (
    <div className={`char-picture${big ? ' big' : ''}`}>
      {src ? <img src={src} alt="" /> : src === '' ? <span className="char-emoji">{kindOf(character).emoji}</span> : <div className="spinner" />}
    </div>
  );
}

function Badge({ c }) {
  const { placed, waiting, total } = counts(c);
  if (c.complete) return <span className="char-badge done">{c.kind === 'scene' ? '⭐ Finished!' : '⭐ Unlocked!'}</span>;
  if (waiting) return <span className="char-badge new">{waiting === 1 ? 'New piece!' : `${waiting} new pieces!`}</span>;
  if (c.active && c.kind !== 'scene') return <span className="char-badge active">{kindOf(c).doing}</span>;
  return <span className="char-badge locked">🔒 {placed ? `${placed} of ${total}` : 'Locked'}</span>;
}

export function Characters({ profile, onExit, onOpen }) {
  const [list, setList] = useState(null);
  const [credits, setCredits] = useState(null);
  const [price, setPrice] = useState(200);
  const [error, setError] = useState('');
  const [puzzlesOnly, setPuzzlesOnly] = useState(false); // 3D characters turned off
  useEffect(() => {
    api.get(`/api/kids/${profile.id}/characters`).then((r) => {
      setList(r.characters);
      setCredits(r.credits ?? 0);
      setPrice(r.piecePrice ?? 1);
      setPuzzlesOnly(r.buildCharacters === false);
    }).catch((e) => setError(e.message));
  }, [profile.id]);
  const news = useNews(profile);
  useSeen(news, 'character', list?.map((c) => c.id));
  const thing = puzzlesOnly ? 'background' : 'character or background';

  return (
    <div className="kid-page" style={{ '--c': profile.color }}>
      <header className="kid-page-header">
        <button data-back className="btn" onClick={onExit}>← Back</button>
        <h1>{puzzlesOnly ? '🖼️ Backgrounds' : 'Characters'}</h1>
      </header>
      {error && <p className="error">{error}</p>}
      {!list && !error && <div className="spinner" />}
      {credits >= price && <p className="credits-line">🪙 You have {creditWord(credits)}! Tap a {thing} to unlock a piece ({creditWord(price)} each).</p>}
      {credits != null && credits < price && <p className="muted">🪙 You have {creditWord(credits)}. A piece is {creditWord(price)}: brush your teeth and do your daily list to earn more.</p>}
      {list?.length === 0 && <p className="muted">No {puzzlesOnly ? 'backgrounds' : 'characters'} yet. Ask a grown-up to add some!</p>}
      <div className="char-grid">
        {list?.filter((c) => c.kind !== 'scene').map((c) => <Tile key={c.id} c={c} fresh={news.isNew('character', c.id)} onOpen={onOpen} />)}
      </div>
      {groupScenes(list?.filter((c) => c.kind === 'scene') || []).map(([name, scenes], i) => (
        <section key={name} className="char-section">
          <h2>{i === 0 && !puzzlesOnly ? '🖼️ Backgrounds: ' : ''}{name}</h2>
          <div className="char-grid">
            {scenes.map((c) => <Tile key={c.id} c={c} fresh={news.isNew('character', c.id)} onOpen={onOpen} />)}
          </div>
        </section>
      ))}
    </div>
  );
}

function Tile({ c, fresh, onOpen }) {
  const { placed, total } = counts(c);
  return (
    <button className={`char-tile${c.active && c.kind !== 'scene' ? ' active' : ''}${c.complete ? ' done' : ''}${c.kind === 'scene' ? ' scene' : ''}`} onClick={() => onOpen(c.id)}>
      {fresh && <NewMark corner />}
      <Picture character={c} />
      <span className="char-name">{kindOf(c).emoji} {c.name}</span>
      {!c.complete && placed > 0 && <span className="progress"><i style={{ width: `${(placed / Math.max(1, total)) * 100}%` }} /></span>}
      <Badge c={c} />
    </button>
  );
}

export function CharacterDetail({ profile, characterId, onExit, onBuild }) {
  const [c, setC] = useState(null);
  const [credits, setCredits] = useState(0);
  const [price, setPrice] = useState(200);
  const [background, setBackground] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [wallpaperOpen, setWallpaperOpen] = useState(false);
  const [avatarOnly, setAvatarOnly] = useState(false); // 3D characters turned off

  async function load() {
    try {
      const r = await api.get(`/api/kids/${profile.id}/characters/${characterId}`);
      setC(r.character);
      setCredits(r.credits ?? 0);
      setPrice(r.piecePrice ?? 1);
      setBackground(r.background || null);
      setAvatarOnly(r.buildCharacters === false);
    } catch (e) {
      setError(e.message);
    }
  }

  async function useBackground(on) {
    setSaving(true);
    try {
      setBackground((await api.put(`/api/kids/${profile.id}/background`, { characterId: on ? characterId : null })).background);
    } catch (e) {
      setError(e.message);
    }
    setSaving(false);
  }
  useEffect(() => { load(); }, [characterId]);

  // Spend credits on the next piece, then go build it.
  async function unlock() {
    setSaving(true);
    setError('');
    try {
      await api.post(`/api/kids/${profile.id}/unlock`, { characterId });
      onBuild();
    } catch (e) {
      setError(e.message);
      setSaving(false);
    }
  }

  async function makeActive() {
    setSaving(true);
    try {
      await api.put(`/api/kids/${profile.id}/character`, { characterId });
      await load();
    } catch (e) {
      setError(e.message);
    }
    setSaving(false);
  }

  const k = c && kindOf(c);
  const n = c && counts(c);
  const canDance = c?.hasRigged && c.dances?.length > 0;
  const scene = c?.kind === 'scene';

  return (
    <div className="kid-page" style={{ '--c': profile.color }}>
      <header className="kid-page-header">
        <button data-back className="btn" onClick={onExit}>← {avatarOnly ? 'Backgrounds' : 'Characters'}</button>
        {c && <h1>{c.name}</h1>}
      </header>
      {error && <p className="error">{error}</p>}
      {!c && !error && <div className="spinner" />}
      {c && (
        <div className="char-detail">
          <Picture character={c} big />
          <div className="char-detail-side">
            {c.complete && scene ? (
              <>
                <p className="char-status">⭐ You finished {c.name}!</p>
                {background?.id === c.id
                  ? <>
                    <p className="char-active">✓ {avatarOnly ? 'Your avatar stands' : 'Your characters stand'} in front of it</p>
                    <button className="btn big" onClick={() => useBackground(false)} disabled={saving}>No background</button>
                  </>
                  : <button className="btn primary big" onClick={() => useBackground(true)} disabled={saving}>🖼️ Put it behind my {avatarOnly ? 'avatar' : 'characters'}</button>}
                {wallpaper.available && <button className="btn big" onClick={() => setWallpaperOpen(true)}>📱 Make it my background</button>}
                <button className="btn big" onClick={onBuild}>👀 Look at it</button>
              </>
            ) : c.complete ? (
              <>
                <p className="char-status">⭐ You finished {c.name}!</p>
                <button className="btn primary big" onClick={onBuild}>{canDance ? `💃 Watch ${c.name} dance` : `👀 Look at ${c.name}`}</button>
              </>
            ) : (
              <>
                <p className="char-status">
                  {n.placed ? `${n.placed} of ${n.total} pieces done` : `${n.total} pieces to unlock`}
                  {n.waiting > 0 && <><br /><b>{n.waiting === 1 ? '1 new piece is waiting!' : `${n.waiting} new pieces are waiting!`}</b></>}
                </p>
                <p className="credits-line">🪙 You have {creditWord(credits)}</p>
                {c.nextPiece && (
                  <button className="btn primary big" onClick={unlock} disabled={saving || credits < price}>🔓 Unlock {scene ? 'a piece' : `the ${c.nextPiece}`} ({price} 🪙)</button>
                )}
                <button className={`btn big${n.waiting ? ' primary' : ''}`} onClick={onBuild} disabled={!n.waiting}>
                  {k.emoji} {k.verb} {c.name}
                </button>
                {credits < price && c.nextPiece && <p className="muted small">{price - credits} more credits to unlock the next piece: brush your teeth and do your daily list!</p>}
                {!scene && (c.active
                  ? <p className="char-active">✓ Your character now</p>
                  : <button className="btn" onClick={makeActive} disabled={saving}>⭐ Set as my character</button>)}
              </>
            )}
          </div>
        </div>
      )}
      {wallpaperOpen && <WallpaperSheet scene={c} onClose={() => setWallpaperOpen(false)} />}
    </div>
  );
}

// "Make it my background": the home screen, the lock screen, or both, on
// this phone or tablet.
function WallpaperSheet({ scene, onClose }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  const [error, setError] = useState('');

  async function set(where, words) {
    setBusy(true);
    setError('');
    try {
      if (!(await wallpaper.allowed())) throw new Error("This tablet doesn't let apps change its background.");
      await wallpaper.set(scene, where);
      setDone(words);
    } catch (e) {
      setError(e.message || 'That didn’t work. Try again?');
    }
    setBusy(false);
  }

  return (
    <Sheet title={`📱 ${scene.name} as my background`} onClose={onClose} closeLabel={done ? 'Done' : 'Cancel'}>
      {done ? (
        <p className="char-status">✓ {scene.name} is on your {done} now!</p>
      ) : (
        <>
          <p>Where should it go?</p>
          <div className="stack">
            <button className="btn primary big" disabled={busy} onClick={() => set('home', 'home screen')}>🏠 Home screen</button>
            <button className="btn primary big" disabled={busy} onClick={() => set('lock', 'lock screen')}>🔒 Lock screen</button>
            <button className="btn primary big" disabled={busy} onClick={() => set('both', 'home screen and lock screen')}>✨ Both</button>
          </div>
          {busy && <div className="spinner" />}
        </>
      )}
      {error && <p className="error">{error}</p>}
    </Sheet>
  );
}
