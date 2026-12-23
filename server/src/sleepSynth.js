// The sleep sounds the app makes itself (no recordings, so nothing to
// license): noises, a fan, rain, a storm, wind and ocean waves, each a loop
// that joins up without a seam (the end is faded into the start). Made once
// on the server, as a WAV file (16-bit, mono, RATE), and kept; SYNTH_VERSION
// goes up when a recipe changes, so phones fetch the new one.

export const RATE = 32000;
export const SYNTH_VERSION = 1;

// The built-in sounds, in the order kids see them first.
export const BUILTIN = [
  { key: 'waves', name: 'Ocean waves', emoji: '🌊', seconds: 160, seed: 11 },
  { key: 'rain', name: 'Rain', emoji: '🌧️', seconds: 90, seed: 12 },
  { key: 'storm', name: 'Thunderstorm', emoji: '⛈️', seconds: 180, seed: 13 },
  { key: 'wind', name: 'Wind', emoji: '🍃', seconds: 120, seed: 14 },
  { key: 'fan', name: 'Fan', emoji: '🌀', seconds: 30, seed: 15 },
  { key: 'white', name: 'White noise', emoji: '⚪', seconds: 20, seed: 16 },
  { key: 'pink', name: 'Pink noise', emoji: '🩷', seconds: 20, seed: 17 },
  { key: 'brown', name: 'Brown noise', emoji: '🟤', seconds: 30, seed: 18 }
];

const FADE_S = 4; // the end faded into the start over this long

function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const coef = (hz) => 1 - Math.exp((-2 * Math.PI * hz) / RATE);

// Streams of noise, one sample at a time.
function whiteOf(rnd) { return () => rnd() * 2 - 1; }
function pinkOf(rnd) {
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  return () => {
    const w = rnd() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
    const out = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
    return out * 0.11;
  };
}
function brownOf(rnd) {
  let b = 0;
  let hp = 0;
  const a = coef(20);
  return () => {
    b = (b + 0.02 * (rnd() * 2 - 1)) / 1.02;
    hp += a * (b - hp); // keep it from drifting off centre
    return (b - hp) * 3.5;
  };
}
// One-pole low-pass, set per sample (k from coef()).
function lowpass() {
  let y = 0;
  return (x, k) => (y += k * (x - y));
}
// A slow wander between 0 and 1 (gusts, rain getting heavier and lighter):
// a new random level about every 1/hz seconds, eased from one to the next.
function wander(rnd, hz) {
  const step = Math.max(1, Math.round(RATE / hz));
  let from = rnd();
  let to = rnd();
  let i = 0;
  return () => {
    if (i >= step) {
      i = 0;
      from = to;
      to = rnd();
    }
    const t = i++ / step;
    return from + (to - from) * (0.5 - 0.5 * Math.cos(Math.PI * t));
  };
}

