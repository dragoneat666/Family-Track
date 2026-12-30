import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { db } from './db.js';
import { ASSETS_DIR, TMP_DIR } from './config.js';
import { httpError, requireAdult } from './auth.js';
import { logEvent } from './log.js';
import { markNew } from './news.js';
import { BUILTIN, SYNTH_VERSION, RATE, checkWav } from './sleepSynth.js';

// Sleep sounds for the kids (app/src/sleep): the ones the app makes itself
// (sleepSynth.js: waves, rain, a fan, noises, …) and any a grown-up adds
// (Kids Setup -> Sleep sounds; the browser turns their file into a loop
// first). All are WAV loops, 16-bit mono at RATE, so a phone can mix
// several and loop them without a gap. A grown-up can rename and hide any,
// and delete their own. Files live with the songs (ASSETS_DIR), not in the
// nightly backup.

export const sleepRouter = express.Router();
const dir = path.join(ASSETS_DIR, 'sounds');
const builtinFile = (key) => path.join(dir, `builtin-${key}-v${SYNTH_VERSION}.wav`);
const ownFile = (row) => path.join(dir, `${row.id}.wav`);
const MAX_BYTES = 25 * 1024 * 1024; // about 6½ minutes

// Every built-in has a row (new ones added at the end), so they can be
// renamed and hidden like the others.
export function addBuiltins() {
  const have = new Set(db.prepare('SELECT builtin FROM sleep_sounds WHERE builtin IS NOT NULL').all().map((r) => r.builtin));
  let sort = db.prepare('SELECT COALESCE(MAX(sort), 0) AS s FROM sleep_sounds').get().s;
  const add = db.prepare('INSERT INTO sleep_sounds (name, emoji, builtin, sort) VALUES (?, ?, ?, ?)');
  for (const b of BUILTIN) if (!have.has(b.key)) add.run(b.name, b.emoji, b.key, ++sort);
}

// Built-in files are made once, one at a time, the first time they're
// needed (and all of them soon after the server starts).
const making = new Map();
let queue = Promise.resolve();
function made(key) {
  const file = builtinFile(key);
  if (fs.existsSync(file)) return Promise.resolve(file);
  if (!making.has(key)) {
    const job = queue.then(() => new Promise((resolve, reject) => {
      if (fs.existsSync(file)) return resolve(file);
      fs.mkdirSync(dir, { recursive: true });
      const t0 = Date.now();
      const w = new Worker(new URL('./sleep-worker.js', import.meta.url), { workerData: { key, file } });
      w.on('error', reject);
      w.on('exit', (code) => {
        if (code === 0 && fs.existsSync(file)) {
          logEvent('sleep sound made', { sound: key, ms: Date.now() - t0 });
          resolve(file);
        } else reject(new Error(`Couldn't make the ${key} sound`));
      });
    })).finally(() => making.delete(key));
    queue = job.catch(() => {});
    making.set(key, job);
  }
  return making.get(key);
}

export function makeBuiltins() {
  // Old versions' files go.
  try {
    for (const f of fs.readdirSync(dir)) {
      if (/^builtin-.*\.wav(\.tmp)?$/.test(f) && !BUILTIN.some((b) => f === path.basename(builtinFile(b.key)))) fs.rmSync(path.join(dir, f), { force: true });
    }
  } catch { /* no folder yet */ }
  for (const b of BUILTIN) made(b.key).catch((e) => logEvent('sleep sound failed', { sound: b.key, error: e.message }));
}

