import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { AvatarScene } from './avatarScene.js';
import { ACTIONS } from './poses.js';

export const avatarUrl = (a) => api.url(`/api/avatars/${a.id}/file.vrm?v=${a.version}`);
export const moveUrl = (m) => api.url(`/api/avatars/moves/${m.id}/file?v=${m.version}`);
export const MOVE_KINDS = { idle: '🧍 Standing about', action: '👋 Now and then', dance: '💃 Dance' };

// The built-in actions, as buttons: [key, label].
export const builtInActions = () => Object.entries(ACTIONS).map(([key, a]) => [key, a.label]);

// An avatar standing about in front of a backdrop picture (or the plain
// stage). sceneRef gets the AvatarScene, to make it do things.
export default function AvatarStage({ avatar, moves, backdrop, auto = true, sceneRef, className = '' }) {
  const holderRef = useRef(null);
  const ownRef = useRef(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!avatar) return undefined;
    const scene = new AvatarScene(holderRef.current, { auto });
    ownRef.current = scene;
    if (sceneRef) sceneRef.current = scene;
    setLoading(true);
    setError('');
    scene.load(avatarUrl(avatar), api.authHeaders())
      .then(() => {
        scene.setMoves((moves || []).map((m) => ({ ...m, url: moveUrl(m) })), api.authHeaders());
        setLoading(false);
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
  }, [avatar?.id, avatar?.version]);

  // Moves added or changed while it's showing.
  const movesKey = (moves || []).map((m) => `${m.id}:${m.kind}`).join(',');
  useEffect(() => {
    const scene = ownRef.current;
    if (scene?.vrm) scene.setMoves((moves || []).map((m) => ({ ...m, url: moveUrl(m) })), api.authHeaders());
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
