import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { db } from './db.js';
import { httpError, requireAdult } from './auth.js';
import { DATA_DIR, TMP_DIR } from './config.js';
import { processMotion, glbAnimations, niceName, cleanObjectName, characterDir } from './assets.js';

// Avatars: each kid's own character, a VRM model made in VRoid Studio
// (grown-ups add them in Kids Setup -> Avatars; kids pick one on their Avatar
// screen). Moves are animations any avatar can do, whatever its shape: the
// app fits them to the avatar's bones. A move is a Mixamo-style animation
// (.fbx or .glb, saved as just the bones and one animation, like dances) or
// a VRM Animation (.vrma, kept as it is). Kinds: idle (how it stands about),
// action (now and then, or when tapped) and dance (the Dance button).
//
// Files: data/avatars/<id>.vrm and data/avatars/moves/<id>.glb|.vrma. URLs
// carry ?v=<version> so a replaced file gets a new URL.

const DIR = path.join(DATA_DIR, 'avatars');
const MOVES = path.join(DIR, 'moves');
const KINDS = ['idle', 'action', 'dance'];
const avatarFile = (id) => path.join(DIR, `${id}.vrm`);
const moveFile = (m) => path.join(MOVES, `${m.id}.${m.type === 'vrma' ? 'vrma' : 'glb'}`);

fs.mkdirSync(TMP_DIR, { recursive: true });
const upload = multer({
  dest: TMP_DIR,
  limits: { fileSize: 300 * 1024 * 1024, files: 60 },
  fileFilter: (req, file, cb) => cb(null, (file.fieldname === 'vrm' ? /\.vrm$/i : /\.(glb|fbx|vrma)$/i).test(file.originalname))
});
const drop = (files) => { for (const f of [].concat(files || [])) fs.rmSync(f.path, { force: true }); };

