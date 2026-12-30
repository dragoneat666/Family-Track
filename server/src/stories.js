import express from 'express';
import multer from 'multer';
import sharp from 'sharp';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { db } from './db.js';
import { ASSETS_DIR, TMP_DIR } from './config.js';
import { httpError, requireAdult } from './auth.js';
import { logEvent } from './log.js';
import { markNew } from './news.js';

// Bedtime stories for the kids (app/src/sleep/StoriesScreen.jsx): a grown-up
// adds each one (Kids Setup -> Stories) from any audio or video file, with
// its name, author, narrator and a picture of the book. Only the sound is
// kept: ffmpeg turns it into one mono AAC file (.m4a), all about as loud as
// each other (measured first, then turned up or down), small enough for a
// tablet to keep. That runs in the
// background, one story at a time; the list shows how far along it is.
// Files live with the songs (ASSETS_DIR), not in the nightly backup.

export const storiesRouter = express.Router();
const dir = path.join(ASSETS_DIR, 'stories');
const audioFile = (row) => path.join(dir, `${row.id}-${row.version}.m4a`);
const COVER_NAME = /^\d+-[0-9a-f]{12}(-s)?\.jpg$/;
const MAX_UPLOAD = 2 * 1024 * 1024 * 1024; // a long video
const MAX_COVER = 30 * 1024 * 1024;

const progress = new Map(); // id -> 0..1 while it's being made

const rowOf = (id) => {
  const row = db.prepare('SELECT * FROM stories WHERE id = ?').get(Number(id));
  if (!row) throw httpError(404, 'No such story');
  return row;
};
const coverPath = (file) => `/api/stories/cover/${file}`;
const out = (row) => ({
  id: row.id,
  name: row.name,
  author: row.author,
  narrator: row.narrator,
  cover: row.cover ? coverPath(row.cover) : null,
  thumb: row.cover ? coverPath(row.cover.replace('.jpg', '-s.jpg')) : null,
  hidden: !!row.hidden,
  status: row.status,
  error: row.error || null,
  progress: row.status === 'making' ? progress.get(row.id) ?? 0 : null,
  version: String(row.version),
  seconds: row.seconds,
  bytes: row.bytes
});
const all = () => db.prepare('SELECT * FROM stories ORDER BY sort, id').all();

// ---------- making the sound file ----------

const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const FFPROBE = process.env.FFPROBE || 'ffprobe';
const TARGET_LUFS = -20;

function run(cmd, args, onLine) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => {
      out += d;
      if (onLine) {
        const lines = out.split('\n');
        out = lines.pop();
        lines.forEach(onLine);
      }
    });
    p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve({ out, err }) : reject(new Error(err.trim().split('\n').pop() || `${cmd} stopped (${code})`))));
  });
}

