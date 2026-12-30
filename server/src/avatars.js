import express from 'express';
import multer from 'multer';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import { db, getSettings } from './db.js';
import { creditsOf } from './credits.js';
import { httpError, requireAdult } from './auth.js';
import { DATA_DIR, TMP_DIR } from './config.js';
import { processMotion, glbAnimations, niceName, cleanObjectName, characterDir } from './assets.js';
import { readZip } from './zip.js';
import { logEvent } from './log.js';
import { markNew } from './news.js';

// Avatars: each kid's own character, a VRM model made in VRoid Studio
// (grown-ups add them in Kids Setup -> Avatars; kids pick one on their Avatar
// screen). Moves are animations any avatar can do, whatever its shape: the
// app fits them to the avatar's bones. A move is a Mixamo-style animation
// (.fbx or .glb, saved as just the bones and one animation, like dances) or
// a VRM Animation (.vrma, kept as it is). Kinds: idle (how it stands about),
// action (now and then, or when tapped) and dance (the Dance button).
//
// An avatar can come with a parts set: a zip of its parts folder from the
// avatar design work (parts.json + pictures, see README), so kids can make
// it their own: colors (tints on named materials), eye and eyebrow styles
// (pictures swapped on a material) and a resting face (face shapes held).
// Each kid's look is kept per avatar. Grown-ups can rename the choices,
// pick the starting ones, hide pieces and have the app take the preview
// pictures (the parts viewer); those changes are kept apart from the parts
// set (parts_edits), so a new parts zip keeps them.
//
// A kid can keep avatars as presets: an avatar in a look, with a name and a
// picture the app took of it, to put on again later (avatar_presets).
//
// Files: data/avatars/<id>.vrm, data/avatars/parts/<id>/…,
// data/avatars/presets/<id>.webp (a preset's picture),
// data/avatars/pictures/<id>/<slot>--<option>-<time>.png (pictures the app
// took) and data/avatars/moves/<id>.glb|.vrma. URLs carry ?v=<version> so a
// replaced file gets a new URL.

const DIR = path.join(DATA_DIR, 'avatars');
const MOVES = path.join(DIR, 'moves');
const PARTS = path.join(DIR, 'parts');
const PICTURES = path.join(DIR, 'pictures');
const PRESETS = path.join(DIR, 'presets');
const MAX_PRESETS = 30; // a kid's
const APP_PICTURES = 'app-pictures/'; // where a taken picture's path starts in the parts set
const KINDS = ['idle', 'action', 'dance'];
const avatarFile = (id) => path.join(DIR, `${id}.vrm`);
const moveFile = (m) => path.join(MOVES, `${m.id}.${m.type === 'vrma' ? 'vrma' : 'glb'}`);

fs.mkdirSync(TMP_DIR, { recursive: true });
const upload = multer({
  dest: TMP_DIR,
  limits: { fileSize: 300 * 1024 * 1024, files: 60 },
  fileFilter: (req, file, cb) => cb(null, (file.fieldname === 'vrm' ? /\.vrm$/i : file.fieldname === 'parts' ? /\.zip$/i
    : file.fieldname === 'picture' ? /\.png$/i : /\.(glb|fbx|vrma)$/i).test(file.originalname))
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

// Versions are the time a file was saved (ms): ids are used again after a
// delete, and a new avatar must never get an old one's cached file.
const now = () => Date.now();
const toAvatar = (a) => ({ id: a.id, name: a.name, version: a.version, parts: partsOf(a), partsVersion: a.parts_version });
const toMove = (m) => ({ id: m.id, name: m.name, kind: m.kind, type: m.type, version: m.version || m.id });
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

// For a kid: their looks, the pieces they own ({ <avatar>: { <slot>:
// [options] } }) and their credits.
function listing(kidId) {
  const avatars = allAvatars();
  const looks = {};
  const owned = {};
  let credits = null;
  if (kidId != null) {
    for (const r of db.prepare('SELECT avatar_id, look FROM avatar_looks WHERE profile_id = ?').all(kidId)) looks[r.avatar_id] = JSON.parse(r.look);
    for (const r of db.prepare('SELECT avatar_id, slot, option FROM avatar_owned WHERE profile_id = ?').all(kidId)) ((owned[r.avatar_id] ??= {})[r.slot] ??= []).push(r.option);
    // Owning one look of a samePrice set (the flame sword) is owning them all.
    for (const a of avatars) {
      const parts = owned[a.id] && partsOf(a);
      for (const s of parts?.slots || []) {
        const have = owned[a.id][s.id];
        for (const o of have ? s.options : []) if (!have.includes(o.id) && samePriceIds(parts, s, o).some((id) => have.includes(id))) have.push(o.id);
      }
    }
    credits = creditsOf(kidId);
  }
  const chosen = chosenFor(kidId, avatars);
  return {
    avatars: avatars.map(toAvatar), moves: allMoves().map(toMove), chosen, looks, owned, credits, makeItMine: getSettings().makeItMine,
    ...(kidId != null ? presetsFor(kidId, avatars.find((a) => a.id === chosen), looks[chosen]) : {})
  };
}

// A kid's presets, and which of them they're wearing now (preset: its id,
// or null when their avatar isn't one they kept).
function presetsFor(kidId, avatar, look) {
  const rows = db.prepare('SELECT * FROM avatar_presets WHERE profile_id = ? ORDER BY id').all(kidId);
  const parts = avatar && rows.length ? partsOf(avatar) : null;
  const now = avatar && wholeLook(parts, look);
  return {
    presets: rows.map((r) => ({ id: r.id, name: r.name, avatarId: r.avatar_id, picture: r.picture ? `/api/avatars/presets/${r.id}/picture?v=${r.picture}` : null })),
    preset: rows.find((r) => r.avatar_id === avatar?.id && wholeLook(parts, JSON.parse(r.look)) === now)?.id ?? null
  };
}

// A look with everything not picked filled in, as text, to compare looks.
function wholeLook(parts, look) {
  const { colors, slots } = cleanLook(parts, look);
  for (const c of parts?.colors || []) if (!c.byOption) colors[c.id] ??= c.default;
  for (const s of parts?.slots || []) slots[s.id] ??= s.default;
  const sorted = (o) => Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1));
  return JSON.stringify([sorted(colors), sorted(slots)]);
}

// What could be new to a kid here (see news.js): the avatars, the moves with
// a button, and their own avatar's pieces ('<avatar>/<slot>/<option>') while
// they can change it.
export function kidAvatarThings(kidId) {
  const avatars = allAvatars();
  const mine = avatars.find((a) => a.id === chosenFor(kidId, avatars));
  const parts = mine && getSettings().makeItMine ? partsOf(mine) : null;
  return {
    avatars: avatars.map((a) => String(a.id)),
    moves: allMoves().filter((m) => m.kind !== 'idle').map((m) => String(m.id)),
    pieces: (parts?.slots || []).flatMap((s) => s.options.filter((o) => !o.hidden).map((o) => `${mine.id}/${s.id}/${o.id}`))
  };
}

