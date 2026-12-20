import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { AvatarScene } from './avatarScene.js';
import { ACTIONS } from './poses.js';

export const avatarUrl = (a) => api.url(`/api/avatars/${a.id}/file.vrm?v=${a.version}`);
export const moveUrl = (m) => api.url(`/api/avatars/moves/${m.id}/file?v=${m.version}`);
// A picture in an avatar's parts set (a thumb or texture path from parts.json).
export const partUrl = (a, p) => api.url(`/api/avatars/${a.id}/parts/${p.split('/').map(encodeURIComponent).join('/')}?v=${a.partsVersion}`);
export const MOVE_KINDS = { idle: '🧍 Standing about', action: '👋 Now and then', dance: '💃 Dance' };

// The built-in actions, as buttons: [key, label].
export const builtInActions = () => Object.entries(ACTIONS).map(([key, a]) => [key, a.label]);

// An avatar standing about in front of a backdrop picture (or the plain
// stage), in a kid's look (from its parts set). sceneRef gets the
// AvatarScene, to make it do things. focus: 'face' to look closely at its face.
// allowHidden: the look can have pieces a grown-up hid (the parts viewer).
// onLook(scene): a look is on (after loading, and after each change).
// options: more AvatarScene options (actionGap, fitWidth, maxFps, …), read once.
export default function AvatarStage({ avatar, moves, look, backdrop, auto = true, focus = 'body', allowHidden = false, sceneRef, onLook, options, className = '' }) {
  const holderRef = useRef(null);
  const ownRef = useRef(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!avatar) return undefined;
    const scene = new AvatarScene(holderRef.current, { ...options, auto });
    ownRef.current = scene;
    if (sceneRef) sceneRef.current = scene;
    setLoading(true);
    setError('');
    scene.load(avatarUrl(avatar), api.authHeaders())
      .then(async () => {
        scene.setMoves((moves || []).map((m) => ({ ...m, url: moveUrl(m) })), api.authHeaders());
        scene.setFocus(focusRef.current);
        if (avatar.parts) await scene.setLook(avatar.parts, lookRef.current, (p) => partUrl(avatar, p), api.authHeaders(), { hidden: allowHidden }).catch(() => {});
        setLoading(false);
        if (!scene.destroyed) onLookRef.current?.(scene);
      })
      .catch((e) => {
        setError(e.message === 'Failed to fetch' ? "Can't reach the server" : `Couldn’t load the avatar: ${e.message}`);
        setLoading(false);
      });
    return () => {
      scene.destroy();
      if (sceneRef?.current === scene) sceneRef.current = null;
      ownRef.current = null;
    };
  }, [avatar?.id, avatar?.version, avatar?.partsVersion]);

  // A look changed (the kid trying things on): put it on straight away.
  const lookRef = useRef(look);
  lookRef.current = look;
  const lookKey = JSON.stringify(look || {});
  const onLookRef = useRef(onLook);
  onLookRef.current = onLook;
  useEffect(() => {
    const scene = ownRef.current;
    if (scene?.vrm && avatar?.parts) {
      scene.setLook(avatar.parts, look, (p) => partUrl(avatar, p), api.authHeaders(), { hidden: allowHidden })
        .then(() => { if (!scene.destroyed) onLookRef.current?.(scene); }).catch(() => {});
    }
  }, [lookKey]);

  const focusRef = useRef(focus);
  focusRef.current = focus;
  useEffect(() => { ownRef.current?.setFocus(focus); }, [focus]);

  // Moves added or changed while it's showing.
  const movesKey = (moves || []).map((m) => `${m.id}:${m.kind}`).join(',');
  useEffect(() => {
    const scene = ownRef.current;
    if (scene?.vrm) {
      scene.setMoves((moves || []).map((m) => ({ ...m, url: moveUrl(m) })), api.authHeaders());
      onLookRef.current?.(scene);
    }
  }, [movesKey]);

  useEffect(() => {
    if (ownRef.current) ownRef.current.auto = auto;
  }, [auto]);

  return (
    <div className={`avatar-stage${backdrop ? ' with-backdrop' : ''} ${className}`} ref={holderRef}
      style={backdrop ? { backgroundImage: `url(${backdrop})` } : undefined}>
      {loading && <div className="stage-msg"><div className="spinner" />Loading…</div>}
      {error && <div className="stage-msg error">{error}</div>}
    </div>
  );
}
