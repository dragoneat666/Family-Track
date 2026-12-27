import { registerPlugin } from '@capacitor/core';
import { api, isNative } from '../api.js';

// Plays one bedtime story (server/src/stories.js) at a time, with a sleep
// timer: it counts down only while the story plays, the last 30 seconds
// fade out, then the story stops where it is (so it can go on another
// night). Where each kid got to in each story is kept on the tablet.
//  - In the app: StoryService on the tablet (android/.../sleep), which keeps
//    playing with the screen locked and keeps the files, so it works offline.
//    It runs next to the sleep sounds, so both can play.
//  - In a browser: an <audio>, while the page stays open.

const Native = isNative ? registerPlugin('FamilyStory') : null;

export const FADE_MS = 30000;
const keyOf = (s) => `${s.id}-${s.version}`;
const fileUrl = (s) => api.url(`/api/stories/${s.id}/file?v=${encodeURIComponent(s.version)}`);
const posKey = (profile, story) => `${String(api.serverUrl || '').replace(/[^\w]+/g, '_').slice(-40)}_${profile.id}_${story.id}`;
const webPosKey = (k) => `ft.story.pos.${k}`;

// key: the story playing (or paused); position/duration in ms; stopAt: when
// the timer ends while playing (0 = no timer); timerLeft: what's left of it
// while paused; got: how much of the file is here (0-1) while it's fetched.
const IDLE = { key: null, storyId: null, profileId: null, playing: false, loading: false, got: 0, position: 0, duration: 0, stopAt: 0, timerLeft: 0, ended: false, error: null };
let state = IDLE;
const listeners = new Set();
function set(next) {
  state = { ...state, ...next };
  for (const l of listeners) l(state);
}
export const storyState = () => state;
export function onStoryState(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

if (Native) {
  Native.addListener('state', (s) => set(s));
  Native.status().then((s) => set(s)).catch(() => {});
}

// Where this kid got to in this story (ms), 0 for the start.
export async function savedPosition(profile, story) {
  const k = posKey(profile, story);
  if (Native) return (await Native.position({ posKey: k }).catch(() => ({ ms: 0 }))).ms || 0;
  return Number(localStorage.getItem(webPosKey(k))) || 0;
}

// ---------- in a browser ----------

const web = { audio: null, url: null, key: null, posKey: null, timer: null, tick: null, saved: 0, fetching: null };

function webSave(force = false) {
  const a = web.audio;
  if (!a || !web.posKey) return;
  const ms = Math.round(a.currentTime * 1000);
  if (!force && Math.abs(ms - web.saved) < 5000) return;
  web.saved = ms;
  try {
    if (a.ended || (a.duration && a.currentTime > a.duration - 5)) localStorage.removeItem(webPosKey(web.posKey));
    else localStorage.setItem(webPosKey(web.posKey), String(ms));
  } catch { /* fine */ }
}

function webReport(extra = {}) {
  const a = web.audio;
  set({
    playing: !!a && !a.paused,
    position: a ? Math.round(a.currentTime * 1000) : 0,
    duration: a && Number.isFinite(a.duration) ? Math.round(a.duration * 1000) : state.duration,
    ...extra
  });
}

// The timer's clock, every quarter second while playing: the fade, then a pause.
function webTick() {
  const a = web.audio;
  if (!a || a.paused) return;
  if (state.stopAt) {
    const left = state.stopAt - Date.now();
    if (left <= 0) {
      // Sleep time: it stops where it is (its place is kept).
      webStop();
      return;
    }
    a.volume = Math.max(0, Math.min(1, left / FADE_MS));
  } else a.volume = 1;
  webSave();
  webReport();
}

async function webFetch(story) {
  const res = await fetch(fileUrl(story), { headers: api.authHeaders() });
  if (!res.ok) throw new Error(`The server said ${res.status}`);
  const total = Number(res.headers.get('content-length')) || story.bytes || 0;
  const reader = res.body.getReader();
  const parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    if (total) set({ got: Math.min(1, got / total) });
  }
  return URL.createObjectURL(new Blob(parts, { type: 'audio/mp4' }));
}