// Whether a kid has a piece: it's free (no price, or the starting choice)
// or they own it (or another look of its samePrice set).
function hasPiece(kidId, avatarId, parts, slot, o) {
  if (!o.price) return true;
  const ids = samePriceIds(parts, slot, o);
  return !!db.prepare(`SELECT 1 FROM avatar_owned WHERE profile_id = ? AND avatar_id = ? AND slot = ? AND option IN (${ids.map(() => '?').join(',')})`).get(kidId, avatarId, slot.id, ...ids);
}
const num = (n) => Number(n || 0).toLocaleString('en-US');

// ---------- parts sets ----------

const HEX = /^#[0-9a-f]{6}$/i;
const ID = /^[a-z0-9][a-z0-9_-]{0,39}$/i;
// The grown-up's color rows (settings.avatarColors) a color can use.
export const AVATAR_PALETTES = ['eye', 'hair', 'clothing'];
// How a piece takes color (the parts viewer): from its row, its own
// swatches, or none (always as it's painted).
const COLOR_MODES = ['palette', 'own', 'none'];
const PICTURE = /\.(png|jpe?g|webp)$/i;
// A move file in a parts set (an option's own moves: the flame sword's run).
const MOVE_FILE = /\.vrma$/i;

// parts.json checked and cut down to what the app uses. files: the paths in
// the zip (relative to parts.json). Throws a 400 saying what's wrong.
function cleanParts(raw, files) {
  const bad = (what) => httpError(400, `parts.json: ${what}`);
  if (raw?.format !== 'family-track-avatar-parts') throw bad('not a Family Track parts set (format)');
  const label = (v, fallback) => text(v, 40) || fallback;
  const pic = (p, where) => {
    if (p == null) return undefined;
    const clean = String(p).replace(/\\/g, '/').replace(/^\.\//, '');
    if (!PICTURE.test(clean) || clean.split('/').includes('..') || !files.has(clean)) throw bad(`${where}: picture ${p} isn’t in the zip`);
    return clean;
  };
  const moveFile = (p, where) => {
    const clean = String(p).replace(/\\/g, '/').replace(/^\.\//, '');
    if (!MOVE_FILE.test(clean) || clean.split('/').includes('..') || !files.has(clean)) throw bad(`${where}: move ${p} isn’t in the zip (a .vrma file)`);
    return clean;
  };
  // moves: what the avatar does while an option shows. { <move>: false }
  // = that built-in action doesn't play; { <move>: "<file>" } = the file
  // plays in its place (same button); { <new id>: { file, label } } = an
  // extra action while it shows.
  const movesOf = (m, where) => {
    const out = {};
    for (const [k, v] of Object.entries(m && typeof m === 'object' && !Array.isArray(m) ? m : {}).slice(0, 20)) {
      if (!ID.test(k)) throw bad(`${where}: move ${k} needs an id (letters, numbers, - or _)`);
      if (v === false) out[k] = false;
      else if (typeof v === 'string') out[k] = moveFile(v, `${where}/${k}`);
      else if (v && typeof v === 'object') out[k] = { file: moveFile(v.file, `${where}/${k}`), label: label(v.label, k) };
      else throw bad(`${where}: move ${k} must be false, a file or { file, label }`);
    }
    return Object.keys(out).length ? out : undefined;
  };
  // swaps: { <slot>: { <option>: <other option> } }: while this option
  // shows, that slot shows the other option (the kid's choice is kept).
  const swapsOf = (w) => {
    const out = {};
    for (const [slot, map] of Object.entries(w && typeof w === 'object' ? w : {}).slice(0, 10)) {
      if (!ID.test(slot) || !map || typeof map !== 'object') continue;
      const m = {};
      for (const [a, b] of Object.entries(map).slice(0, 20)) if (ID.test(a) && ID.test(String(b)) && a !== String(b)) m[a] = String(b);
      if (Object.keys(m).length) out[slot] = m;
    }
    return Object.keys(out).length ? out : undefined;
  };
  // previewWith: other choices worn in a picture ({ top: 'crop-top' }).
  const withChoices = (w) => {
    const out = {};
    for (const [k, v] of Object.entries(w && typeof w === 'object' ? w : {}).slice(0, 20)) {
      if (ID.test(k) && ID.test(String(v))) out[k] = String(v);
    }
    return Object.keys(out).length ? out : undefined;
  };
  // armLimit: moves that would put an arm through a piece fixed on the
  // shoulders (a chest armor's shoulder boxes) don't play while it's worn.
  // Per side, in meters in the shoulder bone's space: an elbow or wrist
  // higher than maxY (unless further forward than unlessZ), or an elbow
  // higher than elbowMaxY, is in the way.
  const armLimit = (a) => {
    const out = {};
    for (const side of ['leftShoulder', 'rightShoulder']) {
      const limit = {};
      for (const k of ['maxY', 'unlessZ', 'elbowMaxY']) {
        const v = a?.[side]?.[k];
        if (typeof v === 'number' && Number.isFinite(v)) limit[k] = Math.min(5, Math.max(-5, v));
      }
      if ('maxY' in limit || 'elbowMaxY' in limit) out[side] = limit;
    }
    return Object.keys(out).length ? out : undefined;
  };
  const seen = new Set();
  const uniqueId = (id, where) => {
    if (!ID.test(String(id || ''))) throw bad(`${where}: needs an id (letters, numbers, - or _)`);
    if (seen.has(`${where}:${id}`)) throw bad(`${where}: ${id} is there twice`);
    seen.add(`${where}:${id}`);
    return String(id);
  };
  // materials, default and swatches: a whole color, or one piece's in a tab color.
  const tint = (c, where) => {
    const swatches = (Array.isArray(c?.swatches) ? c.swatches : []).filter((x) => HEX.test(x)).map((x) => x.toLowerCase()).slice(0, 30);
    const materials = (Array.isArray(c?.materials) ? c.materials : []).map((m) => text(m, 100)).filter(Boolean).slice(0, 20);
    if (!materials.length) throw bad(`${where} lists no materials`);
    const def = HEX.test(c.default || '') ? c.default.toLowerCase() : swatches[0] || '#ffffff';
    return { materials, default: def, swatches: swatches.length ? swatches : [def] };
  };
  const colors = (Array.isArray(raw.colors) ? raw.colors : []).slice(0, 20).map((c) => {
    const id = uniqueId(c.id, 'colors');
    // palette: the grown-up's row of colors it uses (eye, hair, clothing).
    const palette = AVATAR_PALETTES.includes(c.palette) ? { palette: c.palette } : {};
    // A tab color: one color for a slot (the top's color, whichever top is
    // worn), each piece with its own materials, default (as it's painted)
    // and swatches. A piece not listed has no color.
    if (c.slot != null || c.byOption != null) {
      if (!ID.test(String(c.slot || ''))) throw bad(`color ${id}: slot needs a slot id`);
      const byOption = {};
      for (const [opt, e] of Object.entries(c.byOption && typeof c.byOption === 'object' ? c.byOption : {}).slice(0, 60)) {
        if (!ID.test(opt)) throw bad(`color ${id}: ${opt} isn’t an option id`);
        byOption[opt] = { ...tint(e, `color ${id}/${opt}`), ...(e.locked ? { locked: true } : {}) };
      }
      if (!Object.keys(byOption).length) throw bad(`color ${id} lists no pieces (byOption)`);
      return { id, label: label(c.label, id), slot: String(c.slot), ...palette, byOption };
    }
    // onlyWith: a piece of clothing's color, picked only while that piece is worn.
    const w = c.onlyWith;
    const onlyWith = ID.test(String(w?.slot || '')) && ID.test(String(w?.option || '')) ? { slot: String(w.slot), option: String(w.option) } : undefined;
    return { id, label: label(c.label, id), ...tint(c, `color ${id}`), ...palette, ...(onlyWith ? { onlyWith } : {}) };
  });
  const slots = (Array.isArray(raw.slots) ? raw.slots : []).slice(0, 20).map((s) => {
    const id = uniqueId(s.id, 'slots');
    if (!['texture', 'restingFace', 'show'].includes(s.kind)) throw bad(`slot ${id}: kind must be texture, restingFace or show`);
    const material = s.kind === 'texture' ? text(s.material, 100) : undefined;
    if (s.kind === 'texture' && !material) throw bad(`slot ${id} names no material`);
    const options = (Array.isArray(s.options) ? s.options : []).slice(0, 60).map((o) => {
      const oid = uniqueId(o.id, `slot ${id}`);
      const opt = { id: oid, label: label(o.label, oid), thumb: pic(o.thumb, `${id}/${oid} thumb`) };
      if (s.kind === 'texture') {
        opt.texture = pic(o.texture, `${id}/${oid}`);
        if (!opt.texture) throw bad(`${id}/${oid} has no texture`);
      } else if (s.kind === 'show') {
        // A part of the avatar (a hairstyle) shown while the others hide.
        // No node: this option shows none of them. nodes: several parts
        // shown together (node is the first of them); a part two options
        // name stays on when switching between them.
        const nodes = [...new Set([o.node, ...(Array.isArray(o.nodes) ? o.nodes : [])].map((n) => text(n, 100)).filter(Boolean))].slice(0, 20);
        if (nodes.length) opt.node = nodes[0];
        if (nodes.length > 1) opt.nodes = nodes;
        const limit = armLimit(o.armLimit);
        if (limit) opt.armLimit = limit;
        const w = withChoices(o.previewWith);
        if (w) opt.previewWith = w;
        // Spring bone collider groups that only push while this option is
        // picked (the hoodie's hood, which the braid lies on).
        const groups = (Array.isArray(o.colliderGroups) ? o.colliderGroups : []).map((g) => text(g, 100)).filter(Boolean).slice(0, 20);
        if (groups.length) opt.colliderGroups = [...new Set(groups)];
        // hides: slots this piece takes off while worn (the Minecraft chest
        // hides the top); picking something in one of them takes it off.
        const hides = [...new Set((Array.isArray(o.hides) ? o.hides : []).map(String).filter((h) => ID.test(h) && h !== id))].slice(0, 10);
        if (hides.length) opt.hides = hides;
        // finish: this option is one look of a finish set (copper of the
        // Minecraft armor); its id is the finish's id.
        if (o.finish != null) opt.finish = String(o.finish);
        const swaps = swapsOf(o.swaps);
        if (swaps) opt.swaps = swaps;
        const moves = movesOf(o.moves, `${id}/${oid}`);
        if (moves) opt.moves = moves;
        // loop: a move file played over and over while this option shows
        // (the wings' flutter); only its expressions are used.
        if (o.loop != null) opt.loop = moveFile(o.loop, `${id}/${oid} loop`);
      } else {
        opt.restingFace = {};
        for (const [n, w] of Object.entries(o.restingFace || {}).slice(0, 20)) {
          if (/^[\w.-]{1,64}$/.test(n) && Number.isFinite(Number(w))) opt.restingFace[n] = Math.min(1, Math.max(0, Number(w)));
        }
      }
      return opt;
    });
    if (!options.length) throw bad(`slot ${id} has no options`);
    const def = options.some((o) => o.id === s.default) ? s.default : options[0].id;
    // preview: the color that goes with this slot (eye style + eye color).
    const preview = ID.test(String(s.preview || '')) ? String(s.preview) : undefined;
    // focus: what the creator shows on this slot's tab, 'face' (close) or 'body'.
    const focus = ['face', 'body'].includes(s.focus) ? s.focus : undefined;
    // previewWith: other choices worn in this slot's pictures ({ top:
    // 'crop-top' }, so the hoodie doesn't hide the bottoms); an option's own
    // previewWith goes on top of it for that option's picture.
    const previewWith = withChoices(s.previewWith);
    return { id, label: label(s.label, id), kind: s.kind, ...(material ? { material } : {}), ...(preview ? { preview } : {}), ...(focus ? { focus } : {}),
      ...(previewWith ? { previewWith } : {}), default: def, options };
  });
  // finishes: sets of looks one piece comes in (the Minecraft armor in
  // diamond, copper, iron and gold), shown to kids as one piece with a row of
  // swatches. Each look is an option of its own (its own price) that names
  // the set (finish) and has the look's id.
  const finishes = (Array.isArray(raw.finishes) ? raw.finishes : []).slice(0, 10).map((f) => {
    const id = uniqueId(f.id, 'finishes');
    const options = (Array.isArray(f.options) ? f.options : []).slice(0, 20).map((x) => ({
      id: uniqueId(x.id, `finish ${id}`), label: label(x.label, String(x.id)), swatch: HEX.test(x.swatch || '') ? x.swatch.toLowerCase() : '#cccccc'
    }));
    if (!options.length) throw bad(`finish ${id} has no options`);
    // row: the word in front of its buttons, which are words, not color
    // dots (the flame sword: "Where": In hand / At hip). samePrice: one
    // price for the set, and buying one look buys them all.
    const row = text(f.row, 20);
    return { id, label: label(f.label, id), ...(row ? { row } : {}), ...(f.samePrice === true ? { samePrice: true } : {}), options };
  });
  for (const s of slots) {
    for (const o of s.options) {
      for (const h of o.hides || []) if (!slots.some((x) => x.id === h)) throw bad(`${s.id}/${o.id} hides ${h}, and there's no slot ${h}`);
      for (const [slot, map] of Object.entries(o.swaps || {})) {
        const t = slots.find((x) => x.id === slot);
        if (!t || t === s) throw bad(`${s.id}/${o.id} swaps in ${slot}, and there's no other slot ${slot}`);
        for (const [a, b] of Object.entries(map)) {
          if (!t.options.some((x) => x.id === a) || !t.options.some((x) => x.id === b)) throw bad(`${s.id}/${o.id} swaps ${slot}/${a} for ${slot}/${b}: slot ${slot} has no option ${t.options.some((x) => x.id === a) ? b : a}`);
        }
      }
      if (o.finish == null) continue;
      const f = finishes.find((x) => x.id === o.finish);
      if (!f) throw bad(`${s.id}/${o.id}: there's no finish ${o.finish}`);
      if (!f.options.some((x) => x.id === o.id)) throw bad(`${s.id}/${o.id}: finish ${f.id} has no look ${o.id} (the option's id is the look's)`);
      if (colors.some((c) => c.byOption?.[o.id] && c.slot === s.id)) throw bad(`${s.id}/${o.id} is a finish and in a tab color: a finish has no color`);
    }
  }
  for (const c of colors) {
    const s = c.onlyWith && slots.find((x) => x.id === c.onlyWith.slot);
    if (c.onlyWith && !s?.options.some((o) => o.id === c.onlyWith.option)) throw bad(`color ${c.id}: onlyWith names no slot option ${c.onlyWith.slot}/${c.onlyWith.option}`);
    if (c.byOption) {
      const t = slots.find((x) => x.id === c.slot);
      if (!t) throw bad(`color ${c.id}: there's no slot ${c.slot}`);
      if (colors.some((x) => x !== c && x.slot === c.slot)) throw bad(`slot ${c.slot} has two tab colors`);
      for (const opt of Object.keys(c.byOption)) if (!t.options.some((o) => o.id === opt)) throw bad(`color ${c.id}: slot ${c.slot} has no option ${opt}`);
    }
  }
  if (!colors.length && !slots.length) throw bad('no colors or slots');
  return { base: { id: text(raw.base?.id, 40) || null, label: text(raw.base?.label, 40) || null }, colors, slots, ...(finishes.length ? { finishes } : {}) };
}

// The move files an option names (its moves and its loop).
const movesFiles = (o) => [...Object.values(o.moves || {}).map((v) => (typeof v === 'string' ? v : v?.file)), o.loop].filter(Boolean);

// The options of a slot that cost one price together with o (a finish set
// with samePrice: the flame sword in the hand and at the hip), o included.
function samePriceIds(parts, slot, o) {
  const set = o.finish && parts.finishes?.find((f) => f.id === o.finish);
  return set?.samePrice ? slot.options.filter((x) => x.finish === set.id).map((x) => x.id) : [o.id];
}

// What kids call a piece: a samePrice set's name (the Flame sword), else its own.
function pieceName(parts, o) {
  const set = o.finish && parts.finishes?.find((f) => f.id === o.finish);
  return set?.samePrice ? set.label : o.label;
}

// Every material a color tints (a tab color: all its pieces').
const colorMaterials = (c) => c.materials || Object.values(c.byOption || {}).flatMap((e) => e.materials);

// Material and node names the parts set uses that the avatar's file doesn't have.
function missingMaterials(avatarId, parts) {
  const gltf = glbJson(avatarFile(avatarId)) || {};
  const springs = gltf.extensions?.VRMC_springBone?.colliderGroups || [];
  const have = new Set([...(gltf.materials || []), ...(gltf.nodes || []), ...springs].map((m) => m.name));
  const want = [...parts.colors.flatMap(colorMaterials), ...parts.slots.filter((s) => s.material).map((s) => s.material),
    ...parts.slots.flatMap((s) => s.options.flatMap((o) => [o.node, ...(o.nodes || []), ...(o.colliderGroups || [])]).filter(Boolean))];
  return [...new Set(want.filter((m) => !have.has(m)))];
}

// Unpacks a parts zip for an avatar: parts.json may sit at the top or in
// one folder. Replaces any parts set it had. Returns warnings.
function saveParts(avatarId, zipFile) {
  let entries;
  try {
    entries = readZip(zipFile);
  } catch (e) {
    throw httpError(400, e.message);
  }
  const json = entries.filter((e) => /(^|\/)parts\.json$/i.test(e.name)).sort((a, b) => a.name.length - b.name.length)[0];
  if (!json) throw httpError(400, 'No parts.json in the zip');
  const root = json.name.slice(0, json.name.length - 'parts.json'.length);
  const files = new Map();
  for (const e of entries) {
    if (!e.name.startsWith(root) || e.name === json.name) continue;
    const rel = e.name.slice(root.length);
    if ((PICTURE.test(rel) || MOVE_FILE.test(rel)) && !rel.split('/').includes('..') && !rel.startsWith('/') && !/(^|\/)(__MACOSX|\.)/.test(rel)) files.set(rel, e.data);
  }
  let raw;
  try {
    raw = JSON.parse(json.data.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw httpError(400, 'parts.json isn’t valid JSON');
  }
  const parts = cleanParts(raw, new Set(files.keys()));
  const used = new Set(parts.slots.flatMap((s) => s.options.flatMap((o) => [o.thumb, o.texture, ...movesFiles(o)])).filter(Boolean));
  const dir = path.join(PARTS, String(avatarId));
  const tmp = `${dir}.new-${Date.now()}`;
  for (const rel of used) {
    fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
    fs.writeFileSync(path.join(tmp, rel), files.get(rel));
  }
  fs.mkdirSync(tmp, { recursive: true });
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(tmp, dir);
  const before = avatarRow(avatarId).parts;
  db.prepare('UPDATE avatars SET parts = ?, parts_version = MAX(parts_version + 1, ?) WHERE id = ?').run(JSON.stringify(parts), now(), avatarId);
  // New to the kids: the pieces it didn't have before (its first parts set:
  // the avatar itself, not every piece of it).
  if (before) {
    const had = new Set(JSON.parse(before).slots.flatMap((s) => s.options.map((o) => `${s.id}/${o.id}`)));
    markNew('piece', parts.slots.flatMap((s) => s.options.map((o) => `${s.id}/${o.id}`)).filter((k) => !had.has(k)).map((k) => `${avatarId}/${k}`));
  } else markNew('avatar', avatarId);
  const missing = missingMaterials(avatarId, parts);
  return [...leftOut(raw), ...(missing.length ? [`This avatar has no part named ${missing.join(', ')}: those choices won’t change anything.`] : [])];
}

// What cleanParts had to leave out because a list was too long, named so
// nothing goes missing without the grown-up knowing.
function leftOut(raw) {
  const list = (a) => (Array.isArray(a) ? a : []);
  const names = (a) => a.map((x) => String(x?.label || x?.id || '?')).join(', ');
  const out = [];
  const colors = list(raw.colors);
  if (colors.length > 20) out.push(`Only 20 colors fit, and this parts list has ${colors.length}. Left out: ${names(colors.slice(20))}.`);
  const slots = list(raw.slots);
  if (slots.length > 20) out.push(`Only 20 tabs fit, and this parts list has ${slots.length}. Left out: ${names(slots.slice(20))}.`);
  for (const s of slots.slice(0, 20)) {
    const options = list(s?.options);
    if (options.length > 60) out.push(`Only 60 choices fit on ${s.label || s.id}. Left out: ${names(options.slice(60))}.`);
  }
  return out;
}

// A kid's look checked against the parts set: only real colors and choices.
function cleanLook(parts, look) {
  const colors = {};
  const slots = {};
  for (const c of parts?.colors || []) {
    const v = look?.colors?.[c.id];
    if (HEX.test(v || '')) colors[c.id] = v.toLowerCase();
  }
  for (const s of parts?.slots || []) {
    const v = look?.slots?.[s.id];
    if (s.options.some((o) => o.id === v && !o.hidden)) slots[s.id] = v;
  }
  return { colors, slots };
}

// ---------- a grown-up's changes to a parts set ----------
// parts_edits: { colors: { <id>: { label, colorMode } }, slots: { <id>: {
// label, default } }, options: { <slot>: { <option>: { label, hidden,
// picture, price, colorMode } } } }. colorMode: 'own' or 'none' (a piece,
// as it's painted); none set: its row ('palette'), or none if the parts set
// starts it locked.

const editsOf = (a) => (a.parts_edits ? JSON.parse(a.parts_edits) : {});

// The parts set with a grown-up's changes on: new names (fileLabel keeps the
// parts set's own), starting choices, hidden: true on hidden pieces, the
// pictures the app took as thumbs, and prices in credits (none: free).
function withEdits(parts, edits, rows = getSettings().avatarColors, finishNames = getSettings().avatarFinishNames) {
  const named = (x, e) => (e?.label ? { ...x, label: e.label, fileLabel: x.label } : x);
  // The swatches kids pick from: the grown-up's row (if the color names one
  // and the row has colors), else its own. ownSwatches: for the parts viewer.
  const swatchesFor = (x, palette, mode) => {
    const row = palette && mode === 'palette' ? rows?.[palette] || [] : [];
    return { swatches: row.length ? row : x.swatches, ownSwatches: x.swatches, colorMode: mode };
  };
  return {
    ...parts,
    // The finishes' names the grown-up gave them (Avatars page), in every
    // avatar; _name is the set's own (no option id starts with _).
    ...(parts.finishes ? { finishes: parts.finishes.map((f) => ({ ...named(f, { label: finishNames?.[f.id]?._name }), options: f.options.map((x) => named(x, { label: finishNames?.[f.id]?.[x.id] })) })) } : {}),
    colors: parts.colors.map((c) => {
      const ce = edits.colors?.[c.id];
      if (!c.byOption) return { ...named(c, ce), ...swatchesFor(c, c.palette, ce?.colorMode === 'own' ? 'own' : 'palette') };
      const byOption = {};
      for (const [opt, e] of Object.entries(c.byOption)) {
        const set = edits.options?.[c.slot]?.[opt]?.colorMode;
        const mode = COLOR_MODES.includes(set) ? set : e.locked ? 'none' : 'palette';
        const { locked, ...rest } = e;
        byOption[opt] = { ...rest, ...swatchesFor(e, c.palette, mode), ...(mode === 'none' ? { locked: true } : {}) };
      }
      return { ...named(c, ce), byOption };
    }),
    slots: parts.slots.map((s) => {
      const se = edits.slots?.[s.id];
      let options = s.options.map((o) => {
        const oe = edits.options?.[s.id]?.[o.id];
        const x = named(o, oe);
        return { ...x, ...(oe?.picture ? { thumb: APP_PICTURES + oe.picture } : {}), ...(oe?.hidden ? { hidden: true } : {}), ...(oe?.price > 0 ? { price: oe.price } : {}) };
      });
      // A parts set changed under the edits could leave nothing to pick.
      if (options.every((o) => o.hidden)) options = options.map(({ hidden, ...o }) => o);
      const usable = (id) => options.some((o) => o.id === id && !o.hidden);
      const def = [se?.default, s.default].find(usable) ?? options.find((o) => !o.hidden).id;
      // A samePrice set (the flame sword) costs what its first priced look does.
      for (const f of parts.finishes || []) {
        if (!f.samePrice) continue;
        const p = options.find((o) => o.finish === f.id && o.price)?.price;
        options = options.map((o) => (o.finish === f.id ? (p ? { ...o, price: p } : (({ price, ...x }) => x)(o)) : o));
      }
      // The starting choice is always free: every kid has it (and with it its samePrice set).
      const freeIds = samePriceIds({ finishes: parts.finishes }, { options }, options.find((o) => o.id === def));
      options = options.map(({ price, ...o }) => (price && !freeIds.includes(o.id) ? { ...o, price } : o));
      return { ...named(s, se), default: def, options };
    })
  };
}

function partsOf(a) {
  return a.parts ? withEdits(JSON.parse(a.parts), editsOf(a)) : null;
}

// Drops empty objects, so the edits only hold real changes.
function prune(x) {
  if (!x || typeof x !== 'object') return x;
  for (const k of Object.keys(x)) {
    const v = prune(x[k]);
    if (v === undefined || v === false || v === '' || (typeof v === 'object' && !Object.keys(v).length)) delete x[k];
    else x[k] = v;
  }
  return x;
}

function saveEdits(id, edits) {
  db.prepare('UPDATE avatars SET parts_edits = ? WHERE id = ?').run(Object.keys(prune(edits)).length ? JSON.stringify(edits) : null, id);
}

const slotOf = (parts, id) => parts.slots.find((s) => s.id === id) || (() => { throw httpError(404, 'That group isn’t in the parts set'); })();
const optionOf = (slot, id) => slot.options.find((o) => o.id === id) || (() => { throw httpError(404, 'That piece isn’t in the parts set'); })();
const at = (obj, ...keys) => keys.reduce((o, k) => (o[k] ||= {}), obj);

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
avatarsRouter.get('/:id/parts/*file', (req, res) => {
  const a = avatarRow(req.params.id);
  const rel = [].concat(req.params.file).join('/');
  if (!(PICTURE.test(rel) || MOVE_FILE.test(rel)) || rel.split('/').some((x) => x === '..' || !x)) throw httpError(404, 'File not found');
  const taken = rel.startsWith(APP_PICTURES) ? rel.slice(APP_PICTURES.length) : null;
  if (taken?.includes('/')) throw httpError(404, 'File not found');
  const file = taken ? path.join(PICTURES, String(a.id), taken) : path.join(PARTS, String(a.id), rel);
  res.set('Cache-Control', 'private, max-age=31536000, immutable');
  if (!fs.existsSync(file)) throw httpError(404, 'File not found');
  if (MOVE_FILE.test(rel)) res.type('model/gltf-binary');
  res.sendFile(file);
});

// A kid's look for an avatar: { avatarId, look: { colors, slots } }.
avatarsRouter.put('/kid/:kid/look', (req, res) => {
  const kid = kidRow(req.params.kid);
  if (!req.account.is_parent && req.account.id !== kid.id) throw httpError(403, "That's someone else's");
  if (!req.account.is_parent && !getSettings().makeItMine) throw httpError(403, 'Not yet: ask a grown-up');
  const a = avatarRow(req.body?.avatarId);
  if (!a.parts) throw httpError(400, 'This avatar has no parts to choose from');
  const parts = partsOf(a);
  const look = cleanLook(parts, req.body?.look);
  const worn = parts.slots.map((s) => [s, s.options.find((o) => o.id === look.slots[s.id])]).filter(([, o]) => o);
  if (!req.account.is_parent) {
    const locked = worn.find(([s, o]) => !hasPiece(kid.id, a.id, parts, s, o));
    if (locked) throw httpError(400, `Buy the ${pieceName(parts, locked[1])} first (${num(locked[1].price)} credits), or pick another one`);
  }
  db.transaction(() => {
    db.prepare(`INSERT INTO avatar_looks (profile_id, avatar_id, look) VALUES (?, ?, ?)
      ON CONFLICT (profile_id, avatar_id) DO UPDATE SET look = excluded.look`).run(kid.id, a.id, JSON.stringify(look));
    // What they wear is theirs: a free piece stays theirs if a price is set later.
    for (const [s, o] of worn) db.prepare('INSERT OR IGNORE INTO avatar_owned (profile_id, avatar_id, slot, option) VALUES (?, ?, ?, ?)').run(kid.id, a.id, s.id, o.id);
  })();
  logEvent('avatar look saved', { kid: kid.id, avatar: a.id, wearing: worn.map(([s, o]) => `${s.id}/${o.id}`).join(',') }, req);
  res.json(listing(kid.id));
});

// A kid buys a piece of an avatar with their credits: { avatarId, slot,
// option }. It stays theirs (for that avatar); they still Save to wear it.
avatarsRouter.post('/kid/:kid/buy', (req, res) => {
  const kid = kidRow(req.params.kid);
  if (!req.account.is_parent && req.account.id !== kid.id) throw httpError(403, "That's someone else's");
  if (!req.account.is_parent && !getSettings().makeItMine) throw httpError(403, 'Not yet: ask a grown-up');
  const a = avatarRow(req.body?.avatarId);
  const parts = partsOf(a);
  if (!parts) throw httpError(400, 'This avatar has no parts to choose from');
  const s = slotOf(parts, req.body?.slot);
  const o = s.options.find((x) => x.id === req.body?.option && !x.hidden);
  if (!o) throw httpError(404, 'That piece isn’t there');
  const name = pieceName(parts, o);
  db.transaction(() => {
    if (hasPiece(kid.id, a.id, parts, s, o)) throw httpError(400, `The ${name} is already yours`);
    const have = creditsOf(kid.id);
    if (have < o.price) throw httpError(400, `The ${name} is ${num(o.price)} credits and you have ${num(have)}: brush your teeth and do your daily list to earn more!`);
    // A samePrice set's other looks come with it (at no price of their own).
    for (const id of samePriceIds(parts, s, o)) {
      db.prepare('INSERT OR IGNORE INTO avatar_owned (profile_id, avatar_id, slot, option, price) VALUES (?, ?, ?, ?, ?)').run(kid.id, a.id, s.id, id, id === o.id ? o.price : 0);
    }
    db.prepare("INSERT INTO brush_credits (profile_id, amount, kind, note) VALUES (?, ?, 'avatar', ?)").run(kid.id, -o.price, `${name} for ${a.name}`);
  })();
  logEvent('credits', { kid: kid.id, amount: -o.price, kind: 'avatar', avatar: a.id, piece: `${s.id}/${o.id}`, total: creditsOf(kid.id) }, req);
  res.json(listing(kid.id));
});

// A kid picks their avatar (or a grown-up for them).
avatarsRouter.put('/kid/:kid', (req, res) => {
  const kid = kidRow(req.params.kid);
  if (!req.account.is_parent && req.account.id !== kid.id) throw httpError(403, "That's someone else's");
  const a = avatarRow(req.body?.avatarId);
  db.prepare('UPDATE profiles SET avatar_id = ? WHERE id = ?').run(a.id, kid.id);
  logEvent('avatar picked', { kid: kid.id, avatar: a.id }, req);
  res.json(listing(kid.id));
});

// ---------- presets ----------

// Whose presets: a kid's own, or a grown-up for them.
function presetKid(req) {
  const kid = kidRow(req.params.kid);
  if (!req.account.is_parent && req.account.id !== kid.id) throw httpError(403, "That's someone else's");
  if (!req.account.is_parent && !getSettings().makeItMine) throw httpError(403, 'Not yet: ask a grown-up');
  return kid;
}
const presetRow = (kid, id) => db.prepare('SELECT * FROM avatar_presets WHERE id = ? AND profile_id = ?').get(Number(id), kid.id)
  || (() => { throw httpError(404, 'That one is gone'); })();
const presetFile = (id) => path.join(PRESETS, `${id}.webp`);
const presetName = (v) => text(v, 30) || (() => { throw httpError(400, 'Give it a name'); })();
const presetNamed = (kid, name) => db.prepare('SELECT * FROM avatar_presets WHERE profile_id = ? AND name = ? COLLATE NOCASE').get(kid.id, name);

// A kid's account is going: so do their presets' pictures.
export function dropPresets(kidId) {
  for (const p of db.prepare('SELECT id FROM avatar_presets WHERE profile_id = ?').all(kidId)) fs.rmSync(presetFile(p.id), { force: true });
}

avatarsRouter.get('/presets/:id/picture', (req, res) => sendFile(res, presetFile(Number(req.params.id)), 'image/webp'));

// Keep the avatar as they're wearing it now: name, and 'picture' (a PNG the
// app took of it, optional). With replace, one of the same name is changed to
// this; without, that's a 409 (so the app can ask).
avatarsRouter.post('/kid/:kid/presets', upload.single('picture'), async (req, res) => {
  const f = req.file;
  try {
    const kid = presetKid(req);
    const name = presetName(req.body?.name);
    const avatarId = chosenFor(kid.id);
    if (avatarId == null) throw httpError(400, 'There’s no avatar to keep yet');
    const look = db.prepare('SELECT look FROM avatar_looks WHERE profile_id = ? AND avatar_id = ?').get(kid.id, avatarId)?.look || '{"colors":{},"slots":{}}';
    const same = presetNamed(kid, name);
    if (same && req.body?.replace !== '1') throw httpError(409, `You already have one called ${same.name}`);
    if (!same && db.prepare('SELECT COUNT(*) AS n FROM avatar_presets WHERE profile_id = ?').get(kid.id).n >= MAX_PRESETS) {
      throw httpError(400, `You have ${MAX_PRESETS} already: delete one first`);
    }
    // A picture that can't be read is left out: the preset matters more.
    const picture = f ? await sharp(f.path, { limitInputPixels: 20e6 }).resize(512, 512, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toBuffer().catch(() => null) : null;
    const version = picture ? now() : 0;
    const id = same?.id ?? Number(db.prepare('INSERT INTO avatar_presets (profile_id, avatar_id, name, look) VALUES (?, ?, ?, ?)').run(kid.id, avatarId, name, look).lastInsertRowid);
    fs.rmSync(presetFile(id), { force: true });
    if (picture) {
      fs.mkdirSync(PRESETS, { recursive: true });
      fs.writeFileSync(presetFile(id), picture);
    }
    db.prepare('UPDATE avatar_presets SET avatar_id = ?, name = ?, look = ?, picture = ? WHERE id = ?').run(avatarId, name, look, version, id);
    logEvent('avatar preset saved', { kid: kid.id, preset: id, avatar: avatarId, picture: !!picture }, req);
    res.status(201).json(listing(kid.id));
  } finally {
    drop(f);
  }
});

avatarsRouter.put('/kid/:kid/presets/:id', (req, res) => {
  const kid = presetKid(req);
  const p = presetRow(kid, req.params.id);
  const name = presetName(req.body?.name);
  const same = presetNamed(kid, name);
  if (same && same.id !== p.id) throw httpError(409, `You already have one called ${same.name}`);
  db.prepare('UPDATE avatar_presets SET name = ? WHERE id = ?').run(name, p.id);
  res.json(listing(kid.id));
});

avatarsRouter.delete('/kid/:kid/presets/:id', (req, res) => {
  const kid = presetKid(req);
  const p = presetRow(kid, req.params.id);
  db.prepare('DELETE FROM avatar_presets WHERE id = ?').run(p.id);
  fs.rmSync(presetFile(p.id), { force: true });
  res.json(listing(kid.id));
});

// Put a preset on: its avatar, in its look. A piece that isn't theirs any
// more (traded in) or that a grown-up hid goes back to the starting one;
// missing: the names of the ones that aren't theirs.
avatarsRouter.post('/kid/:kid/presets/:id/wear', (req, res) => {
  const kid = presetKid(req);
  const p = presetRow(kid, req.params.id);
  const a = avatarRow(p.avatar_id);
  const parts = partsOf(a);
  const look = cleanLook(parts, JSON.parse(p.look));
  const missing = [];
  for (const s of parts?.slots || []) {
    const o = s.options.find((x) => x.id === look.slots[s.id]);
    if (!o || req.account.is_parent || hasPiece(kid.id, a.id, parts, s, o)) continue;
    missing.push(pieceName(parts, o));
    delete look.slots[s.id];
  }
  db.transaction(() => {
    db.prepare('UPDATE profiles SET avatar_id = ? WHERE id = ?').run(a.id, kid.id);
    db.prepare(`INSERT INTO avatar_looks (profile_id, avatar_id, look) VALUES (?, ?, ?)
      ON CONFLICT (profile_id, avatar_id) DO UPDATE SET look = excluded.look`).run(kid.id, a.id, JSON.stringify(look));
  })();
  logEvent('avatar preset worn', { kid: kid.id, preset: p.id, avatar: a.id, missing: missing.length || undefined }, req);
  res.json({ ...listing(kid.id), missing });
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
  const add = db.prepare('INSERT INTO avatar_moves (name, kind, type, version, sort) VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM avatar_moves))');
  const failed = [];
  try {
    for (const f of files) {
      if (/\.vrma$/i.test(f.originalname)) {
        if (!glbJson(f.path)?.extensions?.VRMC_vrm_animation) { failed.push(`${f.originalname}: not a VRM Animation`); continue; }
        const name = niceName(f.originalname);
        const id = Number(add.run(name, guessKind(name), 'vrma', now()).lastInsertRowid);
        fs.copyFileSync(f.path, moveFile({ id, type: 'vrma' }));
        markNew('move', id);
        continue;
      }
      const names = /\.glb$/i.test(f.originalname) ? glbAnimations(f.path) : [];
      const list = names.length > 1 ? names.map((n, i) => ({ name: cleanObjectName(n, `Move ${i + 1}`), which: i })) : [{ name: niceName(f.originalname), which: 0 }];
      for (const { name, which } of list) {
        const id = Number(add.run(name, guessKind(name), 'rig', now()).lastInsertRowid);
        try {
          await processMotion(f.path, moveFile({ id, type: 'rig' }), which);
          markNew('move', id);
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
  const id = Number(db.prepare("INSERT INTO avatar_moves (name, kind, type, version, sort) VALUES (?, 'dance', 'rig', ?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM avatar_moves))")
    .run(d.name, now()).lastInsertRowid);
  fs.copyFileSync(from, moveFile({ id, type: 'rig' }));
  markNew('move', id);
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

// Add an avatar: file 'vrm', optional 'parts' (a zip of its parts set),
// optional name (else the VRM's own, else the file's).
avatarsRouter.post('/', requireAdult, upload.fields([{ name: 'vrm', maxCount: 1 }, { name: 'parts', maxCount: 1 }]), (req, res) => {
  const f = req.files?.vrm?.[0];
  const z = req.files?.parts?.[0];
  let warnings = [];
  try {
    if (!f) throw httpError(400, 'No .vrm file received');
    const own = vrmName(f.path);
    const name = text(req.body?.name, 40) || own || niceName(f.originalname);
    fs.mkdirSync(DIR, { recursive: true });
    const id = Number(db.prepare('INSERT INTO avatars (name, version, sort) VALUES (?, ?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM avatars))').run(name.slice(0, 40), now()).lastInsertRowid);
    fs.copyFileSync(f.path, avatarFile(id));
    markNew('avatar', id);
    if (z) {
      try {
        warnings = saveParts(id, z.path);
      } catch (e) {
        warnings = [`The avatar was added, but not its parts: ${e.message}`];
      }
    }
  } finally {
    drop(f);
    drop(z);
  }
  res.status(201).json({ ...listing(null), warnings });
});

// A parts set for an avatar (new or replacing its old one): file 'parts' (.zip).
avatarsRouter.post('/:id/parts', requireAdult, upload.single('parts'), (req, res) => {
  const z = req.file;
  let warnings;
  try {
    if (!z) throw httpError(400, 'No .zip file received');
    warnings = saveParts(avatarRow(req.params.id).id, z.path);
  } finally {
    drop(z);
  }
  res.json({ ...listing(null), warnings });
});

avatarsRouter.delete('/:id/parts', requireAdult, (req, res) => {
  const a = avatarRow(req.params.id);
  db.prepare('UPDATE avatars SET parts = NULL, parts_version = MAX(parts_version + 1, ?) WHERE id = ?').run(now(), a.id);
  fs.rmSync(path.join(PARTS, String(a.id)), { recursive: true, force: true });
  res.json(listing(null));
});

// A change to a parts set (the parts viewer), one at a time:
// { color, label } renames a color; { slot, label } a group; { slot,
// default } picks its starting choice; { slot, option, label } renames a
// piece; { slot, option, hidden } hides it from kids or brings it back;
// { slot, option, price } sets what it costs in credits (0: free); { slot,
// option, colorMode } / { color, colorMode } how it takes color (its row,
// 'own' swatches, or 'none'). An empty label goes back to the parts set's
// own name.
avatarsRouter.put('/:id/parts/edit', requireAdult, (req, res) => {
  const a = avatarRow(req.params.id);
  if (!a.parts) throw httpError(400, 'This avatar has no parts set');
  const raw = JSON.parse(a.parts);
  const edits = editsOf(a);
  const b = req.body || {};
  const label = text(b.label, 40);
  if (b.color != null) {
    const c = raw.colors.find((x) => x.id === b.color);
    if (!c) throw httpError(404, 'That color isn’t in the parts set');
    if ('label' in b) at(edits, 'colors', c.id).label = label;
    if ('colorMode' in b) {
      if (!['palette', 'own'].includes(b.colorMode) || c.byOption) throw httpError(400, 'Pick its row of colors or its own');
      at(edits, 'colors', c.id).colorMode = b.colorMode === 'own' ? 'own' : undefined;
    }
  } else {
    const s = slotOf(raw, b.slot);
    const shown = slotOf(withEdits(raw, edits), s.id);
    if (b.option == null) {
      if ('label' in b) at(edits, 'slots', s.id).label = label;
      if ('default' in b) {
        const o = optionOf(shown, b.default);
        if (o.hidden) throw httpError(400, 'Bring that piece back before making it the starting choice');
        at(edits, 'slots', s.id).default = o.id === s.default ? '' : o.id;
      }
    } else {
      const o = optionOf(s, b.option);
      if ('label' in b) at(edits, 'options', s.id, o.id).label = label;
      if ('hidden' in b) {
        if (b.hidden) {
          if (shown.default === o.id) throw httpError(400, 'That’s the starting choice: pick another starting choice first');
          if (shown.options.filter((x) => !x.hidden && x.id !== o.id).length < 1) throw httpError(400, `That’s the last piece left in ${shown.label}`);
        }
        if (!b.hidden && shown.options.find((x) => x.id === o.id)?.hidden) markNew('piece', `${a.id}/${s.id}/${o.id}`);
        at(edits, 'options', s.id, o.id).hidden = !!b.hidden;
      }
      if ('price' in b) {
        const p = Math.round(Number(b.price) || 0);
        if (!(p >= 0 && p <= 100000)) throw httpError(400, 'A price is 0 (free) to 100,000 credits');
        for (const id of samePriceIds(raw, s, o)) at(edits, 'options', s.id, id).price = p || undefined;
      }
      if ('colorMode' in b) {
        const c = raw.colors.find((x) => x.slot === s.id && x.byOption?.[o.id]);
        if (!c) throw httpError(400, 'That piece has no color to set');
        if (!COLOR_MODES.includes(b.colorMode)) throw httpError(400, 'Pick its row of colors, its own, or none');
        // Kept only when it's not how the parts set starts it.
        const start = c.byOption[o.id].locked ? 'none' : 'palette';
        at(edits, 'options', s.id, o.id).colorMode = b.colorMode === start ? undefined : b.colorMode;
      }
    }
  }
  saveEdits(a.id, edits);
  res.json(listing(null));
});

// A picture the app took of a piece (file 'picture', a PNG; fields slot
// and option): it becomes the piece's thumb.
avatarsRouter.post('/:id/parts/picture', requireAdult, upload.single('picture'), (req, res) => {
  const f = req.file;
  try {
    if (!f) throw httpError(400, 'No .png picture received');
    const a = avatarRow(req.params.id);
    if (!a.parts) throw httpError(400, 'This avatar has no parts set');
    const s = slotOf(JSON.parse(a.parts), req.body?.slot);
    const o = optionOf(s, req.body?.option);
    const head = Buffer.alloc(8);
    const fd = fs.openSync(f.path, 'r');
    fs.readSync(fd, head, 0, 8, 0);
    fs.closeSync(fd);
    if (!head.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) || f.size > 2 * 1024 * 1024) {
      throw httpError(400, 'That isn’t a PNG picture (up to 2 MB)');
    }
    const dir = path.join(PICTURES, String(a.id));
    fs.mkdirSync(dir, { recursive: true });
    const name = `${s.id}--${o.id}-${now()}.png`;
    fs.copyFileSync(f.path, path.join(dir, name));
    const edits = editsOf(a);
    const e = at(edits, 'options', s.id, o.id);
    if (e.picture) fs.rmSync(path.join(dir, e.picture), { force: true });
    e.picture = name;
    saveEdits(a.id, edits);
  } finally {
    drop(f);
  }
  res.json(listing(null));
});

// A new file for an avatar (made again in VRoid): kids keep it.
avatarsRouter.post('/:id/file', requireAdult, upload.single('vrm'), (req, res) => {
  const f = req.file;
  if (!f) throw httpError(400, 'No .vrm file received');
  try {
    const a = avatarRow(req.params.id);
    vrmName(f.path);
    fs.copyFileSync(f.path, avatarFile(a.id));
    db.prepare('UPDATE avatars SET version = MAX(version + 1, ?) WHERE id = ?').run(now(), a.id);
  } finally {
    drop(f);
  }
  const a = avatarRow(req.params.id);
  const missing = a.parts ? missingMaterials(a.id, JSON.parse(a.parts)) : [];
  res.json({ ...listing(null), warnings: missing.length ? [`The new file has no part named ${missing.join(', ')}: those choices won’t change anything.`] : [] });
});

avatarsRouter.put('/:id', requireAdult, (req, res) => {
  const a = avatarRow(req.params.id);
  db.prepare('UPDATE avatars SET name = ? WHERE id = ?').run(text(req.body?.name, 40) || a.name, a.id);
  res.json(listing(null));
});

avatarsRouter.delete('/:id', requireAdult, (req, res) => {
  const a = db.prepare('SELECT * FROM avatars WHERE id = ?').get(Number(req.params.id));
  if (a) {
    for (const p of db.prepare('SELECT id FROM avatar_presets WHERE avatar_id = ?').all(a.id)) fs.rmSync(presetFile(p.id), { force: true });
    db.prepare('DELETE FROM avatars WHERE id = ?').run(a.id);
    fs.rmSync(avatarFile(a.id), { force: true });
    fs.rmSync(path.join(PARTS, String(a.id)), { recursive: true, force: true });
    fs.rmSync(path.join(PICTURES, String(a.id)), { recursive: true, force: true });
  }
  res.json(listing(null));
});