// The JSON part of a .glb / .vrm / .vrma file, or null if it isn't one.
function glbJson(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(20);
    if (fs.readSync(fd, head, 0, 20, 0) < 20 || head.readUInt32LE(0) !== 0x46546c67 || head.readUInt32LE(16) !== 0x4e4f534a) return null;
    const json = Buffer.alloc(head.readUInt32LE(12));
    fs.readSync(fd, json, 0, json.length, 20);
    return JSON.parse(json.toString('utf8'));
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

// A VRM's own name (VRM 1.0 or 0.x), or throws if the file isn't a VRM.
function vrmName(file) {
  const j = glbJson(file);
  const ext = j?.extensions || {};
  if (!ext.VRMC_vrm && !ext.VRM) throw httpError(400, 'That isn’t a VRM file. In VRoid Studio use Export → Export as VRM.');
  if (ext.VRMC_vrm && !ext.VRMC_vrm.humanoid?.humanBones?.hips) throw httpError(400, 'That VRM has no skeleton');
  return String(ext.VRMC_vrm?.meta?.name || ext.VRM?.meta?.title || '').trim();
}

const guessKind = (name) => (/idle|breath|standing/i.test(name) ? 'idle'
  : /danc|hip ?hop|samba|salsa|tango|swing|twerk|shuffle|robot|macarena|gangnam|thriller|boogie|groove|disco|boom/i.test(name) ? 'dance' : 'action');
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

const toAvatar = (a) => ({ id: a.id, name: a.name, version: a.version });
const toMove = (m) => ({ id: m.id, name: m.name, kind: m.kind, type: m.type, version: m.id });
const avatarRow = (id) => {
  const a = db.prepare('SELECT * FROM avatars WHERE id = ?').get(Number(id));
  if (!a) throw httpError(404, 'That avatar is gone');
  return a;
};
const moveRow = (id) => {
  const m = db.prepare('SELECT * FROM avatar_moves WHERE id = ?').get(Number(id));
  if (!m) throw httpError(404, 'That move is gone');
  return m;
};
const kidRow = (id) => {
  const k = db.prepare('SELECT * FROM profiles WHERE id = ? AND is_parent = 0').get(Number(id));
  if (!k) throw httpError(404, 'No such kid');
  return k;
};

const allAvatars = () => db.prepare('SELECT * FROM avatars ORDER BY sort, id').all();
const allMoves = () => db.prepare("SELECT * FROM avatar_moves ORDER BY CASE kind WHEN 'idle' THEN 0 WHEN 'action' THEN 1 ELSE 2 END, sort, id").all();

export const hasAvatars = () => !!db.prepare('SELECT 1 FROM avatars LIMIT 1').get();

// Which avatar a kid has: their pick, or else the first one.
function chosenFor(kidId, list = allAvatars()) {
  const pick = kidId == null ? null : db.prepare('SELECT avatar_id FROM profiles WHERE id = ?').get(kidId)?.avatar_id;
  return list.find((a) => a.id === pick)?.id ?? list[0]?.id ?? null;
}

function listing(kidId) {
  const avatars = allAvatars();
  return { avatars: avatars.map(toAvatar), moves: allMoves().map(toMove), chosen: chosenFor(kidId, avatars) };
}

function sendFile(res, file, type) {
  if (!fs.existsSync(file)) throw httpError(404, 'File not found');
  res.set('Cache-Control', 'private, max-age=31536000, immutable');
  res.type(type).sendFile(file);
}

export const avatarsRouter = express.Router();

// Everything there is (and, for a kid, theirs). ?kid=<id> for a grown-up
// looking at a kid's.
avatarsRouter.get('/', (req, res) => {
  const kid = req.account.is_parent ? (req.query.kid ? kidRow(req.query.kid).id : null) : req.account.id;
  res.json(listing(kid));
});

avatarsRouter.get('/moves/:id/file', (req, res) => {
  const m = moveRow(req.params.id);
  sendFile(res, moveFile(m), 'model/gltf-binary');
});
avatarsRouter.get('/:id/file.vrm', (req, res) => sendFile(res, avatarFile(avatarRow(req.params.id).id), 'model/gltf-binary'));

// A kid picks their avatar (or a grown-up for them).
avatarsRouter.put('/kid/:kid', (req, res) => {
  const kid = kidRow(req.params.kid);
  if (!req.account.is_parent && req.account.id !== kid.id) throw httpError(403, "That's someone else's");
  const a = avatarRow(req.body?.avatarId);
  db.prepare('UPDATE profiles SET avatar_id = ? WHERE id = ?').run(a.id, kid.id);
  res.json(listing(kid.id));
});

// ---------- grown-ups ----------

// Character dances that could be copied over as moves.
avatarsRouter.get('/dances', requireAdult, (req, res) => {
  res.json({
    dances: db.prepare(`SELECT d.id, d.name, c.name AS character FROM dances d JOIN characters c ON c.id = d.character_id
      WHERE d.status = 'ready' ORDER BY c.name, d.id`).all()
  });
});

// Add moves: files 'moves' (.fbx / .glb / .vrma). A .glb with several
// animations makes a move of each.
avatarsRouter.post('/moves', requireAdult, upload.array('moves', 60), async (req, res) => {
  const files = req.files || [];
  if (!files.length) throw httpError(400, 'No .fbx, .glb or .vrma files received');
  fs.mkdirSync(MOVES, { recursive: true });
  const add = db.prepare('INSERT INTO avatar_moves (name, kind, type, sort) VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM avatar_moves))');
  const failed = [];
  try {
    for (const f of files) {
      if (/\.vrma$/i.test(f.originalname)) {
        if (!glbJson(f.path)?.extensions?.VRMC_vrm_animation) { failed.push(`${f.originalname}: not a VRM Animation`); continue; }
        const name = niceName(f.originalname);
        const id = Number(add.run(name, guessKind(name), 'vrma').lastInsertRowid);
        fs.copyFileSync(f.path, moveFile({ id, type: 'vrma' }));
        continue;
      }
      const names = /\.glb$/i.test(f.originalname) ? glbAnimations(f.path) : [];
      const list = names.length > 1 ? names.map((n, i) => ({ name: cleanObjectName(n, `Move ${i + 1}`), which: i })) : [{ name: niceName(f.originalname), which: 0 }];
      for (const { name, which } of list) {
        const id = Number(add.run(name, guessKind(name), 'rig').lastInsertRowid);
        try {
          await processMotion(f.path, moveFile({ id, type: 'rig' }), which);
        } catch (e) {
          db.prepare('DELETE FROM avatar_moves WHERE id = ?').run(id);
          failed.push(`${f.originalname}: ${e.message || e}`);
        }
      }
    }
  } finally {
    drop(files);
  }
  res.status(201).json({ ...listing(null), failed });
});

// Copy a character's dance over as a move: { danceId }.
avatarsRouter.post('/moves/from-dance', requireAdult, (req, res) => {
  const d = db.prepare("SELECT * FROM dances WHERE id = ? AND status = 'ready'").get(Number(req.body?.danceId));
  if (!d) throw httpError(404, 'That dance is gone');
  const from = path.join(characterDir(d.character_id), 'dances', `${d.id}.glb`);
  if (!fs.existsSync(from)) throw httpError(404, 'That dance has no file');
  fs.mkdirSync(MOVES, { recursive: true });
  const id = Number(db.prepare("INSERT INTO avatar_moves (name, kind, type, sort) VALUES (?, 'dance', 'rig', (SELECT COALESCE(MAX(sort), 0) + 1 FROM avatar_moves))")
    .run(d.name).lastInsertRowid);
  fs.copyFileSync(from, moveFile({ id, type: 'rig' }));
  res.status(201).json(listing(null));
});

avatarsRouter.put('/moves/:id', requireAdult, (req, res) => {
  const m = moveRow(req.params.id);
  const name = req.body?.name != null ? text(req.body.name, 60) || m.name : m.name;
  const kind = KINDS.includes(req.body?.kind) ? req.body.kind : m.kind;
  db.prepare('UPDATE avatar_moves SET name = ?, kind = ? WHERE id = ?').run(name, kind, m.id);
  res.json(listing(null));
});

avatarsRouter.delete('/moves/:id', requireAdult, (req, res) => {
  const m = db.prepare('SELECT * FROM avatar_moves WHERE id = ?').get(Number(req.params.id));
  if (m) {
    db.prepare('DELETE FROM avatar_moves WHERE id = ?').run(m.id);
    fs.rmSync(moveFile(m), { force: true });
  }
  res.json(listing(null));
});

// Add an avatar: file 'vrm', optional name (else the VRM's own, else the file's).
avatarsRouter.post('/', requireAdult, upload.single('vrm'), (req, res) => {
  const f = req.file;
  if (!f) throw httpError(400, 'No .vrm file received');
  try {
    const own = vrmName(f.path);
    const name = text(req.body?.name, 40) || own || niceName(f.originalname);
    fs.mkdirSync(DIR, { recursive: true });
    const id = Number(db.prepare('INSERT INTO avatars (name, sort) VALUES (?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM avatars))').run(name.slice(0, 40)).lastInsertRowid);
    fs.copyFileSync(f.path, avatarFile(id));
  } finally {
    drop(f);
  }
  res.status(201).json(listing(null));
});

// A new file for an avatar (made again in VRoid): kids keep it.
avatarsRouter.post('/:id/file', requireAdult, upload.single('vrm'), (req, res) => {
  const f = req.file;
  if (!f) throw httpError(400, 'No .vrm file received');
  try {
    const a = avatarRow(req.params.id);
    vrmName(f.path);
    fs.copyFileSync(f.path, avatarFile(a.id));
    db.prepare('UPDATE avatars SET version = version + 1 WHERE id = ?').run(a.id);
  } finally {
    drop(f);
  }
  res.json(listing(null));
});

avatarsRouter.put('/:id', requireAdult, (req, res) => {
  const a = avatarRow(req.params.id);
  db.prepare('UPDATE avatars SET name = ? WHERE id = ?').run(text(req.body?.name, 40) || a.name, a.id);
  res.json(listing(null));
});

avatarsRouter.delete('/:id', requireAdult, (req, res) => {
  const a = db.prepare('SELECT * FROM avatars WHERE id = ?').get(Number(req.params.id));
  if (a) {
    db.prepare('DELETE FROM avatars WHERE id = ?').run(a.id);
    fs.rmSync(avatarFile(a.id), { force: true });
  }
  res.json(listing(null));
});