// A big lossless song (FLAC, WAV) as a 192k stereo AAC m4a: a 4-minute
// song is about 6 MB instead of 30-60, and plays the same on the tablets.
export async function songToM4a(source, dest) {
  await run(FFMPEG, ['-nostdin', '-y', '-v', 'error', '-i', source, '-map', '0:a:0', '-vn',
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-f', 'mp4', dest]);
}

async function secondsOf(file) {
  const s = Number((await run(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file])).out.trim());
  return Number.isFinite(s) ? s : 0;
}

async function make(id, source) {
  const row = rowOf(id);
  const file = audioFile(row);
  const part = `${file}.part`;
  const t0 = Date.now();
  try {
    fs.mkdirSync(dir, { recursive: true });
    const total = await secondsOf(source).catch(() => 0);
    progress.set(id, 0);
    // How far along (from, to: this step's share of the whole).
    const along = (from, to) => (line) => {
      const m = /^out_time_us=(\d+)/.exec(line);
      if (m && total > 0) progress.set(id, Math.min(0.99, from + (to - from) * (Number(m[1]) / 1e6 / total)));
    };
    const input = ['-hide_banner', '-nostdin', '-y', '-i', source, '-map', '0:a:0', '-vn', '-sn', '-dn'];
    const mono = 'aformat=channel_layouts=mono';
    // 1. How loud it is (EBU R128, the whole story).
    const { err } = await run(FFMPEG, [...input, '-af', `${mono},ebur128=framelog=verbose`, '-progress', 'pipe:1', '-nostats', '-f', 'null', '-'], along(0, 0.3));
    const loud = Number([...err.matchAll(/\bI:\s+(-?[\d.]+) LUFS/g)].pop()?.[1]);
    // 2. Every story about as loud as the others (-20 LUFS, a quiet
    // bedtime level), with a limiter so turning it up never clips.
    const gain = Number.isFinite(loud) && loud > -70 ? Math.max(-20, Math.min(20, TARGET_LUFS - loud)) : 0;
    await run(FFMPEG, [
      ...input,
      '-af', `${mono},volume=${gain.toFixed(1)}dB,alimiter=limit=0.89:level=0`,
      '-ar', '44100', '-c:a', 'aac', '-b:a', '64k',
      '-movflags', '+faststart', '-f', 'mp4', '-progress', 'pipe:1', '-nostats', part
    ], along(0.3, 1));
    const seconds = Math.round(await secondsOf(part));
    if (!seconds) throw new Error('There was no sound in it');
    fs.renameSync(part, file);
    const bytes = fs.statSync(file).size;
    db.prepare("UPDATE stories SET status = 'ready', error = NULL, seconds = ?, bytes = ? WHERE id = ?").run(seconds, bytes, id);
    logEvent('story ready', { story: id, seconds, bytes, lufs: Number.isFinite(loud) ? loud : null, gain: Number(gain.toFixed(1)), ms: Date.now() - t0 });
  } catch (e) {
    fs.rmSync(part, { force: true });
    const gone = !db.prepare('SELECT 1 FROM stories WHERE id = ?').get(id);
    if (!gone) {
      db.prepare("UPDATE stories SET status = 'failed', error = ? WHERE id = ?")
        .run(/matches no streams|does not contain any stream|no sound/i.test(e.message) ? 'There was no sound in that file' : "That file couldn't be read", id);
    }
    logEvent('story failed', { story: id, error: e.message.slice(0, 200) });
  } finally {
    progress.delete(id);
    fs.rmSync(source, { force: true });
  }
}

// One at a time: a long video takes a minute or two.
let queue = Promise.resolve();
const enqueue = (id, source) => { queue = queue.then(() => make(id, source)); };

// After a restart, a story that was being made can't be finished (its
// upload is gone).
export function storiesAfterRestart() {
  db.prepare("UPDATE stories SET status = 'failed', error = 'The server restarted while getting it ready: add it again' WHERE status = 'making'").run();
  try {
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.part')) fs.rmSync(path.join(dir, f), { force: true });
  } catch { /* no folder yet */ }
}

// ---------- the book's picture ----------

function dropCover(file) {
  if (!file) return;
  for (const f of [file, file.replace('.jpg', '-s.jpg')]) fs.rmSync(path.join(dir, f), { force: true });
}

async function setCover(row, input) {
  const file = `${row.id}-${crypto.randomBytes(6).toString('hex')}.jpg`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const img = sharp(input, { failOn: 'error', limitInputPixels: 80e6 }).rotate();
    await img.clone().resize(900, 900, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82, mozjpeg: true }).toFile(path.join(dir, file));
    await img.clone().resize(640, 640, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 78, mozjpeg: true })
      .toFile(path.join(dir, file.replace('.jpg', '-s.jpg')));
  } catch {
    dropCover(file);
    throw httpError(400, "That picture couldn't be read");
  }
  db.prepare('UPDATE stories SET cover = ? WHERE id = ?').run(file, row.id);
  dropCover(row.cover);
}

// ---------- routes ----------

// The stories kids can pick: ready ones, not hidden.
storiesRouter.get('/', (req, res) => {
  res.json({ stories: all().filter((r) => r.status === 'ready' && !r.hidden).map(out) });
});

// Every story (Kids Setup -> Stories), with the ones being made.
storiesRouter.get('/all', requireAdult, (req, res) => {
  res.json({ stories: all().map(out) });
});

storiesRouter.get('/cover/:file', (req, res) => {
  if (!COVER_NAME.test(req.params.file)) throw httpError(404, 'No such picture');
  const file = path.join(dir, req.params.file);
  if (!fs.existsSync(file)) throw httpError(404, 'No such picture');
  res.set('Cache-Control', 'private, max-age=31536000, immutable');
  res.type('image/jpeg').sendFile(file);
});

// The sound (with Range, so a player can start anywhere in it).
storiesRouter.get('/:id/file', (req, res) => {
  const row = rowOf(req.params.id);
  const file = audioFile(row);
  if (row.status !== 'ready' || !fs.existsSync(file)) throw httpError(404, 'That story isn\'t ready');
  res.set('Cache-Control', 'private, max-age=31536000, immutable');
  res.type('audio/mp4').sendFile(file);
});

