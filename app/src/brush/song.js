import { api } from '../api.js';
import { photoUrl } from '../recipes/data.js';

export const songPath = (song) => `/api/songs/${song.id}/file?v=${song.version}`;

// The song for one brush (pick: the one from the screen before; none: the
// next one in turn), loaded and ready: { name, play(), pause(), stop() }, or
// null when there's none (or it won't load: brushing goes on without it).
// Asking for it also tells the server the brush is starting with it. The file
// is kept on the tablet after the first time.
export async function brushSong(profile, pick) {
  if (!profile?.id) return null;
  try {
    const { song } = await api.get(`/api/kids/${profile.id}/brush-song${pick ? `?song=${pick.id}` : ''}`);
    if (!song) return null;
    const url = await photoUrl(songPath(song));
    const audio = new Audio(url);
    audio.loop = true; // shorter than the brush: it starts over
    audio.preload = 'auto';
    let stopped = false;
    return {
      name: song.name,
      play() {
        if (!stopped && audio.paused) audio.play().catch(() => {});
      },
      pause() {
        if (!audio.paused) audio.pause();
      },
      stop() {
        stopped = true;
        audio.pause();
      }
    };
  } catch {
    return null;
  }
}
