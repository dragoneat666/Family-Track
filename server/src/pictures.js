import express from 'express';
import multer from 'multer';
import sharp from 'sharp';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db } from './db.js';
import { ASSETS_DIR, TMP_DIR } from './config.js';
import { httpError, requireAdult } from './auth.js';
import { logEvent } from './log.js';

// Pictures for the kids (app/src/kids/PicturesScreen.jsx): a grown-up sends
// photos from Kids Setup -> Pictures, every kid sees all of them (newest
// first), and the kids can only look. Each kid's tile says how many are new
// to them: the highest picture id they've opened the album past is kept per
// kid (ids only go up: AUTOINCREMENT). Each photo is kept as a tablet-sized
// JPEG plus a small one for the grid. Files live with the other assets, not
// in the nightly backup.

export const picturesRouter = express.Router();
const dir = path.join(ASSETS_DIR, 'pictures');
const FILE_NAME = /^\d+-[0-9a-f]{12}(-s)?\.jpg$/;
const MAX_PICTURE = 40 * 1024 * 1024;
const MAX_AT_ONCE = 30;

const filePath = (file) => `/api/pictures/file/${file}`;
const small = (file) => file.replace('.jpg', '-s.jpg');
const out = (row) => ({
  id: row.id,
  caption: row.caption,
  full: filePath(row.file),
  thumb: filePath(small(row.file)),
  width: row.width,
  height: row.height,
  at: row.created_at
});
const rowOf = (id) => {
  const row = db.prepare('SELECT * FROM pictures WHERE id = ?').get(Number(id));
  if (!row) throw httpError(404, 'No such picture');
  return row;
};
const kidOf = (id) => {
  const p = db.prepare('SELECT id FROM profiles WHERE id = ?').get(Number(id));
  if (!p) throw httpError(404, 'No such kid');
  return p.id;
};
const seenBy = (profileId) => db.prepare('SELECT seen_up_to FROM pictures_seen WHERE profile_id = ?').get(profileId)?.seen_up_to ?? 0;
const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);

function dropFiles(file) {
  for (const f of [file, small(file)]) fs.rmSync(path.join(dir, f), { force: true });
}

// The album, newest first, with how far this kid has seen.
picturesRouter.get('/', (req, res) => {
  const pictures = db.prepare('SELECT * FROM pictures ORDER BY id DESC').all().map(out);
  res.json({ pictures, seenUpTo: req.query.profile ? seenBy(kidOf(req.query.profile)) : null });
});

// For the kid's home tile: how many there are, and how many are new to them.
picturesRouter.get('/new', (req, res) => {
  const seen = seenBy(kidOf(req.query.profile));
  const r = db.prepare('SELECT COUNT(*) AS total, COALESCE(SUM(id > ?), 0) AS fresh FROM pictures').get(seen);
  res.json({ total: r.total, fresh: r.fresh });
});

// The kid has looked: everything up to upTo isn't new any more.
picturesRouter.post('/seen', (req, res) => {
  const profileId = kidOf(req.body?.profile);
  const upTo = Math.max(0, Math.floor(Number(req.body?.upTo) || 0));
  db.prepare(`INSERT INTO pictures_seen (profile_id, seen_up_to) VALUES (?, ?)
    ON CONFLICT(profile_id) DO UPDATE SET seen_up_to = MAX(seen_up_to, excluded.seen_up_to)`).run(profileId, upTo);
  res.json({ ok: true });
});

picturesRouter.get('/file/:file', (req, res) => {
  if (!FILE_NAME.test(req.params.file)) throw httpError(404, 'No such picture');
  const file = path.join(dir, req.params.file);
  if (!fs.existsSync(file)) throw httpError(404, 'No such picture');
  res.set('Cache-Control', 'private, max-age=31536000, immutable');
  res.type('image/jpeg').sendFile(file);
});

const upload = multer({
  dest: TMP_DIR,
  limits: { fileSize: MAX_PICTURE, files: MAX_AT_ONCE },
  fileFilter: (req, file, cb) => cb(null, /^image\//.test(file.mimetype) || /\.(jpe?g|png|webp|gif|heic|heif|avif)$/i.test(file.originalname))
}).array('pictures', MAX_AT_ONCE);

// Made right way up, at most 2048 px across for the tablets (a few hundred
// KB), and 480 px for the grid.
async function keep(source) {
  const id = Number(db.prepare("INSERT INTO pictures (file) VALUES ('')").run().lastInsertRowid);
  const file = `${id}-${crypto.randomBytes(6).toString('hex')}.jpg`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const img = sharp(source, { failOn: 'error', limitInputPixels: 120e6 }).rotate();
    const info = await img.clone().resize(2048, 2048, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 84, mozjpeg: true }).toFile(path.join(dir, file));
    await img.clone().resize(480, 480, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 76, mozjpeg: true }).toFile(path.join(dir, small(file)));
    db.prepare('UPDATE pictures SET file = ?, width = ?, height = ? WHERE id = ?').run(file, info.width, info.height, id);
    return id;
  } catch {
    db.prepare('DELETE FROM pictures WHERE id = ?').run(id);
    dropFiles(file);
    return null;
  }
}

// One or more photos ('pictures'), all with the same caption (optional).
// Ones that can't be read are skipped and named in `skipped`.
picturesRouter.post('/', requireAdult, upload, async (req, res) => {
  const files = req.files || [];
  try {
    if (!files.length) throw httpError(400, 'Pick one or more pictures');
    const caption = clean(req.body?.caption);
    const added = [];
    const skipped = [];
    for (const f of files) {
      const id = await keep(f.path);
      if (id) {
        if (caption) db.prepare('UPDATE pictures SET caption = ? WHERE id = ?').run(caption, id);
        added.push(out(rowOf(id)));
      } else skipped.push(f.originalname);
    }
    if (!added.length) throw httpError(400, files.length === 1 ? "That picture couldn't be read" : "Those pictures couldn't be read");
    logEvent('pictures added', { count: added.length, skipped: skipped.length || undefined }, req);
    res.status(201).json({ added, skipped });
  } finally {
    for (const f of files) fs.rmSync(f.path, { force: true });
  }
});

picturesRouter.put('/:id', requireAdult, (req, res) => {
  const row = rowOf(req.params.id);
  db.prepare('UPDATE pictures SET caption = ? WHERE id = ?').run(clean(req.body?.caption), row.id);
  res.json(out(rowOf(row.id)));
});

picturesRouter.delete('/:id', requireAdult, (req, res) => {
  const row = rowOf(req.params.id);
  db.prepare('DELETE FROM pictures WHERE id = ?').run(row.id);
  if (row.file) dropFiles(row.file);
  logEvent('picture deleted', { picture: row.id }, req);
  res.json({ ok: true });
});