const builtinOf = (row) => BUILTIN.find((b) => b.key === row.builtin);
const out = (row) => ({
  id: row.id,
  name: row.name,
  emoji: row.emoji,
  builtin: !!row.builtin,
  hidden: !!row.hidden,
  // What the phone keeps its copy under: a new file, a new version.
  version: row.builtin ? `b${SYNTH_VERSION}` : String(row.version),
  bytes: row.builtin ? 44 + builtinOf(row).seconds * RATE * 2 : row.bytes,
  seconds: row.builtin ? builtinOf(row).seconds : Math.round((row.bytes - 44) / (RATE * 2))
});
const rowOf = (id) => {
  const row = db.prepare('SELECT * FROM sleep_sounds WHERE id = ?').get(Number(id));
  if (!row || (row.builtin && !builtinOf(row))) throw httpError(404, 'No such sound');
  return row;
};
const all = () => db.prepare('SELECT * FROM sleep_sounds ORDER BY sort, id').all().filter((r) => !r.builtin || builtinOf(r));

// The sounds kids can pick (not the hidden ones).
sleepRouter.get('/', (req, res) => {
  res.json({ sounds: all().filter((r) => !r.hidden).map(out) });
});

// Every sound, hidden ones too (Kids Setup -> Sleep sounds).
sleepRouter.get('/all', requireAdult, (req, res) => {
  res.json({ sounds: all().map(out) });
});

sleepRouter.get('/:id/file', async (req, res) => {
  const row = rowOf(req.params.id);
  const file = row.builtin ? await made(row.builtin) : ownFile(row);
  if (!fs.existsSync(file)) throw httpError(404, 'File not found');
  res.set('Cache-Control', 'private, max-age=31536000, immutable');
  res.type('audio/wav').sendFile(file);
});

const cleanName = (v, was) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 40) || was;
// One emoji (or a couple of characters) for the tile.
const cleanEmoji = (v, was) => {
  const s = String(v ?? '').trim();
  return s && [...s].length <= 4 && !/[<>]/.test(s) ? s : was;
};

const upload = multer({ dest: TMP_DIR, limits: { fileSize: MAX_BYTES, files: 1 } });

// A grown-up's own sound: 'sound' (a WAV loop made in the browser), name, emoji.
sleepRouter.post('/', requireAdult, upload.single('sound'), (req, res) => {
  const f = req.file;
  try {
    if (!f) throw httpError(400, 'Pick a sound file');
    const buf = fs.readFileSync(f.path);
    try {
      checkWav(buf);
    } catch (e) {
      throw httpError(400, e.message);
    }
    const sort = db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM sleep_sounds').get().s;
    const id = Number(db.prepare('INSERT INTO sleep_sounds (name, emoji, sort, version, bytes) VALUES (?, ?, ?, ?, ?)')
      .run(cleanName(req.body.name, 'My sound'), cleanEmoji(req.body.emoji, '🎵'), sort, Date.now(), buf.length).lastInsertRowid);
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(f.path, ownFile({ id }));
    markNew('sleep', id);
    logEvent('sleep sound added', { sound: id, bytes: buf.length }, req);
    res.status(201).json(out(rowOf(id)));
  } finally {
    if (f) fs.rmSync(f.path, { force: true });
  }
});

sleepRouter.put('/:id', requireAdult, (req, res) => {
  const row = rowOf(req.params.id);
  const b = req.body || {};
  db.prepare('UPDATE sleep_sounds SET name = ?, emoji = ?, hidden = ? WHERE id = ?')
    .run(cleanName(b.name, row.name), cleanEmoji(b.emoji, row.emoji), b.hidden == null ? row.hidden : b.hidden ? 1 : 0, row.id);
  if (row.hidden && b.hidden === false) markNew('sleep', row.id);
  res.json(out(rowOf(row.id)));
});

// Built-in sounds can only be hidden.
sleepRouter.delete('/:id', requireAdult, (req, res) => {
  const row = rowOf(req.params.id);
  if (row.builtin) throw httpError(400, 'Built-in sounds can be hidden, not deleted');
  db.prepare('DELETE FROM sleep_sounds WHERE id = ?').run(row.id);
  fs.rmSync(ownFile(row), { force: true });
  logEvent('sleep sound deleted', { sound: row.id }, req);
  res.json({ ok: true });
});