const RECIPES = {
  white(n, rnd) {
    const w = whiteOf(rnd);
    return Float32Array.from({ length: n }, () => w() * 0.5);
  },
  pink(n, rnd) {
    const p = pinkOf(rnd);
    return Float32Array.from({ length: n }, () => p());
  },
  brown(n, rnd) {
    const b = brownOf(rnd);
    return Float32Array.from({ length: n }, () => b());
  },
  fan(n, rnd) {
    const b = brownOf(rnd);
    const p = pinkOf(rnd);
    const lp = lowpass();
    const k = coef(900);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / RATE;
      const air = b() * 0.7 + lp(p(), k) * 0.9;
      out[i] = air * (1 + 0.05 * Math.sin(2 * Math.PI * 13.3 * t)) + 0.01 * Math.sin(2 * Math.PI * 100 * t);
    }
    return out;
  },
  rain(n, rnd, heavy = 1) {
    const p = pinkOf(rnd);
    const w = whiteOf(rnd);
    const hp = lowpass();
    const lp = lowpass();
    const more = wander(rnd, 0.15);
    const out = new Float32Array(n);
    const kHp = coef(400);
    const kLp = coef(7000);
    // The steady hiss of rain.
    for (let i = 0; i < n; i++) {
      const x = p();
      const hiss = lp(x - hp(x, kHp), kLp);
      out[i] = hiss * (0.75 + 0.25 * more()) * 1.4;
    }
    // Drops: tiny bursts of noise, each its own brightness and size.
    const perSecond = 260 * heavy;
    for (let at = 0; at < n;) {
      at += Math.max(1, Math.round((-Math.log(1 - rnd()) / perSecond) * RATE));
      const len = Math.round(RATE * (0.002 + rnd() * 0.006));
      const size = rnd() ** 2.5 * 0.5;
      const d = lowpass();
      const k = coef(1500 + rnd() * 5000);
      for (let j = 0; j < len && at + j < n; j++) {
        const x = w();
        out[at + j] += (x - d(x, k)) * size * Math.exp((-5 * j) / len);
      }
    }
    return out;
  },
  storm(n, rnd) {
    const out = RECIPES.rain(n, rnd, 1.8);
    const b = brownOf(rnd);
    const w = whiteOf(rnd);
    // Thunder now and then: a deep, far-off rumble (kept low, for sleeping),
    // once in a while a little closer.
    for (let at = Math.round(RATE * (6 + rnd() * 10)); at < n; at += Math.round(RATE * (22 + rnd() * 35))) {
      const big = 0.25 + rnd() * 0.35;
      const near = rnd() < 0.12;
      const rise = RATE * (near ? 0.08 : 0.4 + rnd() * 0.8);
      const fall = RATE * (4 + rnd() * 5);
      const lp1 = lowpass();
      const lp2 = lowpass();
      const k = coef(near ? 200 : 110);
      const rumble = wander(rnd, 3);
      for (let j = 0; j < rise + fall * 4 && at + j < n; j++) {
        const env = j < rise ? j / rise : Math.exp(-(j - rise) / fall);
        let x = lp2(lp1(b() * 2, k), k) * 4 * (0.5 + rumble());
        if (near && j < RATE * 0.25) x += w() * 0.15 * (1 - j / (RATE * 0.25));
        out[at + j] += x * env * big;
      }
    }
    return out;
  },
  wind(n, rnd) {
    const w = whiteOf(rnd);
    const b = brownOf(rnd);
    const gust = wander(rnd, 0.08);
    const tone = wander(rnd, 0.05);
    const out = new Float32Array(n);
    // A band-pass whose pitch and loudness follow the gusts.
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    let b0 = 0, b2 = 0, a1 = 0, a2 = 0;
    for (let i = 0; i < n; i++) {
      const g = gust();
      if (i % 32 === 0) {
        const f = 260 + 520 * (0.6 * g + 0.4 * tone());
        const q = 2.5;
        const wv = (2 * Math.PI * f) / RATE;
        const alpha = Math.sin(wv) / (2 * q);
        const a0 = 1 + alpha;
        b0 = alpha / a0; b2 = -alpha / a0; a1 = (-2 * Math.cos(wv)) / a0; a2 = (1 - alpha) / a0;
      }
      const x = w();
      const y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      out[i] = y * (0.25 + 1.4 * g ** 1.5) * 2.2 + b() * (0.15 + 0.25 * g);
    }
    return out;
  },
  waves(n, rnd) {
    const out = new Float32Array(n);
    const p = pinkOf(rnd);
    const w = whiteOf(rnd);
    const b = brownOf(rnd);
    const bed = lowpass();
    const kBed = coef(350);
    const noise = new Float32Array(n);
    const hiss = new Float32Array(n);
    const hp = lowpass();
    const kHp = coef(2200);
    for (let i = 0; i < n; i++) {
      noise[i] = p();
      const x = w();
      hiss[i] = x - hp(x, kHp);
      out[i] = bed(b(), kBed) * 0.6; // the far-off surf, always there
    }
    // Waves, one after another (some overlap): each swells, breaks (loud and
    // bright), then washes up and drains away with a fizz.
    for (let at = Math.round(RATE * rnd() * 3); at < n; at += Math.round(RATE * (6.5 + rnd() * 5.5))) {
      const size = 0.55 + rnd() * 0.6;
      const rise = RATE * (2 + rnd() * 1.8);
      const tau = RATE * (1.5 + rnd() * 1.2);
      const fizzTau = RATE * (2.5 + rnd() * 1.5);
      const lp1 = lowpass();
      const lp2 = lowpass();
      const tremble = lowpass();
      const len = rise + Math.max(tau, fizzTau) * 5;
      for (let j = 0; j < len && at + j < n; j++) {
        const env = j < rise ? (j / rise) ** 2 : Math.exp(-(j - rise) / tau);
        const k = coef(220 + 3600 * env ** 1.4);
        const body = lp2(lp1(noise[at + j], k), k) * env * size * 2.2;
        const fizz = j < rise ? 0 : hiss[at + j] * Math.exp(-(j - rise) / fizzTau) * size * 0.35
          * (0.65 + 0.35 * Math.tanh(tremble(rnd() * 2 - 1, coef(8)) * 30));
        out[at + j] += body + fizz;
      }
    }
    return out;
  }
};

// The sound as 16-bit samples, its loop joined up and its loudness evened out.
export function makeSound(key) {
  const def = BUILTIN.find((b) => b.key === key);
  if (!def) throw new Error(`No built-in sound ${key}`);
  const n = def.seconds * RATE;
  const fade = FADE_S * RATE;
  const raw = RECIPES[key](n + fade, random(def.seed * 7919));
  // The last FADE_S seconds (which carry on from the end) faded into the start.
  const out = raw.subarray(0, n);
  for (let i = 0; i < fade; i++) {
    const t = i / fade;
    out[i] = raw[i] * Math.sin((t * Math.PI) / 2) + raw[n + i] * Math.cos((t * Math.PI) / 2);
  }
  let sum = 0;
  for (let i = 0; i < n; i++) sum += out[i] * out[i];
  const gain = 0.14 / Math.sqrt(sum / n || 1);
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) pcm[i] = Math.round(Math.tanh(out[i] * gain * 1.1) / 1.1 * 32767 * 0.98);
  return pcm;
}

export function wavOf(pcm, rate = RATE) {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

// A WAV file a grown-up sent (made loopable in the browser first): must be
// 16-bit PCM, mono, RATE, like the built-ins, so the phone can mix them.
// Returns the byte offset and length of its samples.
export function checkWav(buf) {
  const bad = (why) => { throw Object.assign(new Error(why), { status: 400 }); };
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') bad('Not a WAV file');
  let at = 12;
  let fmt = null;
  while (at + 8 <= buf.length) {
    const id = buf.toString('ascii', at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    if (id === 'fmt ') fmt = { format: buf.readUInt16LE(at + 8), channels: buf.readUInt16LE(at + 10), rate: buf.readUInt32LE(at + 12), bits: buf.readUInt16LE(at + 22) };
    if (id === 'data') {
      if (!fmt || fmt.format !== 1 || fmt.channels !== 1 || fmt.rate !== RATE || fmt.bits !== 16) bad(`The sound must be 16-bit mono at ${RATE} Hz`);
      if (size < RATE * 2 * 2 || at + 8 + size > buf.length) bad('The sound is too short or cut off');
      return { offset: at + 8, length: size };
    }
    at += 8 + size + (size % 2);
  }
  return bad('Not a WAV file');
}