async function webPlay(story, profile, startAt, timerMs) {
  const key = keyOf(story);
  const k = posKey(profile, story);
  if (web.key !== key) {
    webStop();
    web.key = key;
    web.posKey = k;
    set({ ...IDLE, key, storyId: story.id, profileId: profile.id, loading: true, duration: story.seconds * 1000 });
    try {
      const url = await webFetch(story);
      if (web.key !== key) { URL.revokeObjectURL(url); return; }
      web.url = url;
      const a = new Audio(url);
      web.audio = a;
      a.addEventListener('ended', () => { webSave(true); webStop(); });
      a.addEventListener('pause', () => { webSave(true); webReport(); });
      a.addEventListener('play', () => webReport({ ended: false }));
      a.addEventListener('loadedmetadata', () => webReport());
      await new Promise((resolve) => { if (a.readyState >= 1) resolve(); else a.addEventListener('loadedmetadata', resolve, { once: true }); });
    } catch (e) {
      if (web.key === key) set({ loading: false, error: e.message });
      return;
    }
    set({ loading: false });
  }
  web.posKey = k;
  const a = web.audio;
  a.currentTime = Math.max(0, (startAt || 0) / 1000);
  set({ stopAt: timerMs ? Date.now() + timerMs : 0, timerLeft: 0, ended: false, error: null, profileId: profile.id });
  clearInterval(web.tick);
  web.tick = setInterval(webTick, 250);
  await a.play().catch((e) => set({ error: e.message }));
  webReport();
}

function webStop() {
  clearInterval(web.tick);
  if (web.audio) {
    webSave(true);
    web.audio.pause();
    web.audio.src = '';
  }
  if (web.url) URL.revokeObjectURL(web.url);
  Object.assign(web, { audio: null, url: null, key: null, posKey: null, saved: 0 });
  set(IDLE);
}

// ---------- both ----------

// Plays a story from startAt (ms) with a timer of timerMs (0 = to the end).
export async function playStory(story, profile, startAt = 0, timerMs = 0) {
  if (Native) {
    await Native.play({
      key: keyOf(story),
      storyId: story.id,
      profileId: profile.id,
      url: fileUrl(story),
      bytes: story.bytes,
      label: story.name,
      sub: [story.author && `by ${story.author}`, story.narrator && `read by ${story.narrator}`].filter(Boolean).join(' · '),
      headers: api.authHeaders(),
      posKey: posKey(profile, story),
      startAt: Math.round(startAt || 0),
      timerMs: Math.round(timerMs || 0)
    });
    return;
  }
  await webPlay(story, profile, startAt, timerMs);
}

// Pause and go on: the timer waits while paused.
export async function pauseStory() {
  if (Native) return Native.pause().catch(() => {});
  const a = web.audio;
  if (!a || a.paused) return undefined;
  const left = state.stopAt ? Math.max(0, state.stopAt - Date.now()) : 0;
  a.pause();
  a.volume = 1;
  set({ stopAt: 0, timerLeft: left });
  return undefined;
}

export async function resumeStory() {
  if (Native) return Native.resume().catch(() => {});
  const a = web.audio;
  if (!a) return undefined;
  if (a.ended) a.currentTime = 0;
  set({ stopAt: state.timerLeft ? Date.now() + state.timerLeft : 0, timerLeft: 0, ended: false });
  await a.play().catch(() => {});
  return undefined;
}

export async function seekStory(ms) {
  if (Native) return Native.seek({ ms: Math.round(ms) }).catch(() => {});
  if (web.audio) {
    web.audio.currentTime = Math.max(0, ms / 1000);
    webSave(true);
    webReport();
  }
  return undefined;
}

// A new timer (ms, 0 = no timer), from now.
export async function setStoryTimer(ms) {
  if (Native) return Native.setTimer({ ms: Math.round(ms) }).catch(() => {});
  if (state.playing) set({ stopAt: ms ? Date.now() + ms : 0, timerLeft: 0 });
  else set({ stopAt: 0, timerLeft: ms });
  if (web.audio && !ms) web.audio.volume = 1;
  return undefined;
}

export async function stopStory() {
  if (Native) {
    await Native.stop().catch(() => {});
    set(IDLE);
    return;
  }
  webStop();
}

export const storyKey = keyOf;
