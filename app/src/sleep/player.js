import { registerPlugin } from '@capacitor/core';
import { api, isNative } from '../api.js';

// Plays sleep sounds (server/src/sleep.js): several at once, each looping,
// each at its own volume, until the timer ends (with a slow fade over the
// last minute) or all night.
//  - In the app: SleepService on the tablet (android/.../sleep), which keeps
//    playing with the screen locked and keeps the files, so it works offline.
//  - In a browser: Web Audio, while the page stays open.
// play() takes the whole mix each time; sounds already playing carry on.

const Native = isNative ? registerPlugin('FamilySleep') : null;

const keyOf = (s) => `${s.id}-${s.version}`;
const fileUrl = (s) => api.url(`/api/sleep-sounds/${s.id}/file?v=${encodeURIComponent(s.version)}`);
// A slider (0-1) as loudness: our ears hear volume about as its square.
export const loudness = (v) => Math.max(0, Math.min(1, v)) ** 2;

// ---------- what's playing (shared by every screen) ----------

let state = { playing: false, keys: [], loading: [], errors: {}, stopAt: 0 };
const listeners = new Set();
function set(next) {
  state = { ...state, ...next };
  for (const l of listeners) l(state);
}
export const playerState = () => state;
export function onPlayerState(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

if (Native) {
  Native.addListener('state', (s) => set({ ...s, stopAt: s.stopAt || 0 }));
  Native.status().then((s) => set({ ...s, stopAt: s.stopAt || 0 })).catch(() => {});
}

// ---------- in a browser ----------

const web = {
  ctx: null,
  master: null,
  buffers: new Map(), // key -> Promise<AudioBuffer>
  voices: new Map(), // key -> { src, gain }
  timer: null,
  start: 0
};

function webBuffer(s) {
  const key = keyOf(s);
  if (!web.buffers.has(key)) {
    const p = fetch(fileUrl(s), { headers: api.authHeaders() })
      .then((r) => { if (!r.ok) throw new Error(`The server said ${r.status}`); return r.arrayBuffer(); })
      .then((b) => web.ctx.decodeAudioData(b));
    p.catch(() => web.buffers.delete(key));
    web.buffers.set(key, p);
  }
  return web.buffers.get(key);
}

async function webPlay(mix, stopAt) {
  if (!web.ctx) {
    web.ctx = new (window.AudioContext || window.webkitAudioContext)();
    web.master = web.ctx.createGain();
    web.master.connect(web.ctx.destination);
  }
  const { ctx } = web;
  await ctx.resume().catch(() => {});
  // A soft start (or back to full, if a timer's fade had begun), then the
  // timer's fade over the last minute.
  const fresh = !state.playing;
  const now = ctx.currentTime;
  const g = web.master.gain;
  g.cancelScheduledValues(now);
  g.setValueAtTime(fresh ? 0 : g.value, now);
  g.linearRampToValueAtTime(1, now + (fresh ? 3 : 0.5));
  clearTimeout(web.timer);
  if (stopAt) {
    const left = Math.max(0.1, (stopAt - Date.now()) / 1000);
    const fadeFrom = Math.max(fresh ? 3 : 0.5, left - 60);
    g.setValueAtTime(1, now + fadeFrom);
    g.linearRampToValueAtTime(0, now + Math.max(fadeFrom + 0.1, left));
    web.timer = setTimeout(() => stop(), left * 1000);
  }
  const keys = mix.map((m) => keyOf(m.sound));
  // Dropped ones fade out.
  for (const [key, v] of web.voices) {
    if (keys.includes(key)) continue;
    v.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.3);
    setTimeout(() => { try { v.src.stop(); } catch { /* gone */ } }, 2000);
    web.voices.delete(key);
  }
  set({ playing: true, keys, stopAt: stopAt || 0, loading: keys.filter((k) => !web.voices.has(k)), errors: {} });
  const errors = {};
  await Promise.all(mix.map(async ({ sound, volume }) => {
    const key = keyOf(sound);
    const have = web.voices.get(key);
    if (have) {
      have.gain.gain.setTargetAtTime(loudness(volume), ctx.currentTime, 0.2);
      return;
    }
    try {
      const buf = await webBuffer(sound);
      if (!state.keys.includes(key) || web.voices.has(key)) return;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0, ctx.currentTime);
      gain.gain.setTargetAtTime(loudness(volume), ctx.currentTime, 0.3);
      src.connect(gain).connect(web.master);
      src.start();
      web.voices.set(key, { src, gain });
    } catch (e) {
      errors[key] = e.message;
    }
  }));
  set({ loading: [], errors });
}

function webStop() {
  clearTimeout(web.timer);
  if (web.ctx) {
    web.master.gain.setTargetAtTime(0, web.ctx.currentTime, 0.4);
    const voices = [...web.voices.values()];
    setTimeout(() => voices.forEach((v) => { try { v.src.stop(); } catch { /* gone */ } }), 1500);
  }
  web.voices.clear();
  set({ playing: false, keys: [], loading: [], stopAt: 0 });
}

// ---------- both ----------

// mix: [{ sound, volume (0-1) }]; stopAt: when to stop (ms), 0 = all night.
export async function play(mix, stopAt = 0) {
  if (!mix.length) return stop();
  if (Native) {
    await Native.play({
      sounds: mix.map(({ sound, volume }) => ({ key: keyOf(sound), url: fileUrl(sound), label: sound.name, bytes: sound.bytes, volume: loudness(volume) })),
      headers: api.authHeaders(),
      stopAt: stopAt || 0
    });
    return undefined;
  }
  return webPlay(mix, stopAt);
}

export async function stop() {
  if (Native) {
    await Native.stop().catch(() => {});
    set({ playing: false, keys: [], loading: [], stopAt: 0 });
    return;
  }
  webStop();
}

export const soundKey = keyOf;

// Android can put apps to sleep to save battery; this asks it not to (its
// own one-tap question). { unrestricted } — always true off a tablet.
export const battery = {
  status: () => (Native ? Native.batteryStatus().catch(() => ({ unrestricted: true })) : Promise.resolve({ unrestricted: true })),
  ask: () => Native?.askBattery().catch(() => {})
};