const clean = (v, max, was = '') => (v === undefined ? was : String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max));

const upload = multer({
  dest: TMP_DIR,
  limits: { fileSize: MAX_UPLOAD, files: 2 },
  fileFilter: (req, file, cb) => cb(null, file.fieldname === 'cover' ? /^image\//.test(file.mimetype) || /\.(jpe?g|png|webp|heic|heif|avif)$/i.test(file.originalname)
    : file.fieldname === 'story')
});
const files = upload.fields([{ name: 'story', maxCount: 1 }, { name: 'cover', maxCount: 1 }]);
const dropUploads = (req) => { for (const list of Object.values(req.files || {})) for (const f of list) fs.rmSync(f.path, { force: true }); };

// A new story: 'story' (any audio or video file), 'cover' (a picture,
// optional), name, author, narrator. It's ready a little later.
storiesRouter.post('/', requireAdult, files, async (req, res) => {
  const story = req.files?.story?.[0];
  const cover = req.files?.cover?.[0];
  let handedOff = false;
  try {
    if (!story) throw httpError(400, 'Pick the story\'s file');
    if (cover && cover.size > MAX_COVER) throw httpError(400, 'That picture is too big');
    const b = req.body || {};
    const name = clean(b.name, 80);
    if (!name) throw httpError(400, 'Give the story a name');
    const sort = db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM stories').get().s;
    const id = Number(db.prepare("INSERT INTO stories (name, author, narrator, sort, status, version) VALUES (?, ?, ?, ?, 'making', ?)")
      .run(name, clean(b.author, 80), clean(b.narrator, 80), sort, Date.now()).lastInsertRowid);
    if (cover) {
      try {
        await setCover(rowOf(id), cover.path);
      } catch (e) {
        db.prepare('DELETE FROM stories WHERE id = ?').run(id);
        throw e;
      }
    }
    markNew('story', id);
    logEvent('story added', { story: id, bytes: story.size }, req);
    enqueue(id, story.path);
    handedOff = true;
    res.status(201).json(out(rowOf(id)));
  } finally {
    if (cover) fs.rmSync(cover.path, { force: true });
    if (story && !handedOff) fs.rmSync(story.path, { force: true });
  }
});

storiesRouter.put('/:id', requireAdult, (req, res) => {
  const row = rowOf(req.params.id);
  const b = req.body || {};
  const name = clean(b.name, 80, row.name) || row.name;
  db.prepare('UPDATE stories SET name = ?, author = ?, narrator = ?, hidden = ? WHERE id = ?')
    .run(name, clean(b.author, 80, row.author), clean(b.narrator, 80, row.narrator), b.hidden == null ? row.hidden : b.hidden ? 1 : 0, row.id);
  if (row.hidden && b.hidden === false) markNew('story', row.id);
  res.json(out(rowOf(row.id)));
});

const coverOnly = multer({
  dest: TMP_DIR,
  limits: { fileSize: MAX_COVER, files: 1 },
  fileFilter: (req, file, cb) => cb(null, /^image\//.test(file.mimetype) || /\.(jpe?g|png|webp|heic|heif|avif)$/i.test(file.originalname))
}).single('cover');

storiesRouter.post('/:id/cover', requireAdult, coverOnly, async (req, res) => {
  try {
    const row = rowOf(req.params.id);
    if (!req.file) throw httpError(400, 'Pick a picture');
    await setCover(row, req.file.path);
    res.json(out(rowOf(row.id)));
  } finally {
    if (req.file) fs.rmSync(req.file.path, { force: true });
  }
});

storiesRouter.delete('/:id/cover', requireAdult, (req, res) => {
  const row = rowOf(req.params.id);
  db.prepare('UPDATE stories SET cover = NULL WHERE id = ?').run(row.id);
  dropCover(row.cover);
  res.json(out(rowOf(row.id)));
});

storiesRouter.delete('/:id', requireAdult, (req, res) => {
  const row = rowOf(req.params.id);
  db.prepare('DELETE FROM stories WHERE id = ?').run(row.id);
  fs.rmSync(audioFile(row), { force: true });
  dropCover(row.cover);
  logEvent('story deleted', { story: row.id }, req);
  res.json({ ok: true });
});
