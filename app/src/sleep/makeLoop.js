import { decodeFile } from '../exercises/audioTools.js';

// A grown-up's sound file (mp3, m4a, wav, a video…) made into a sleep-sound
// loop on this device, like the built-in ones (server/src/sleepSynth.js):
// mono, RATE, quiet bits at the ends cut off, at most MAX_SECONDS, the end
// faded into the start so it loops with no seam, and as loud as the others,
// as a 16-bit WAV.

export const RATE = 32000;
export const MAX_SECONDS = 6 * 60;
const FADE_SECONDS = 3;
const TARGET_RMS = 0.14;

async function resample(samples, rate) {
  if (rate === RATE) return samples;
  const length = Math.max(1, Math.round((samples.length * RATE) / rate));
  const off = new OfflineAudioContext(1, length, RATE);
  const buf = off.createBuffer(1, samples.length, rate);
  buf.copyToChannel(samples, 0);
  const src = off.createBufferSource();
  src.buffer = buf;
  src.connect(off.destination);
  src.start();
  return (await off.startRendering()).getChannelData(0);
}

// Where the sound really starts and ends (past near-silence).
function trimmed(s) {
  let peak = 0;
  for (let i = 0; i < s.length; i++) peak = Math.max(peak, Math.abs(s[i]));
  const quiet = peak * 0.02;
  const win = Math.round(RATE * 0.05);
  const loud = (at) => {
    for (let i = at; i < Math.min(s.length, at + win); i++) if (Math.abs(s[i]) > quiet) return true;
    return false;
  };
  let a = 0;
  while (a < s.length && !loud(a)) a += win;
  let b = s.length;
  while (b > a && !loud(b - win)) b -= win;
  return s.subarray(a, b);
}

// { wav (Blob), seconds } — or throws with a message for the grown-up.
export async function makeLoop(file) {
  const { samples, rate } = await decodeFile(file);
  let s = trimmed(await resample(samples, rate));
  const fade = FADE_SECONDS * RATE;
  if (s.length < fade * 2 + RATE * 4) throw new Error('That sound is too short to loop: use one at least 10 seconds long.');
  if (s.length > (MAX_SECONDS * RATE) + fade) s = s.subarray(0, MAX_SECONDS * RATE + fade);
  // The last FADE_SECONDS fade into the start: playing on from the end runs
  // straight into the beginning.
  const n = s.length - fade;
  const out = new Float32Array(n);
  out.set(s.subarray(0, n));
  for (let i = 0; i < fade; i++) {
    const t = i / fade;
    out[i] = s[i] * Math.sin((t * Math.PI) / 2) + s[n + i] * Math.cos((t * Math.PI) / 2);
  }
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    sum += out[i] * out[i];
    peak = Math.max(peak, Math.abs(out[i]));
  }
  const gain = Math.min(TARGET_RMS / Math.sqrt(sum / n || 1), 0.97 / (peak || 1));
  const view = new DataView(new ArrayBuffer(44 + n * 2));
  const text = (at, str) => [...str].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + n * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, out[i] * gain)) * 0x7fff), true);
  return { wav: new Blob([view.buffer], { type: 'audio/wav' }), seconds: Math.round(n / RATE) };
}
