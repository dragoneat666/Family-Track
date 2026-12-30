import express from 'express';
import multer from 'multer';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, getSettings, setSettings } from './db.js';
import { PORT, DATA_DIR, TMP_DIR, APK_DIR, ASSETS_DIR, today } from './config.js';
import {
  hasAdults, hashPin, validPin, checkAccountPin, checkAnyAdultPin, createDevice,
  optionalDevice, requireAccount, requireAdult, httpError
} from './auth.js';
import {
  LINE_KEY, cleanScript, cleanSettings, starfishScript, starterText, linesUsed, newLineKey
} from './exerciseScript.js';
import {
  buildCharacterModel, processRigged, processDance, processExercise, characterDir, niceName,
  glbObjects, glbAnimations, splitPieces, cleanObjectName
} from './assets.js';
import { pieceName, nextStep, stepLabel } from './steps.js';
import { listsRouter, listPlan, dropPrivateLists } from './lists.js';
import { remindersRouter, reminderPlan } from './reminders.js';
import { calendarRouter, calendarPlan } from './calendar.js';
import { contactsRouter } from './contacts.js';
import { recipesRouter } from './recipes.js';
import { mealsRouter } from './meals.js';
import { choresRouter } from './chores.js';
import {
  creditsRouter, creditPlan, creditsOf, streakInfo, nextCreditTime, brushCredits, giveBrushNow, todayProgress, todayItemIds, weekFor
} from './credits.js';
import { avatarsRouter, hasAvatars, kidAvatarThings, dropPresets, AVATAR_PALETTES } from './avatars.js';
import { startBackups } from './backup.js';
import { logEvent, requestLog } from './log.js';
import { getWeather, findPlaces, cleanPlace } from './weather.js';
import { sleepRouter, addBuiltins, makeBuiltins } from './sleep.js';
import { storiesRouter, storiesAfterRestart, songToM4a } from './stories.js';
import { picturesRouter } from './pictures.js';
import { markNew, markSeen, newsFor, NEWS_KINDS } from './news.js';

const VERSION = process.env.APP_VERSION || 'dev';
const app = express();
app.set('trust proxy', false);
app.use(requestLog);
app.use(express.json({ limit: '1mb' }));

// The Android app runs from its own origin (http://localhost) and calls this
// server over NetBird, so allow cross-origin requests. Auth is by header token.
app.use('/api', (req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

fs.mkdirSync(TMP_DIR, { recursive: true });
const upload = multer({
  dest: TMP_DIR,
  limits: { fileSize: 600 * 1024 * 1024, files: 120 },
  // Dances may also be Mixamo .fbx downloads, a background is a picture;
  // everything else is .glb.
  fileFilter: (req, file, cb) => cb(null, (file.fieldname === 'dances' ? /\.(glb|fbx)$/i
    : file.fieldname === 'picture' ? /\.(jpe?g|png|webp|heic|heif|avif)$/i : /\.glb$/i).test(file.originalname))
});

// ---------- accounts & sign-in ----------

const profileRow = (id) => {
  const p = db.prepare('SELECT * FROM profiles WHERE id = ?').get(id);
  if (!p) throw httpError(404, 'No such account');
  return p;
};
const toProfile = (p) => ({
  id: p.id, name: p.name, emoji: p.emoji, color: p.color,
  isParent: !!p.is_parent, isTest: !!p.is_test, needsPin: !!p.is_parent && !p.pin_hash
});
const cleanName = (name, fallback) => String(name ?? '').trim().slice(0, 40) || fallback;

app.get('/api/status', (req, res) => res.json({ setUp: hasAdults(), version: VERSION }));

// Who can sign in here: shown on the "Who are you?" screen.
app.get('/api/accounts', (req, res) => {
  res.json(db.prepare('SELECT * FROM profiles WHERE is_test = 0 ORDER BY is_parent DESC, sort, id').all().map(toProfile));
});

// Brand-new server: create the first grown-up account and sign in.
app.post('/api/setup', (req, res) => {
  if (hasAdults()) throw httpError(409, 'Already set up');
  const pin = validPin(req.body.pin);
  const id = db.prepare('INSERT INTO profiles (name, emoji, color, is_parent, pin_hash) VALUES (?, ?, ?, 1, ?)')
    .run(cleanName(req.body.name, 'Parent'), req.body.emoji || '🧑', req.body.color || '#2ec27e', hashPin(pin)).lastInsertRowid;
  res.json({ token: createDevice(req.body.deviceName, id), account: toProfile(profileRow(id)) });
});

// Sign in (or switch) this device to an account. Rules are in auth.js.
app.post('/api/sign-in', optionalDevice, (req, res) => {
  const target = profileRow(Number(req.body.profileId));
  if (target.is_test) throw httpError(400, 'That account is only for testing');
  if (target.is_parent) {
    if (target.pin_hash) {
      checkAccountPin(target, req.body.pin, req.ip);
    } else {
      // A grown-up account made without a PIN: its owner picks one now.
      db.prepare('UPDATE profiles SET pin_hash = ? WHERE id = ?').run(hashPin(validPin(req.body.newPin)), target.id);
    }
  } else if (!(req.account?.is_parent && !req.account.is_test)) {
    checkAnyAdultPin(req.body.pin, req.ip);
  }
  let token = null;
  if (req.device) {
    db.prepare("UPDATE devices SET profile_id = ?, last_seen_at = datetime('now') WHERE id = ?").run(target.id, req.device.id);
    logEvent('signed in', { account: target.id, device: req.device.id });
  } else {
    token = createDevice(req.body.deviceName, target.id);
  }
  res.json({ token, account: toProfile(profileRow(target.id)) });
});

// ---------- Android app download ----------
// Open http://<server>:14200/download on a tablet's browser to install the
// app. No sign-in: the app itself holds nothing private.

function apkInfo() {
  try {
    return JSON.parse(fs.readFileSync(path.join(APK_DIR, 'version.json'), 'utf8'));
  } catch {
    return null;
  }
}

app.get('/download', (req, res) => {
  const info = apkInfo();
  res.type('html').send(`<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Family Track for Android</title>
<style>body{font-family:system-ui,sans-serif;background:#f4f7ff;color:#1d2440;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:16px}
.card{background:#fff;border-radius:18px;padding:28px;max-width:420px;box-shadow:0 4px 18px rgba(30,50,120,.08)}
h1{color:#4f8cff;margin-top:0}a.btn{display:block;text-align:center;background:#4f8cff;color:#fff;padding:16px;border-radius:14px;font-weight:700;font-size:1.2rem;text-decoration:none}
li{margin:6px 0}</style></head><body><div class="card"><h1>Family Track</h1>
${info ? `<p>Android app, version ${info.versionName}</p><a class="btn" href="download/family-track.apk">Download the app</a>
<ol><li>Tap the button, then open the downloaded file.</li><li>If Android asks, allow installing apps from this browser.</li>
<li>Open Family Track and enter this server's address: <b>${escapeHtml(`${req.protocol}://${req.get('host')}`)}</b></li></ol>`
    : '<p>The Android app hasn\'t been built yet.</p>'}
</div></body></html>`);
});

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

app.get('/download/family-track.apk', (req, res) => {
  const file = path.join(APK_DIR, 'family-track.apk');
  if (!fs.existsSync(file)) throw httpError(404, 'The app has not been built yet');
  res.set('Cache-Control', 'no-store');
  res.type('application/vnd.android.package-archive').download(file, 'family-track.apk');
});

app.get('/api/app/latest', (req, res) => res.json(apkInfo() || {}));

// Kept for app builds from before accounts existed, so they can still load
// their first screen and show the "update available" banner.
app.get('/api/profiles', optionalDevice, (req, res) => {
  if (!req.device) throw httpError(401, 'This device is not signed in');
  res.json(db.prepare('SELECT * FROM profiles WHERE is_test = 0 AND is_parent = 0 ORDER BY sort, id').all().map(toProfile));
});

app.use('/api', requireAccount);

app.get('/api/me', (req, res) => res.json({ account: toProfile(req.account), deviceName: req.device.name }));

app.put('/api/me/device', (req, res) => {
  db.prepare('UPDATE devices SET name = ? WHERE id = ?').run(cleanName(req.body.name, req.device.name), req.device.id);
  res.json({ ok: true });
});

app.put('/api/me/pin', requireAdult, (req, res) => {
  if (req.account.pin_hash) checkAccountPin(req.account, req.body.currentPin, req.ip);
  db.prepare('UPDATE profiles SET pin_hash = ? WHERE id = ?').run(hashPin(validPin(req.body.newPin)), req.account.id);
  res.json({ ok: true });
});

app.get('/api/settings', (req, res) => res.json(getSettings()));

// The weather at home (a grown-up picks the place in Settings).
app.get('/api/weather', async (req, res) => res.json(await getWeather()));

// ---------- lists, reminders, calendar, contacts, recipes, meals & notifications ----------

app.use('/api/lists', requireAdult, listsRouter);
app.use('/api/reminders', remindersRouter);
app.use('/api/calendar', calendarRouter);
app.use('/api/sleep-sounds', sleepRouter);
app.use('/api/stories', storiesRouter);
app.use('/api/pictures', picturesRouter);
app.use('/api/contacts', contactsRouter);
app.use('/api/recipes', recipesRouter);
app.use('/api/meals', mealsRouter);
app.use('/api/chores', choresRouter);
app.use('/api/credits', creditsRouter);
app.use('/api/avatars', avatarsRouter);

// Everything this phone should be showing or have scheduled as Android
// notifications for whoever is signed in on it. The app fetches it whenever
// something changes and every so often in the background.
app.get('/api/notify/plan', (req, res) => res.json({
  entries: [...listPlan(req.account, req.device), ...reminderPlan(req.account), ...calendarPlan(req.account), ...creditPlan(req.account)]
}));

// ---------- kid side ----------

// Kids only see their own things; grown-ups can look at any kid.
app.use('/api/kids/:id', (req, res, next) => {
  if (req.account.is_parent || req.account.id === Number(req.params.id)) return next();
  res.status(403).json({ error: "That's someone else's" });
});

// The character a kid is working on. Not one of the 3D characters while a
// grown-up has them turned off (settings.characters), unless { hidden: true }.
function activeCharacter(profileId, { hidden = false } = {}) {
  const c = db.prepare(`
    SELECT c.*, pc.started_at FROM profile_characters pc
    JOIN characters c ON c.id = pc.character_id
    WHERE pc.profile_id = ? AND pc.active = 1`).get(profileId);
  return c && (hidden || !turnedOff(c)) ? c : undefined;
}

// A 3D character (built or dressed up) while they're turned off for kids.
const turnedOff = (c, settings = getSettings()) => !settings.characters && (c.kind === 'build' || c.kind === 'dress' || !c.kind);

const PUZZLE_LEVELS = ['easy', 'medium', 'hard'];

function kidState(profileId) {
  const row = profileRow(profileId);
  const profile = toProfile(row);
  const puzzleLevel = PUZZLE_LEVELS.includes(row.puzzle_level) ? row.puzzle_level : 'easy';
  const brushesToday = db.prepare(
    'SELECT COUNT(*) AS n FROM brush_sessions WHERE profile_id = ? AND local_date = ? AND completed = 1').get(profileId, today()).n;
  const brushedToday = brushesToday > 0;
  const c = activeCharacter(profileId);
  const background = kidBackground(row);
  const streak = streakInfo(profileId);
  const credits = creditsOf(profileId);
  const nextCreditAt = profile.isTest ? null : nextCreditTime(profileId);
  const settings = getSettings();
  // buildCharacters: whether the 3D characters show (else only picture puzzles).
  const base = { profile, brushedToday, brushesToday, puzzleLevel, background, theme: kidTheme(row), streak, credits, nextCreditAt, piecePrice: settings.piecePrice, todayList: todayProgress(profileId), week: weekFor(profileId), hasAvatar: hasAvatars(), buildCharacters: settings.characters };
  if (!c || c.status !== 'ready') {
    return { ...base, character: c ? { id: c.id, name: c.name, status: c.status } : null };
  }
  return { ...base, character: kidCharacter(profileId, c, profile.isTest) };
}

// A background is finished when every one of its pieces is placed.
function sceneDone(profileId, sceneId) {
  return !!db.prepare(`
    SELECT COUNT(*) AS n, SUM(u.placed_at IS NOT NULL) AS placed FROM pieces p
    LEFT JOIN unlocks u ON u.piece_id = p.id AND u.profile_id = ?
    WHERE p.character_id = ?`).all(profileId, sceneId).find((r) => r.n > 0 && r.placed === r.n);
}

// The background a kid picked to stand their characters in front of (one
// they finished), or null.
function kidBackground(row) {
  if (!row.background_id) return null;
  const c = db.prepare("SELECT * FROM characters WHERE id = ? AND kind = 'scene' AND status = 'ready'").get(row.background_id);
  if (!c || !sceneDone(row.id, c.id)) return null;
  return { id: c.id, name: c.name, group: groupName(c.group_id), version: c.version };
}

// One kid's progress on one (ready) character: their pieces, dances, and
// when the next piece can come (the wait is per kid, whatever they build).
function kidCharacter(profileId, c, isTest = !!profileRow(profileId).is_test) {
  const pieces = db.prepare(`
    SELECT p.id, p.name, p.node_name AS nodeName, p.reveal, u.unlocked_on AS unlockedOn, u.placed_at AS placedAt
    FROM pieces p LEFT JOIN unlocks u ON u.piece_id = p.id AND u.profile_id = ?
    WHERE p.character_id = ? ORDER BY p.sort, p.id`).all(profileId, c.id);
  const dances = c.has_rigged
    ? db.prepare("SELECT id, name FROM dances WHERE character_id = ? AND status = 'ready' ORDER BY id").all(c.id)
    : [];
  const nextPiece = stepLabel(nextStep(pieces.map((p) => ({ ...p, unlocked: !!p.unlockedOn, reveal: !!p.reveal })), c.kind));
  const settings = getSettings();
  const waitUntil = nextPiece && !isTest ? nextCreditTime(profileId, settings) : null;
  return {
    id: c.id, name: c.name, kind: c.kind, status: c.status, version: c.version, group: groupName(c.group_id),
    hasRigged: !!c.has_rigged, forDancing: c.kind === 'scene' ? !!c.for_dancing : undefined,
    pieces: pieces.map((p) => ({
      id: p.id, name: p.name, nodeName: p.nodeName, unlocked: !!p.unlockedOn, placed: !!p.placedAt,
      // Dress up only: revealed (rub away the clouds), not placed.
      reveal: c.kind === 'dress' && !!p.reveal
    })),
    dances,
    // Set while a recent brush means the next brush can't earn a credit yet
    // (kept here for app builds before 0.1.44). unlockedToday: before 0.1.6.
    nextPieceAt: waitUntil,
    unlockedToday: !!waitUntil,
    hoursBetween: settings.hoursBetween,
    nextPiece,
    complete: pieces.length > 0 && pieces.every((p) => p.placedAt)
  };
}

// Every character a kid can build or dress up (not exercise-only partners,
// nor the 3D ones while they're turned off).
const pickable = (c) => c && c.status === 'ready' && c.kind !== 'partner' && !turnedOff(c);

// Make a character the one a kid's brushing earns pieces for. Their pieces on
// every character are kept, so they can switch back and carry on.
function setActiveCharacter(profileId, characterId) {
  const current = activeCharacter(profileId, { hidden: true });
  if (current?.id === characterId) return;
  db.transaction(() => {
    db.prepare('UPDATE profile_characters SET active = 0 WHERE profile_id = ?').run(profileId);
    if (characterId) {
      db.prepare(`INSERT INTO profile_characters (profile_id, character_id, active) VALUES (?, ?, 1)
        ON CONFLICT(profile_id, character_id) DO UPDATE SET active = 1, started_at = datetime('now')`).run(profileId, characterId);
    }
  })();
}

// The kid's Characters screen: all of them, with their progress on each.
app.get('/api/kids/:id/characters', (req, res) => {
  const profileId = profileRow(Number(req.params.id)).id;
  const activeId = activeCharacter(profileId)?.id ?? null;
  const rows = db.prepare('SELECT * FROM characters ORDER BY id').all().filter(pickable);
  const settings = getSettings();
  res.json({ activeId, credits: creditsOf(profileId), piecePrice: settings.piecePrice, buildCharacters: settings.characters, characters: rows.map((c) => ({ ...kidCharacter(profileId, c), active: c.id === activeId })) });
});

app.get('/api/kids/:id/characters/:characterId', (req, res) => {
  const profileId = profileRow(Number(req.params.id)).id;
  const c = characterRow(Number(req.params.characterId));
  if (!pickable(c)) throw httpError(404, 'That one isn’t ready');
  const row = profileRow(profileId);
  res.json({
    character: { ...kidCharacter(profileId, c), active: activeCharacter(profileId)?.id === c.id },
    credits: creditsOf(profileId),
    piecePrice: getSettings().piecePrice,
    puzzleLevel: PUZZLE_LEVELS.includes(row.puzzle_level) ? row.puzzle_level : 'easy',
    background: kidBackground(row),
    buildCharacters: getSettings().characters
  });
});

// The background behind a kid's characters: one they finished, or none.
app.put('/api/kids/:id/background', (req, res) => {
  const row = profileRow(Number(req.params.id));
  const id = req.body?.characterId ? Number(req.body.characterId) : null;
  if (id) {
    const c = characterRow(id);
    if (c.kind !== 'scene') throw httpError(400, 'That one isn’t a background');
    if (!sceneDone(row.id, c.id)) throw httpError(400, `Finish the ${c.name} puzzle first`);
  }
  db.prepare('UPDATE profiles SET background_id = ? WHERE id = ?').run(id, row.id);
  logEvent('background picked', { kid: row.id, background: id ?? 'none' }, req);
  res.json({ background: kidBackground(profileRow(row.id)) });
});

// Themes (the kids see "Brushing songs"): the groups that have songs in
// them, backgrounds or not. A kid's theme picks the songs they brush to.
// Apps from before 0.1.68 can't show a group with no background (they ask
// without ?songs=1), so they still get the groups that have backgrounds.
const themeRows = (bySongs = true) => db.prepare(`
  SELECT g.id, g.name, (SELECT COUNT(*) FROM songs s WHERE s.group_id = g.id) AS songs FROM scene_groups g
  WHERE ${bySongs ? 'EXISTS (SELECT 1 FROM songs s WHERE s.group_id = g.id)'
    : "EXISTS (SELECT 1 FROM characters c WHERE c.group_id = g.id AND c.kind = 'scene' AND c.status = 'ready')"}
  ORDER BY g.name COLLATE NOCASE`).all();
function kidTheme(row) {
  const g = row.theme_id && db.prepare('SELECT id, name FROM scene_groups WHERE id = ?').get(row.theme_id);
  return g ? { id: g.id, name: g.name } : null;
}

// Each theme with a picture for it: one of its backgrounds the kid finished,
// or else the one they've put the most pieces in (as far as they've got);
// null when the group has no backgrounds.
app.get('/api/kids/:id/themes', (req, res) => {
  const row = profileRow(Number(req.params.id));
  const themes = themeRows(req.query.songs === '1').map((t) => {
    const scenes = db.prepare("SELECT * FROM characters WHERE group_id = ? AND kind = 'scene' AND status = 'ready' ORDER BY id").all(t.id)
      .map((c) => kidCharacter(row.id, c));
    const placed = (c) => c.pieces.filter((p) => p.placed).length;
    const picture = scenes.find((c) => c.complete) || scenes.reduce((a, b) => (placed(b) > placed(a) ? b : a), scenes[0]) || null;
    return { ...t, picture };
  });
  res.json({ themes, theme: kidTheme(row) });
});

app.put('/api/kids/:id/theme', (req, res) => {
  const row = profileRow(Number(req.params.id));
  const id = Number(req.body?.themeId);
  if (![...themeRows(), ...themeRows(false)].some((t) => t.id === id)) throw httpError(400, 'Pick one of the song groups');
  db.prepare('UPDATE profiles SET theme_id = ? WHERE id = ?').run(id, row.id);
  logEvent('theme picked', { kid: row.id, theme: id }, req);
  res.json({ theme: kidTheme(profileRow(row.id)) });
});

// Kids pick their own character (grown-ups can still set it in Accounts).
app.put('/api/kids/:id/character', (req, res) => {
  const profileId = profileRow(Number(req.params.id)).id;
  const c = characterRow(Number(req.body?.characterId));
  if (!pickable(c)) throw httpError(400, 'Pick a character that’s ready');
  setActiveCharacter(profileId, c.id);
  res.json(kidState(profileId));
});

app.get('/api/kids/:id/state', (req, res) => res.json(kidState(Number(req.params.id))));

// A song to brush to: from the kid's theme (no theme: the group of the
// character they're working on), or (none there) from the songs in no group.
// null: none. Songs take
// turns: a random one this kid hasn't had yet this time round, and when
// they've had them all, a new round (never the last one again first, unless
// it's the only song).
function songPool(p) {
  const groupId = kidTheme(p)?.id ?? activeCharacter(p.id)?.group_id ?? null;
  const inGroup = groupId ? db.prepare('SELECT * FROM songs WHERE group_id = ?').all(groupId) : [];
  return {
    groupId,
    pool: inGroup.length ? groupId : 0,
    songs: inGroup.length ? inGroup : db.prepare('SELECT * FROM songs WHERE group_id IS NULL').all()
  };
}
const songsHad = (p, pool) => new Set(db.prepare('SELECT song_id FROM song_rotation WHERE profile_id = ? AND pool = ?').all(p.id, pool).map((r) => r.song_id));

// The song that's next in turn (none: undefined). Nothing is written down yet.
function nextSong(p, { pool, songs }) {
  const had = songsHad(p, pool);
  let left = songs.filter((s) => !had.has(s.id));
  if (!left.length) left = songs;
  if (left.length > 1) left = left.filter((s) => s.id !== p.last_song_id);
  return left[Math.floor(Math.random() * left.length)];
}

// This song is playing: it's had its turn (a kid's own pick from another
// group has no turn to use up).
function songPlayed(p, { pool, songs }, song) {
  db.transaction(() => {
    if (songs.some((s) => s.id === song.id)) {
      const had = songsHad(p, pool);
      if (songs.every((s) => had.has(s.id))) db.prepare('DELETE FROM song_rotation WHERE profile_id = ? AND pool = ?').run(p.id, pool);
      db.prepare('INSERT OR IGNORE INTO song_rotation (profile_id, pool, song_id) VALUES (?, ?, ?)').run(p.id, pool, song.id);
    }
    db.prepare('UPDATE profiles SET last_song_id = ? WHERE id = ?').run(song.id, p.id);
  })();
}

// The screen before a brush: the song that's up next, and every song they
// could pick instead, by group (the group it comes from first, then A to Z,
// then the ones in no group).
app.get('/api/kids/:id/brush-plan', (req, res) => {
  const p = profileRow(Number(req.params.id));
  const from = songPool(p);
  const song = nextSong(p, from);
  const groups = new Map();
  for (const s of db.prepare('SELECT * FROM songs ORDER BY name COLLATE NOCASE, id').all()) {
    const key = s.group_id ?? 0;
    if (!groups.has(key)) groups.set(key, { id: s.group_id ?? null, name: groupName(s.group_id) || 'Other songs', songs: [] });
    groups.get(key).songs.push(songOut(s));
  }
  const rank = (g) => ((g.id ?? 0) === from.pool ? 0 : g.id ? 1 : 2);
  res.json({ song: song ? songOut(song) : null, groups: [...groups.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)) });
});

// A brush is starting: its song. ?song=<id>: the one from the screen before
// (theirs or next in turn); without it (apps before 0.1.69), next in turn.
app.get('/api/kids/:id/brush-song', (req, res) => {
  const p = profileRow(Number(req.params.id));
  const from = songPool(p);
  const asked = req.query.song ? db.prepare('SELECT * FROM songs WHERE id = ?').get(Number(req.query.song)) : null;
  const song = asked || nextSong(p, from);
  if (song) songPlayed(p, from, song);
  logEvent('brush start', { kid: p.id, theme: from.groupId ?? 'none', song: song?.id ?? 'none' }, req);
  res.json({ song: song ? songOut(song) : null });
});

// ---------- the "New" marks (news.js) ----------

// What's new to this kid that they can get to: { items: { <kind>: [ids] },
// tiles: { <home button>: true } }. Ids are text ('piece':
// '<avatar>/<slot>/<option>').
app.get('/api/kids/:id/new', (req, res) => {
  const p = profileRow(Number(req.params.id));
  const news = newsFor(p.id);
  const items = {};
  const only = (kind, ids) => { items[kind] = ids.map(String).filter((id) => news[kind].has(id)); };
  const ids = (sql, ...args) => db.prepare(sql).all(...args).map((r) => r.id);
  only('song', ids('SELECT id FROM songs'));
  only('songgroup', ids('SELECT id FROM songs WHERE group_id IS NOT NULL'));
  only('character', db.prepare('SELECT * FROM characters').all().filter(pickable).map((c) => c.id));
  only('story', ids("SELECT id FROM stories WHERE status = 'ready' AND hidden = 0"));
  only('sleep', ids('SELECT id FROM sleep_sounds WHERE hidden = 0'));
  only('chore', ids('SELECT id FROM chores WHERE deleted_at IS NULL'));
  only('daily', p.is_parent ? [] : todayItemIds(p.id));
  const ex = exerciseState(p);
  only('exercise', (ex.partners.find((x) => x.id === ex.partnerId)?.exercises || []).filter((e) => e.script.scenes.length).map((e) => e.id));
  const av = kidAvatarThings(p.id);
  only('avatar', av.avatars);
  only('move', av.moves);
  only('piece', av.pieces);
  // Which groups have new songs in them (for the picker of groups).
  const songGroups = items.songgroup.length
    ? ids(`SELECT DISTINCT group_id AS id FROM songs WHERE id IN (${items.songgroup.map(() => '?').join(',')})`, ...items.songgroup.map(Number)) : [];
  const any = (...kinds) => kinds.some((k) => items[k].length > 0);
  res.json({
    items,
    songGroups,
    tiles: {
      brush: any('song'), songs: any('songgroup'), credits: any('daily'), avatar: any('avatar', 'move', 'piece'), sleep: any('sleep'),
      stories: any('story'), characters: any('character'), exercises: any('exercise'), chores: any('chore')
    }
  });
});

// They've had these in front of them: { kind, items: [ids] }.
app.post('/api/kids/:id/seen', (req, res) => {
  const p = profileRow(Number(req.params.id));
  const { kind, items } = req.body || {};
  if (!NEWS_KINDS.includes(kind) || !Array.isArray(items)) throw httpError(400, 'Seen what?');
  markSeen(p.id, kind, items.slice(0, 2000).map((i) => String(i).slice(0, 120)));
  res.json({ ok: true });
});

// A kid's own brushing settings from tracking checks (see app brush/tuning.js).
const TUNING_SPOTS = ['standing', 'sitting'];
function brushTuning(row) {
  const t = safeJson(row.brush_tuning);
  const out = {};
  for (const spot of TUNING_SPOTS) {
    const s = t[spot];
    if (s && Number(s.threshold) > 0) out[spot] = { threshold: Number(s.threshold), d: Number(s.d) || null, at: s.at || null };
  }
  return out;
}
// How long this brush's flossing is: the set time for a brush started in the
// flossing hours (server's time zone) when the kid hasn't flossed yet today,
// otherwise 0. The test kid always flosses, so grown-ups can try it any time.
function flossSecondsNow(row, settings = getSettings()) {
  const n = settings.flossSeconds;
  if (!(n > 0)) return 0;
  if (row.is_test) return n;
  const h = new Date().getHours();
  const { flossFrom: from, flossUntil: until } = settings;
  const inHours = from < until ? h >= from && h < until : h >= from || h < until;
  if (!inHours) return 0;
  const done = db.prepare('SELECT 1 FROM brush_sessions WHERE profile_id = ? AND local_date = ? AND seconds_flossed >= ?')
    .get(row.id, today(), n - 2);
  return done ? 0 : n;
}
app.get('/api/kids/:id/floss', (req, res) => res.json({ seconds: flossSecondsNow(profileRow(Number(req.params.id))) }));

app.get('/api/kids/:id/brush-tuning', (req, res) => res.json(brushTuning(profileRow(Number(req.params.id)))));

// Kids change this themselves in Settings (no PIN).
app.put('/api/kids/:id/puzzle', (req, res) => {
  const level = String(req.body?.level ?? '');
  if (!PUZZLE_LEVELS.includes(level)) return res.status(400).json({ error: 'Pick easy, medium or hard' });
  const id = Number(req.params.id);
  if (!profileRow(id) || profileRow(id).is_parent) return res.status(404).json({ error: 'No such kid' });
  db.prepare('UPDATE profiles SET puzzle_level = ? WHERE id = ?').run(level, id);
  res.json({ puzzleLevel: level });
});

app.post('/api/kids/:id/brush', (req, res) => {
  const profileId = Number(req.params.id);
  const settings = getSettings();
  const secondsBrushed = Math.max(0, Math.round(Number(req.body.secondsBrushed) || 0));
  const secondsPaused = Math.max(0, Math.round(Number(req.body.secondsPaused) || 0));
  const needed = settings.mainSeconds + settings.frontSeconds;
  const completed = !!req.body.completed && secondsBrushed >= needed - 2;
  const date = today();
  // Why it paused (app 0.1.43 on); null from older apps.
  const p = req.body.pauses && typeof req.body.pauses === 'object' ? req.body.pauses : null;
  const secs = (v) => (p ? Math.max(0, Math.round((Number(v) || 0) * 10) / 10) : null);
  const secondsFlossed = Number(req.body.secondsFlossed) > 0 ? Math.round(Number(req.body.secondsFlossed) * 10) / 10 : null;

  let earned = { credit: 0, streakBonus: 0, dayBonus: 0, weekBonus: 0, item: null };
  let sessionId = null;
  db.transaction(() => {
    const session = db.prepare(`
      INSERT INTO brush_sessions (profile_id, local_date, seconds_brushed, seconds_paused, completed, paused_face, paused_motion, paused_moving, pause_count, seconds_flossed)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(profileId, date, secondsBrushed, secondsPaused, completed ? 1 : 0,
      secs(p?.face), secs(p?.motion), secs(p?.moving), p ? Math.max(0, Math.round(Number(p.count) || 0)) : null, secondsFlossed);
    sessionId = Number(session.lastInsertRowid);
    if (!completed) return;
    earned = brushCredits(profileId, sessionId, settings);
  })();
  logEvent('brush done', {
    kid: profileId, session: sessionId, completed: completed ? 'yes' : 'no', brushed: `${secondsBrushed}s`, paused: `${secondsPaused}s`,
    pauses: p ? Math.max(0, Math.round(Number(p.count) || 0)) : undefined,
    face: p ? `${secs(p.face)}s` : undefined, motion: p ? `${secs(p.motion)}s` : undefined, moving: p ? `${secs(p.moving)}s` : undefined,
    flossed: secondsFlossed != null ? `${secondsFlossed}s` : undefined,
    counted: earned.item ? (earned.already ? 'already' : earned.item) : 'no'
  }, req);

  // credit: what the brush earned (its morning or evening brushing on the
  // daily list); bonusCredit: the streak bonus. (Apps before the daily list
  // read these two.)
  res.json({
    completed, credit: earned.credit, bonusCredit: earned.streakBonus, dayBonus: earned.dayBonus, weekBonus: earned.weekBonus,
    already: !!earned.already, item: earned.item, credits: creditsOf(profileId), sessionId, state: kidState(profileId)
  });
});

// Numbers from one real brush (never a picture): each pause with its reason
// and each tracker check, for working out why brushing stopped counting.
// Kept in data/brush-logs (newest 60); files carry ids only, no names.
app.post('/api/kids/:id/brush-log', (req, res) => {
  const profileId = Number(req.params.id);
  const b = req.body || {};
  const samples = Array.isArray(b.samples) ? b.samples.slice(0, 10000) : [];
  const pauses = Array.isArray(b.pauses) ? b.pauses.slice(0, 2000) : [];
  if (!samples.length) return res.status(400).json({ error: 'Nothing to save' });
  const dir = path.join(DATA_DIR, 'brush-logs');
  fs.mkdirSync(dir, { recursive: true });
  const sessionId = Number(b.sessionId) || null;
  const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-kid${profileId}${sessionId ? `-s${sessionId}` : ''}.json`;
  fs.writeFileSync(path.join(dir, name), JSON.stringify({
    kidId: profileId, sessionId, completed: !!b.completed, test: !!b.test,
    secondsBrushed: Number(b.secondsBrushed) || 0, secondsPaused: Number(b.secondsPaused) || 0,
    threshold: Number(b.threshold) || null, tuning: b.tuning ?? null, userAgent: String(b.userAgent || '').slice(0, 300),
    sampleFields: ['t', 'brushedSec', 'detected', 'moved', 'moving', 'd', 'mouthRaw', 'mouthAligned', 'score', 'brushing', 'gated', 'glitch', 'pause'],
    pauses, samples
  }));
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  for (const old of files.slice(0, -60)) fs.rmSync(path.join(dir, old), { force: true });
  // A brush stopped in its first 10 seconds isn't saved: this is its only trace.
  logEvent('brush numbers saved', {
    kid: profileId, session: sessionId ?? 'not saved', completed: b.completed ? 'yes' : 'no', test: b.test ? 'yes' : undefined,
    brushed: `${Math.round(Number(b.secondsBrushed) || 0)}s`, paused: `${Math.round(Number(b.secondsPaused) || 0)}s`, pauses: pauses.length, file: name
  }, req);
  res.json({ ok: true });
});

// The pieces a kid's next unlock of a character gets: one piece, or in dress
// up a run of body parts to reveal together (steps.js).
function nextLockedStep(profileId, c) {
  const pieces = db.prepare(`
    SELECT p.*, EXISTS (SELECT 1 FROM unlocks u WHERE u.piece_id = p.id AND u.profile_id = ?) AS unlocked
    FROM pieces p WHERE p.character_id = ? ORDER BY p.sort, p.id`).all(profileId, c.id);
  return nextStep(pieces.map((p) => ({ ...p, unlocked: !!p.unlocked, reveal: !!p.reveal })), c.kind);
}

function unlockStep(profileId, step, date) {
  for (const p of step) db.prepare('INSERT INTO unlocks (profile_id, piece_id, unlocked_on) VALUES (?, ?, ?)').run(profileId, p.id, date);
}

// A kid spends piecePrice credits on the next piece (or, in dress up, the
// next run of body parts) of any character or background. That one becomes the
// character they're working on.
app.post('/api/kids/:id/unlock', (req, res) => {
  const profileId = profileRow(Number(req.params.id)).id;
  const c = characterRow(Number(req.body?.characterId));
  if (!pickable(c)) throw httpError(400, 'Pick a character that’s ready');
  let unlocked = null;
  const price = getSettings().piecePrice;
  db.transaction(() => {
    if (creditsOf(profileId) < price) throw httpError(400, `A piece costs ${price} credits: brush your teeth and do your daily list to earn more!`);
    const step = nextLockedStep(profileId, c);
    if (!step.length) throw httpError(400, `You already have every piece of ${c.name}!`);
    unlockStep(profileId, step, today());
    db.prepare("INSERT INTO brush_credits (profile_id, amount, kind, piece_id, character_id) VALUES (?, ?, 'spent', ?, ?)").run(profileId, -price, step[0].id, c.id);
    unlocked = { id: step[0].id, name: stepLabel(step), reveal: c.kind === 'dress' && !!step[0].reveal };
  })();
  setActiveCharacter(profileId, c.id);
  logEvent('credits', { kid: profileId, amount: -price, kind: 'spent', character: c.id, piece: unlocked.id, left: creditsOf(profileId) }, req);
  res.json({ unlocked, credits: creditsOf(profileId), character: { ...kidCharacter(profileId, c), active: true } });
});

// A grown-up gives a brush by hand (the kid brushed, but the camera didn't
// count it): ticks this time of day's brushing on the daily list
// (credits.js). The daily list's screen does the same for any day.
const giveCredit = (req) => giveBrushNow(profileRow(Number(req.params.id)).id, req.account);
app.post('/api/parent/profiles/:id/give-credit', requireAdult, (req, res) => res.json(giveCredit(req)));
// (App builds before 0.1.44 call this one.)
app.post('/api/parent/profiles/:id/give-piece', requireAdult, (req, res) => {
  const r = giveCredit(req);
  res.json({ ...r, piece: { name: 'brush credit (spend it on the Characters screen)' } });
});

app.post('/api/kids/:id/place', (req, res) => {
  const profileId = Number(req.params.id);
  const r = db.prepare("UPDATE unlocks SET placed_at = COALESCE(placed_at, datetime('now')) WHERE profile_id = ? AND piece_id = ?")
    .run(profileId, Number(req.body.pieceId));
  if (!r.changes) throw httpError(400, 'That piece is not unlocked yet');
  logEvent('piece placed', { kid: profileId, piece: Number(req.body.pieceId) }, req);
  // character = the one this piece belongs to (the kid may be finishing one
  // that isn't their active character).
  const c = db.prepare('SELECT c.* FROM pieces p JOIN characters c ON c.id = p.character_id WHERE p.id = ?').get(Number(req.body.pieceId));
  res.json({ ...kidState(profileId), character: kidCharacter(profileId, c) });
});

// ---------- 3D files ----------

function sendAsset(res, file) {
  if (!fs.existsSync(file)) throw httpError(404, 'File not found');
  // URLs carry ?v=<version>, so a changed model gets a new URL.
  res.set('Cache-Control', 'private, max-age=31536000, immutable');
  res.type('model/gltf-binary').sendFile(file);
}
app.get('/api/characters/:id/build.glb', (req, res) => sendAsset(res, path.join(characterDir(Number(req.params.id)), 'build.glb')));
app.get('/api/characters/:id/scene.jpg', (req, res) => {
  const file = path.join(characterDir(Number(req.params.id)), 'scene.jpg');
  if (!fs.existsSync(file)) throw httpError(404, 'File not found');
  res.set('Cache-Control', 'private, max-age=31536000, immutable');
  res.type('image/jpeg').sendFile(file);
});
app.get('/api/characters/:id/rigged.glb', (req, res) => sendAsset(res, path.join(characterDir(Number(req.params.id)), 'rigged.glb')));
app.get('/api/characters/:id/dances/:danceId.glb', (req, res) =>
  sendAsset(res, path.join(characterDir(Number(req.params.id)), 'dances', `${Number(req.params.danceId)}.glb`)));

// ---------- exercises ----------
// Exercise partners: a character with an exercise model (its own .glb with
// the exercise animations) acts out its exercises: scripts a grown-up edits
// scene by scene (exerciseScript.js), with lines from its voice library
// played through its voice effect (robot, radio…). Recordings arrive as small
// WAV files, already trimmed and evened out by the app. They're kept in
// /data/voices (backed up), not with the 3D files (which can just be uploaded
// again).

const voiceDir = (id) => path.join(DATA_DIR, 'voices', String(id));
const EFFECTS = ['none', 'robot', 'radio', 'deep', 'high', 'echo'];
const safeJson = (s) => { try { return JSON.parse(s) || {}; } catch { return {}; } };
const cleanWords = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);

// The voice library, in the order the lines were added.
function voiceLines(characterId) {
  return db.prepare('SELECT key, text, version, seconds FROM voice_lines WHERE character_id = ? ORDER BY rowid').all(characterId)
    .map((l) => ({ key: l.key, text: l.text, version: l.version, seconds: l.seconds }));
}

function exercisesOf(characterId) {
  return db.prepare('SELECT * FROM exercises WHERE character_id = ? ORDER BY sort, id').all(characterId)
    .map((e) => ({ id: e.id, slug: e.slug, name: e.name, emoji: e.emoji, script: cleanScript(safeJson(e.script)) }));
}

// What the app needs to show a partner, hear them and run their exercises.
// lines/uses/marks are still sent for app builds before editable exercises.
function partnerDetail(c) {
  const ex = safeJson(c.exercise);
  const voice = voiceLines(c.id);
  return {
    id: c.id, name: c.name, kind: c.kind, effect: c.voice_effect,
    version: ex.version ?? 0, animations: ex.animations ?? [],
    voice, exercises: exercisesOf(c.id),
    lines: Object.fromEntries(voice.filter((l) => l.version).map((l) => [l.key, { version: l.version, seconds: l.seconds }])),
    uses: ex.uses ?? {}, marks: ex.marks ?? {}
  };
}

// Partners a kid can pick: characters with a ready exercise model that are
// open to everyone or that this kid has finished building.
function partnersFor(profileId) {
  return db.prepare(`
    SELECT c.* FROM characters c
    WHERE json_extract(c.exercise, '$.status') = 'ready' AND (
      c.partner_for_all = 1 OR (
        EXISTS (SELECT 1 FROM pieces p WHERE p.character_id = c.id)
        AND NOT EXISTS (
          SELECT 1 FROM pieces p LEFT JOIN unlocks u ON u.piece_id = p.id AND u.profile_id = ?
          WHERE p.character_id = c.id AND u.placed_at IS NULL
        )
      )
    ) ORDER BY c.id`).all(profileId).map(partnerDetail);
}

app.get('/api/characters/:id/exercise.glb', (req, res) => sendAsset(res, path.join(characterDir(Number(req.params.id)), 'exercise.glb')));

app.get('/api/characters/:id/lines/:line.wav', (req, res) => {
  const line = String(req.params.line);
  if (!LINE_KEY.test(line)) throw httpError(404, 'File not found');
  const file = path.join(voiceDir(Number(req.params.id)), `${line}.wav`);
  if (!fs.existsSync(file)) throw httpError(404, 'File not found');
  res.set('Cache-Control', 'private, max-age=31536000, immutable');
  res.type('audio/wav').sendFile(file);
});

// App builds before partners (0.1.9 and 0.1.10) ask for coaches.
app.get('/api/coaches', (req, res) => res.json([]));

// A kid's partner, the partners they can pick, and their exercise settings
// (hold times, speeds…). Kids may change their own; grown-ups any kid's.
// No partner picked (or it's no longer theirs) = the first one they have.
function exerciseState(p) {
  const partners = partnersFor(p.id);
  const partnerId = partners.find((x) => x.id === p.partner_id)?.id ?? partners[0]?.id ?? null;
  return { partnerId, partners, settings: safeJson(p.exercise_settings) };
}

app.get('/api/kids/:id/exercises', (req, res) => res.json(exerciseState(profileRow(Number(req.params.id)))));

app.put('/api/kids/:id/exercises', (req, res) => {
  const p = profileRow(Number(req.params.id));
  const b = req.body || {};
  if ('partnerId' in b) {
    const id = Number(b.partnerId);
    if (!partnersFor(p.id).some((x) => x.id === id)) throw httpError(400, "That partner isn't unlocked yet");
    db.prepare('UPDATE profiles SET partner_id = ? WHERE id = ?').run(id, p.id);
  }
  if (b.settings && typeof b.settings === 'object') {
    // { wait, hold, rounds } per exercise (by its slug, shared by copies of
    // it, so switching partners keeps them), merged into what's there.
    const settings = safeJson(p.exercise_settings);
    for (const [key, value] of Object.entries(b.settings)) {
      if (LINE_KEY.test(key) && value && typeof value === 'object') settings[key] = cleanSettings({ ...settings[key], ...value });
    }
    const json = JSON.stringify(settings);
    if (json.length > 20000) throw httpError(400, 'Too many settings');
    db.prepare('UPDATE profiles SET exercise_settings = ? WHERE id = ?').run(json, p.id);
  }
  res.json(exerciseState(profileRow(p.id)));
});

// ---------- grown-up side ----------

app.use('/api/parent', requireAdult);
const parent = express.Router();
app.use('/api/parent', parent);

// Home for grown-ups: each kid's brushing today and build progress.
parent.get('/overview', (req, res) => {
  const kids = db.prepare('SELECT * FROM profiles WHERE is_parent = 0 AND is_test = 0 ORDER BY sort, id').all();
  res.json(kids.map((k) => {
    const s = kidState(k.id);
    const last = db.prepare('SELECT local_date FROM brush_sessions WHERE profile_id = ? AND completed = 1 ORDER BY id DESC LIMIT 1').get(k.id);
    const ch = s.character;
    return {
      profile: s.profile,
      brushedToday: s.brushedToday,
      brushesToday: s.brushesToday,
      lastBrushed: last?.local_date ?? null,
      streak: s.streak,
      credits: s.credits,
      nextCreditAt: s.nextCreditAt,
      todayList: s.todayList,
      character: ch?.status === 'ready'
        ? {
          name: ch.name, placed: ch.pieces.filter((p) => p.placed).length, unlocked: ch.pieces.filter((p) => p.unlocked).length,
          total: ch.pieces.length, nextPiece: ch.nextPiece, nextPieceAt: ch.nextPieceAt
        }
        : ch ? { name: ch.name, status: ch.status } : null
    };
  }));
});

// Numbers from a tracking check (no pictures), kept for tuning the
// brushing detection. Only the newest 30 are kept.
parent.post('/tracking-log', (req, res) => {
  const dir = path.join(DATA_DIR, 'tracking-logs');
  fs.mkdirSync(dir, { recursive: true });
  const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${req.account.id}.json`;
  const { sensitivity, userAgent, summary, samples } = req.body;
  // Who did the check and where (only ids and the spot; names stay out of the logs).
  const kidId = Number(req.body.kidId) || null;
  const spot = TUNING_SPOTS.includes(req.body.spot) ? req.body.spot : null;
  fs.writeFileSync(path.join(dir, name), JSON.stringify({ sensitivity, userAgent, kidId, spot, summary, samples }));
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  for (const old of files.slice(0, -30)) fs.rmSync(path.join(dir, old), { force: true });
  res.json({ ok: true });
});

// What the notification side of a phone did lately (Settings -> "Send to the
// server"), kept for working out why a reminder or pin misbehaved.
parent.post('/notify-log', (req, res) => {
  const dir = path.join(DATA_DIR, 'notify-logs');
  fs.mkdirSync(dir, { recursive: true });
  const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-device${req.device.id}.json`;
  fs.writeFileSync(path.join(dir, name), JSON.stringify({ deviceId: req.device.id, accountId: req.account.id, userAgent: req.body.userAgent, status: req.body.status }, null, 1));
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  for (const old of files.slice(0, -30)) fs.rmSync(path.join(dir, old), { force: true });
  res.json({ ok: true });
});

parent.put('/settings', (req, res) => {
  const b = req.body;
  const patch = {};
  if (b.mainSeconds != null) patch.mainSeconds = clampInt(b.mainSeconds, 30, 600);
  if (b.frontSeconds != null) patch.frontSeconds = clampInt(b.frontSeconds, 0, 120);
  if (b.flossSeconds != null) patch.flossSeconds = clampInt(b.flossSeconds, 0, 300);
  if (b.flossFrom != null) patch.flossFrom = clampInt(b.flossFrom, 0, 23);
  if (b.flossUntil != null) patch.flossUntil = clampInt(b.flossUntil, 1, 24);
  if (b.hoursBetween != null) patch.hoursBetween = clampInt(b.hoursBetween, 0, 24);
  if (b.streakBrushes != null) patch.streakBrushes = clampInt(b.streakBrushes, 0, 20);
  if (b.brushSplitHour != null) patch.brushSplitHour = clampInt(b.brushSplitHour, 1, 23);
  if (b.streakBonus != null) patch.streakBonus = clampInt(b.streakBonus, 0, 100000);
  if (b.weekBonus != null) patch.weekBonus = clampInt(b.weekBonus, 0, 100000);
  if (b.dayBonus != null) patch.dayBonus = clampInt(b.dayBonus, 0, 100000);
  if (b.piecePrice != null) patch.piecePrice = clampInt(b.piecePrice, 1, 100000);
  if (['low', 'normal', 'high'].includes(b.sensitivity)) patch.sensitivity = b.sensitivity;
  if (b.showTrackingInfo != null) patch.showTrackingInfo = !!b.showTrackingInfo;
  if (b.characters != null) patch.characters = !!b.characters;
  if (b.makeItMine != null) patch.makeItMine = !!b.makeItMine;
  if (b.avatarColors && typeof b.avatarColors === 'object') {
    const rows = { ...getSettings().avatarColors };
    for (const k of AVATAR_PALETTES) {
      if (!Array.isArray(b.avatarColors[k])) continue;
      rows[k] = [...new Set(b.avatarColors[k].map((x) => String(x).toLowerCase()).filter((x) => /^#[0-9a-f]{6}$/.test(x)))].slice(0, 30);
    }
    patch.avatarColors = rows;
  }
  if (b.avatarFinishNames && typeof b.avatarFinishNames === 'object') {
    const ID = /^[\w-]{1,40}$/;
    const names = {};
    for (const [set, list] of Object.entries(b.avatarFinishNames).slice(0, 20)) {
      if (!ID.test(set) || !list || typeof list !== 'object') continue;
      for (const [id, name] of Object.entries(list).slice(0, 40)) {
        const clean = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 30);
        if (ID.test(id) && clean) (names[set] ||= {})[id] = clean;
      }
    }
    patch.avatarFinishNames = names;
  }
  if (b.weatherPlace !== undefined) {
    const place = cleanPlace(b.weatherPlace);
    if (place !== undefined) patch.weatherPlace = place;
  }
  if (b.weatherUnits === 'F' || b.weatherUnits === 'C') patch.weatherUnits = b.weatherUnits;
  const was = getSettings();
  // (Where home is stays out of the log.)
  const show = (v, k) => (k === 'weatherPlace' ? (v ? 'set' : 'none') : typeof v === 'object' ? JSON.stringify(v) : v);
  const changed = Object.keys(patch).filter((k) => JSON.stringify(patch[k]) !== JSON.stringify(was[k])).map((k) => `${k}:${show(was[k], k)}->${show(patch[k], k)}`);
  if (changed.length) logEvent('settings changed', { changed: changed.join(',') }, req);
  res.json(setSettings(patch));
});
// Places for the weather, by name or ZIP code (Settings -> Weather).
parent.get('/weather/places', async (req, res) => res.json({ places: await findPlaces(req.query.q) }));

const clampInt = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(v) || lo)));

// Accounts (stored as "profiles")

parent.get('/profiles', (req, res) => {
  const rows = db.prepare('SELECT * FROM profiles WHERE is_test = 0 ORDER BY is_parent DESC, sort, id').all();
  res.json(rows.map((p) => {
    const c = activeCharacter(p.id, { hidden: true });
    return { ...toProfile(p), characterId: c?.id ?? null, isMe: p.id === req.account.id, brushTuning: brushTuning(p) };
  }));
});

// Save (threshold > 0) or clear (threshold null) a kid's setting for one spot.
parent.put('/profiles/:id/brush-tuning/:spot', (req, res) => {
  const p = profileRow(Number(req.params.id));
  const spot = req.params.spot;
  if (p.is_parent || !TUNING_SPOTS.includes(spot)) throw httpError(400, 'Pick a kid and standing or sitting');
  const t = brushTuning(p);
  const threshold = Number(req.body?.threshold);
  if (req.body?.threshold == null) delete t[spot];
  else if (Number.isFinite(threshold) && threshold > 0) {
    const d = Number(req.body.d);
    t[spot] = {
      threshold: Math.round(Math.min(20, Math.max(1.5, threshold)) * 100) / 100,
      d: Number.isFinite(d) && d > 0 ? Math.round(Math.min(1000, d) * 10) / 10 : null,
      at: new Date().toISOString()
    };
  } else throw httpError(400, 'Bad setting');
  db.prepare('UPDATE profiles SET brush_tuning = ? WHERE id = ?').run(Object.keys(t).length ? JSON.stringify(t) : null, p.id);
  res.json(t);
});

// A grown-up account can get a PIN now, or none: then its owner picks one
// the first time they sign in.
parent.post('/profiles', (req, res) => {
  const { name, emoji, color, isParent, pin } = req.body;
  if (!String(name || '').trim()) throw httpError(400, 'Name is required');
  const pinHash = isParent && pin ? hashPin(validPin(pin)) : null;
  const r = db.prepare('INSERT INTO profiles (name, emoji, color, is_parent, pin_hash) VALUES (?, ?, ?, ?, ?)')
    .run(cleanName(name, 'Someone'), emoji || '🙂', color || '#4f8cff', isParent ? 1 : 0, pinHash);
  res.json(toProfile(profileRow(r.lastInsertRowid)));
});

parent.put('/profiles/:id', (req, res) => {
  const p = profileRow(Number(req.params.id));
  const b = req.body;
  db.prepare('UPDATE profiles SET name = ?, emoji = ?, color = ? WHERE id = ?')
    .run(cleanName(b.name, p.name), b.emoji ?? p.emoji, b.color ?? p.color, p.id);
  res.json(toProfile(profileRow(p.id)));
});

// Forgotten PIN: clear it, and the owner picks a new one at next sign-in.
parent.post('/profiles/:id/reset-pin', (req, res) => {
  const p = profileRow(Number(req.params.id));
  if (!p.is_parent) throw httpError(400, 'Kid accounts have no PIN');
  db.prepare('UPDATE profiles SET pin_hash = NULL WHERE id = ?').run(p.id);
  res.json({ ok: true });
});

parent.delete('/profiles/:id', (req, res) => {
  const p = profileRow(Number(req.params.id));
  if (p.id === req.account.id) throw httpError(400, "You can't delete the account you're signed in with");
  dropPrivateLists(p.id);
  dropPresets(p.id);
  db.prepare('DELETE FROM profiles WHERE id = ?').run(p.id);
  res.json({ ok: true });
});

// The hidden "Test kid" grown-ups act as to try the real kid screens. It
// keeps its progress between tries (per character, like a real kid) until
// it's reset, and never shows up in lists or history.
function testKid() {
  let p = db.prepare('SELECT * FROM profiles WHERE is_test = 1').get();
  if (!p) {
    const id = db.prepare("INSERT INTO profiles (name, emoji, color, is_test) VALUES ('Test kid', '🧪', '#9b5de5', 1)").run().lastInsertRowid;
    p = profileRow(id);
  }
  return p;
}

parent.get('/test-kid', (req, res) => {
  const p = testKid();
  res.json(kidState(p.id));
});

// Start acting as the test kid, building this character (keeps any progress on it).
parent.post('/test-kid', (req, res) => {
  const characterId = Number(req.body.characterId);
  if (characterRow(characterId).kind === 'partner') throw httpError(400, "That one is only an exercise partner; there's nothing to build");
  const p = testKid();
  db.transaction(() => {
    db.prepare('UPDATE profile_characters SET active = 0 WHERE profile_id = ?').run(p.id);
    db.prepare(`INSERT INTO profile_characters (profile_id, character_id, active) VALUES (?, ?, 1)
      ON CONFLICT(profile_id, character_id) DO UPDATE SET active = 1`).run(p.id, characterId);
  })();
  res.json(toProfile(p));
});

parent.post('/test-kid/reset', (req, res) => {
  const p = testKid();
  db.transaction(() => {
    db.prepare('DELETE FROM unlocks WHERE profile_id = ?').run(p.id);
    db.prepare('DELETE FROM brush_sessions WHERE profile_id = ?').run(p.id);
    db.prepare("UPDATE profile_characters SET started_at = datetime('now') WHERE profile_id = ?").run(p.id);
  })();
  res.json(kidState(p.id));
});

parent.put('/profiles/:id/character', (req, res) => {
  const profileId = profileRow(Number(req.params.id)).id;
  const characterId = req.body.characterId ? Number(req.body.characterId) : null;
  if (characterId && characterRow(characterId).kind === 'partner') throw httpError(400, "That one is only an exercise partner; there's nothing to build");
  setActiveCharacter(profileId, characterId);
  res.json({ ok: true });
});

parent.delete('/profiles/:id/progress/:characterId', (req, res) => {
  const profileId = Number(req.params.id);
  const characterId = Number(req.params.characterId);
  db.transaction(() => {
    db.prepare('DELETE FROM unlocks WHERE profile_id = ? AND piece_id IN (SELECT id FROM pieces WHERE character_id = ?)').run(profileId, characterId);
    db.prepare("UPDATE profile_characters SET started_at = datetime('now') WHERE profile_id = ? AND character_id = ?").run(profileId, characterId);
  })();
  res.json({ ok: true });
});

// Characters

function characterDetail(c) {
  const ex = c.exercise ? safeJson(c.exercise) : null;
  return {
    id: c.id, name: c.name, kind: c.kind, status: c.status, error: c.error, hasRigged: !!c.has_rigged, version: c.version,
    group: groupName(c.group_id), groupId: c.group_id ?? null, forDancing: c.kind === 'scene' ? !!c.for_dancing : undefined,
    pieces: db.prepare('SELECT id, name, node_name AS nodeName, reveal FROM pieces WHERE character_id = ? ORDER BY sort, id').all(c.id)
      .map((p) => ({ ...p, reveal: !!p.reveal })),
    dances: db.prepare('SELECT id, name, status, error FROM dances WHERE character_id = ? ORDER BY id').all(c.id),
    partner: {
      forAll: !!c.partner_for_all,
      effect: c.voice_effect,
      voice: voiceLines(c.id),
      exercise: ex && { status: ex.status, error: ex.error ?? null, version: ex.version ?? 0, animations: ex.animations ?? [] },
      canStarfish: !!(ex && starfishScript(ex))
    },
    exercises: exercisesOf(c.id)
  };
}
const characterRow = (id) => {
  const c = db.prepare('SELECT * FROM characters WHERE id = ?').get(id);
  if (!c) throw httpError(404, 'No such character');
  return c;
};

parent.get('/characters', (req, res) => {
  res.json(db.prepare('SELECT * FROM characters ORDER BY id').all().map(characterDetail));
});

const characterUpload = upload.fields([
  { name: 'pieces', maxCount: 60 }, { name: 'rigged', maxCount: 1 }, { name: 'dances', maxCount: 60 }, { name: 'exercise', maxCount: 1 },
  { name: 'picture', maxCount: 1 }
]);
const KINDS = ['build', 'dress', 'partner', 'scene'];

// Background groups ("Transformers"): made on the Backgrounds screen, each
// background in one (or none). Kids pick backgrounds by group.
const cleanGroup = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
function groupName(id) {
  return (id && db.prepare('SELECT name FROM scene_groups WHERE id = ?').get(id)?.name) || '';
}
// The group a background goes in, from groupId (or a group name, as app
// builds before the Backgrounds screen send; a new name makes the group).
// undefined: not given, leave it as it is.
function groupFrom(b) {
  if ('groupId' in b) {
    if (b.groupId === null || b.groupId === '' || b.groupId === 'null') return null;
    const g = db.prepare('SELECT id FROM scene_groups WHERE id = ?').get(Number(b.groupId));
    if (!g) throw httpError(400, 'That group is gone. Pick another.');
    return g.id;
  }
  if ('group' in b) {
    const name = cleanGroup(b.group);
    if (!name) return null;
    const had = db.prepare('SELECT id FROM scene_groups WHERE name = ?').get(name);
    return had ? had.id : Number(db.prepare('INSERT INTO scene_groups (name) VALUES (?)').run(name).lastInsertRowid);
  }
  return undefined;
}
const groupRows = () => db.prepare(`
  SELECT g.id, g.name,
    (SELECT COUNT(*) FROM characters c WHERE c.group_id = g.id AND c.kind = 'scene') AS backgrounds,
    (SELECT COUNT(*) FROM characters c WHERE c.group_id = g.id AND c.kind <> 'scene') AS characters,
    (SELECT COUNT(*) FROM songs s WHERE s.group_id = g.id) AS songs
  FROM scene_groups g ORDER BY g.name COLLATE NOCASE`).all();

parent.get('/scene-groups', (req, res) => res.json(groupRows()));

parent.post('/scene-groups', (req, res) => {
  const name = cleanGroup(req.body?.name);
  if (!name) throw httpError(400, 'Give the group a name');
  if (db.prepare('SELECT 1 FROM scene_groups WHERE name = ?').get(name)) throw httpError(409, `There's already a group called ${name}`);
  const id = Number(db.prepare('INSERT INTO scene_groups (name) VALUES (?)').run(name).lastInsertRowid);
  res.status(201).json(groupRows().find((g) => g.id === id));
});

parent.put('/scene-groups/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!db.prepare('SELECT 1 FROM scene_groups WHERE id = ?').get(id)) throw httpError(404, 'No such group');
  const name = cleanGroup(req.body?.name);
  if (!name) throw httpError(400, 'Give the group a name');
  if (db.prepare('SELECT 1 FROM scene_groups WHERE name = ? AND id <> ?').get(name, id)) throw httpError(409, `There's already a group called ${name}`);
  db.prepare('UPDATE scene_groups SET name = ? WHERE id = ?').run(name, id);
  res.json(groupRows().find((g) => g.id === id));
});

// Deleting a group keeps its backgrounds, characters and songs (and the
// kids' progress): they just have no group. Kids with it as their theme have none.
parent.delete('/scene-groups/:id', (req, res) => {
  const id = Number(req.params.id);
  db.transaction(() => {
    db.prepare('UPDATE characters SET group_id = NULL WHERE group_id = ?').run(id);
    db.prepare('UPDATE songs SET group_id = NULL WHERE group_id = ?').run(id);
    db.prepare('UPDATE profiles SET theme_id = NULL WHERE theme_id = ?').run(id);
    db.prepare('DELETE FROM scene_groups WHERE id = ?').run(id);
  })();
  res.json({ ok: true });
});

// ---------- songs to brush to ----------
// Each in a group (or none). A brush plays a random one from the group of
// the character the kid is working on; with none there, one in no group;
// with none of those either, no song.

const SONG_TYPES = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac' };
const songsDir = path.join(ASSETS_DIR, 'songs');
const songFile = (s) => path.join(songsDir, `${s.id}.${s.ext}`);
const songUpload = multer({
  dest: TMP_DIR,
  limits: { fileSize: 400 * 1024 * 1024, files: 30 },
  fileFilter: (req, file, cb) => cb(null, path.extname(file.originalname).slice(1).toLowerCase() in SONG_TYPES)
});
// Lossless files are made into m4a when they're added (see songToM4a).
const SONG_SHRINK = new Set(['flac', 'wav']);
const songOut = (s) => ({ id: s.id, name: s.name, groupId: s.group_id ?? null, group: groupName(s.group_id), version: s.version });
const songRow = (id) => {
  const s = db.prepare('SELECT * FROM songs WHERE id = ?').get(id);
  if (!s) throw httpError(404, 'No such song');
  return s;
};
// A file name as a song name: "03 - Roll Out (Remix).mp3" -> "Roll Out (Remix)".
const songName = (file) => path.basename(file, path.extname(file)).replace(/[_]+/g, ' ')
  .replace(/^\d{1,3}[\s.-]+(?=\S)/, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Song';

// Something a grown-up changed, marked "New" for the kids by hand: { kind, item }.
parent.post('/news', (req, res) => {
  const { kind, item } = req.body || {};
  if (!NEWS_KINDS.includes(kind) || kind === 'songgroup' || !String(item ?? '')) throw httpError(400, 'Mark what as new?');
  markNew(kind, String(item).slice(0, 120));
  res.json({ ok: true });
});

parent.get('/songs', (req, res) => {
  res.json(db.prepare('SELECT * FROM songs ORDER BY name COLLATE NOCASE, id').all().map(songOut));
});

// One or more song files ('songs'), all into one group (groupId, '' for none).
parent.post('/songs', songUpload.array('songs', 30), async (req, res) => {
  const files = req.files || [];
  const made = [];
  try {
    if (!files.length) throw httpError(400, 'Pick a song file (MP3, M4A, OGG, WAV or FLAC)');
    const groupId = groupFrom(req.body) ?? null;
    const ready = [];
    for (const f of files) {
      let ext = path.extname(f.originalname).slice(1).toLowerCase();
      let file = f.path;
      if (SONG_SHRINK.has(ext)) {
        const started = Date.now();
        file = `${f.path}.m4a`;
        made.push({ path: file });
        try {
          await songToM4a(f.path, file);
        } catch {
          throw httpError(400, `"${songName(f.originalname)}" couldn't be read, so no songs were added`);
        }
        logEvent('song made smaller', { from: ext, mb: +(f.size / 1048576).toFixed(1), toMb: +(fs.statSync(file).size / 1048576).toFixed(1), ms: Date.now() - started });
        ext = 'm4a';
      }
      ready.push({ name: songName(f.originalname), ext, file });
    }
    const added = db.transaction(() => ready.map((r) => {
      const id = Number(db.prepare('INSERT INTO songs (name, group_id, ext, version) VALUES (?, ?, ?, ?)')
        .run(r.name, groupId, r.ext, newVersion()).lastInsertRowid);
      moveFile(r.file, songFile({ id, ext: r.ext }));
      markNew('song', id);
      return songOut(songRow(id));
    }))();
    res.status(201).json(added);
  } finally {
    cleanupFiles(files);
    cleanupFiles(made);
  }
});

parent.put('/songs/:id', (req, res) => {
  const s = songRow(Number(req.params.id));
  const name = String(req.body?.name ?? s.name).replace(/\s+/g, ' ').trim().slice(0, 80) || s.name;
  const groupId = groupFrom(req.body ?? {});
  db.prepare('UPDATE songs SET name = ?, group_id = ? WHERE id = ?').run(name, groupId === undefined ? s.group_id : groupId, s.id);
  res.json(songOut(songRow(s.id)));
});

parent.delete('/songs/:id', (req, res) => {
  const s = songRow(Number(req.params.id));
  db.prepare('DELETE FROM songs WHERE id = ?').run(s.id);
  fs.rmSync(songFile(s), { force: true });
  res.json({ ok: true });
});

// The song file, for anyone signed in (kids play them while brushing).
app.get('/api/songs/:id/file', (req, res) => {
  const s = songRow(Number(req.params.id));
  const file = songFile(s);
  if (!fs.existsSync(file)) throw httpError(404, 'File not found');
  res.set('Cache-Control', 'private, max-age=31536000, immutable');
  res.type(SONG_TYPES[s.ext] || 'application/octet-stream').sendFile(file);
});

// A background: the picture, made a sensible size for the tablets (turned
// the right way up), kept as scene.jpg. It's cut into SCENE_PIECES jigsaw
// pieces in the app (the shapes come from the background's id, so they never
// change); here the pieces are just rows to unlock and place, in a random
// order.
const SCENE_ROWS = 3;
const SCENE_COLS = 3;
async function savePicture(characterId, file) {
  try {
    const dir = characterDir(characterId);
    fs.mkdirSync(dir, { recursive: true });
    await sharp(file.path).rotate().resize(1920, 1920, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' }).jpeg({ quality: 86, mozjpeg: true }).toFile(path.join(dir, 'scene.tmp'));
    fs.renameSync(path.join(dir, 'scene.tmp'), path.join(dir, 'scene.jpg'));
    db.transaction(() => {
      if (!db.prepare('SELECT COUNT(*) AS n FROM pieces WHERE character_id = ?').get(characterId).n) {
        const cells = [];
        for (let r = 0; r < SCENE_ROWS; r++) for (let col = 0; col < SCENE_COLS; col++) cells.push([r, col]);
        for (let i = cells.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [cells[i], cells[j]] = [cells[j], cells[i]];
        }
        cells.forEach(([r, col], i) => db.prepare('INSERT INTO pieces (character_id, name, sort, node_name) VALUES (?, ?, ?, ?)')
          .run(characterId, `Piece ${i + 1}`, i, `${r},${col}`));
      }
      db.prepare("UPDATE characters SET status = 'ready', error = NULL, version = ? WHERE id = ?").run(newVersion(), characterId);
    })();
  } catch (e) {
    if (!db.prepare('SELECT 1 FROM characters WHERE id = ?').get(characterId)) return; // deleted while it got ready
    console.error('background picture', characterId, e);
    db.prepare("UPDATE characters SET status = 'error', error = ? WHERE id = ?").run("That picture couldn't be read. Try a JPG or PNG.", characterId);
  } finally {
    cleanupFiles([file]);
  }
}

parent.post('/characters', characterUpload, (req, res) => {
  const files = req.files || {};
  const pieces = files.pieces || [];
  const kind = KINDS.includes(req.body.kind) ? req.body.kind : 'build';
  if (!String(req.body.name || '').trim()) { cleanup(req); throw httpError(400, 'Name is required'); }
  if (kind === 'partner' && !files.exercise?.[0]) { cleanup(req); throw httpError(400, 'Add the exercise model (.glb)'); }
  if (kind === 'scene') {
    if (!files.picture?.[0]) { cleanup(req); throw httpError(400, 'Add the picture (JPG or PNG)'); }
    let groupId;
    try { groupId = groupFrom(req.body) ?? null; } catch (e) { cleanup(req); throw e; }
    const forDancing = req.body.forDancing === '0' || req.body.forDancing === 'false' ? 0 : 1;
    const id = db.prepare("INSERT INTO characters (name, kind, status, group_id, for_dancing) VALUES (?, 'scene', 'processing', ?, ?)")
      .run(String(req.body.name).trim().slice(0, 60), groupId, forDancing).lastInsertRowid;
    markNew('character', id);
    cleanupFiles([...pieces, ...(files.rigged || []), ...(files.dances || []), ...(files.exercise || [])]);
    enqueue([() => savePicture(id, files.picture[0])]);
    return res.status(202).json(characterDetail(characterRow(id)));
  }
  if (kind !== 'partner' && !pieces.length) { cleanup(req); throw httpError(400, 'Add at least one piece (.glb)'); }
  // A partner-only character has nothing to build, so it's ready straight away.
  const id = db.prepare('INSERT INTO characters (name, kind, status, partner_for_all) VALUES (?, ?, ?, ?)')
    .run(String(req.body.name).trim().slice(0, 60), kind, kind === 'partner' ? 'ready' : 'processing', kind === 'partner' ? 1 : 0).lastInsertRowid;
  if (kind !== 'partner') markNew('character', id);
  const jobs = [];
  if (kind !== 'partner') {
    jobs.push(...addPieces(id, pieces), () => rebuild(id));
  } else {
    cleanupFiles(pieces);
  }
  if (files.rigged?.[0]) jobs.push(...riggedJobs(id, files.rigged[0]));
  jobs.push(...danceJobs(id, files.dances || []));
  if (files.exercise?.[0]) jobs.push(...exerciseJobs(id, files.exercise[0]));
  enqueue(jobs);
  res.status(202).json(characterDetail(characterRow(id)));
});

parent.put('/characters/:id', (req, res) => {
  const c = characterRow(Number(req.params.id));
  const b = req.body;
  db.transaction(() => {
    // A partner-only character stays one (it has no pieces to build).
    const kind = c.kind !== 'partner' && c.kind !== 'scene' && (b.kind === 'dress' || b.kind === 'build') ? b.kind : c.kind;
    const groupId = groupFrom(b);
    db.prepare('UPDATE characters SET name = ?, kind = ?, group_id = ? WHERE id = ?').run(
      String(b.name ?? c.name).trim().slice(0, 60) || c.name, kind, groupId === undefined ? c.group_id ?? null : groupId, c.id);
    if (c.kind === 'scene' && 'forDancing' in b) db.prepare('UPDATE characters SET for_dancing = ? WHERE id = ?').run(b.forDancing ? 1 : 0, c.id);
    // pieces: full list in the new unlock order, with names and which are
    // body parts (dress up reveals those instead of placing them)
    (b.pieces || []).forEach((p, i) => {
      const named = pieceName(String(p.name || '').trim().slice(0, 60) || 'Piece');
      db.prepare('UPDATE pieces SET name = ?, sort = ?, reveal = ? WHERE id = ? AND character_id = ?')
        .run(named.name, i, named.reveal || p.reveal ? 1 : 0, Number(p.id), c.id);
    });
  })();
  res.json(characterDetail(characterRow(c.id)));
});

parent.delete('/characters/:id', (req, res) => {
  const c = characterRow(Number(req.params.id));
  db.prepare('DELETE FROM characters WHERE id = ?').run(c.id);
  fs.rmSync(characterDir(c.id), { recursive: true, force: true });
  fs.rmSync(voiceDir(c.id), { recursive: true, force: true });
  res.json({ ok: true });
});

// Exercise partner: the exercise model, what each animation is for, pause
// marks, open to everyone or not, and the voice.

parent.post('/characters/:id/exercise', upload.single('exercise'), (req, res) => {
  const c = characterRow(Number(req.params.id));
  if (!req.file) throw httpError(400, 'No .glb file received');
  enqueue(exerciseJobs(c.id, req.file));
  res.status(202).json(characterDetail(characterRow(c.id)));
});

parent.put('/characters/:id/partner', (req, res) => {
  const c = characterRow(Number(req.params.id));
  const b = req.body || {};
  if ('forAll' in b) db.prepare('UPDATE characters SET partner_for_all = ? WHERE id = ?').run(b.forAll ? 1 : 0, c.id);
  if (EFFECTS.includes(b.effect)) db.prepare('UPDATE characters SET voice_effect = ? WHERE id = ?').run(b.effect, c.id);
  res.json(characterDetail(characterRow(c.id)));
});

// Exercises

const exerciseRow = (id) => {
  const e = db.prepare('SELECT * FROM exercises WHERE id = ?').get(id);
  if (!e) throw httpError(404, 'No such exercise');
  return e;
};
const addVoiceLine = db.prepare(`INSERT INTO voice_lines (character_id, key, text) VALUES (?, ?, ?)
  ON CONFLICT(character_id, key) DO NOTHING`);

// Adds an exercise: an empty one, Hug & Starfish made from this character's
// animations, or a copy of another one (from any character). A copy keeps its
// slug, so each kid's hold time and rounds carry over, and brings the words of
// its voice lines along (to record again in this character's voice).
function addExercise(characterId, { name, emoji, copyFrom, starter }) {
  const c = characterRow(characterId);
  let script;
  let slug = Math.random().toString(36).slice(2, 10);
  let words = (key) => starterText(key);
  if (copyFrom) {
    const src = exerciseRow(Number(copyFrom));
    script = cleanScript(safeJson(src.script));
    slug = src.slug;
    name ||= src.name;
    emoji ||= src.emoji;
    const theirs = new Map(voiceLines(src.character_id).map((l) => [l.key, l.text]));
    words = (key) => theirs.get(key) ?? starterText(key);
  } else if (starter === 'starfish') {
    script = starfishScript(safeJson(c.exercise));
    if (!script) throw httpError(400, 'This character has no "get into position" animation (like Starfish_Sit_Up.L)');
    slug = 'starfish';
    name ||= 'Hug & Starfish';
    emoji ||= '⭐';
  } else {
    script = cleanScript({ scenes: [{ name: 'Start', words: '', then: 'wait' }] });
  }
  return db.transaction(() => {
    for (const key of linesUsed(script)) addVoiceLine.run(c.id, key, words(key));
    const sort = db.prepare('SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM exercises WHERE character_id = ?').get(c.id).n;
    const id = db.prepare('INSERT INTO exercises (character_id, slug, name, emoji, sort, script) VALUES (?, ?, ?, ?, ?, ?)')
      .run(c.id, slug, cleanWords(name).slice(0, 40) || 'New exercise', String(emoji || '🏃').slice(0, 8), sort, JSON.stringify(script)).lastInsertRowid;
    markNew('exercise', id);
    return id;
  })();
}

parent.get('/exercises', (req, res) => {
  res.json(db.prepare('SELECT e.id, e.name, e.emoji, e.character_id AS characterId, c.name AS characterName FROM exercises e JOIN characters c ON c.id = e.character_id ORDER BY c.id, e.sort, e.id').all());
});

parent.post('/characters/:id/exercises', (req, res) => {
  const b = req.body || {};
  const id = addExercise(Number(req.params.id), { name: b.name, emoji: b.emoji, copyFrom: b.copyFrom, starter: b.starter });
  res.status(201).json({ id, character: characterDetail(characterRow(Number(req.params.id))) });
});

parent.put('/exercises/:id', (req, res) => {
  const e = exerciseRow(Number(req.params.id));
  const b = req.body || {};
  const script = 'script' in b ? cleanScript(b.script) : cleanScript(safeJson(e.script));
  const json = JSON.stringify(script);
  if (json.length > 200000) throw httpError(400, 'That exercise is too long');
  db.prepare('UPDATE exercises SET name = ?, emoji = ?, script = ? WHERE id = ?').run(
    'name' in b ? cleanWords(b.name).slice(0, 40) || e.name : e.name,
    'emoji' in b ? String(b.emoji || '').slice(0, 8) || e.emoji : e.emoji,
    json, e.id);
  if (json !== JSON.stringify(cleanScript(safeJson(e.script)))) markNew('exercise', e.id);
  res.json(characterDetail(characterRow(e.character_id)));
});

parent.delete('/exercises/:id', (req, res) => {
  const e = exerciseRow(Number(req.params.id));
  db.prepare('DELETE FROM exercises WHERE id = ?').run(e.id);
  res.json(characterDetail(characterRow(e.character_id)));
});

parent.delete('/characters/:id/exercise', (req, res) => {
  const c = characterRow(Number(req.params.id));
  if (c.kind === 'partner') throw httpError(400, 'This one is only a partner: delete the character instead');
  db.prepare('UPDATE characters SET exercise = NULL WHERE id = ?').run(c.id);
  fs.rmSync(path.join(characterDir(c.id), 'exercise.glb'), { force: true });
  fs.rmSync(path.join(characterDir(c.id), 'src', 'exercise.glb'), { force: true });
  res.json(characterDetail(characterRow(c.id)));
});

// A background's picture swapped for another (or the same one, sharper):
// everyone's progress on its pieces is kept.
parent.post('/characters/:id/picture', upload.single('picture'), (req, res) => {
  const c = characterRow(Number(req.params.id));
  if (c.kind !== 'scene') { if (req.file) cleanupFiles([req.file]); throw httpError(400, 'Only backgrounds have a picture'); }
  if (!req.file) throw httpError(400, 'Pick a JPG or PNG picture');
  db.prepare("UPDATE characters SET status = 'processing', error = NULL WHERE id = ?").run(c.id);
  enqueue([() => savePicture(c.id, req.file)]);
  res.status(202).json(characterDetail(characterRow(c.id)));
});

parent.post('/characters/:id/pieces', upload.array('pieces', 60), (req, res) => {
  const c = characterRow(Number(req.params.id));
  if (c.kind === 'scene') { cleanupFiles(req.files || []); throw httpError(400, 'A background is cut into pieces by itself'); }
  if (!req.files?.length) throw httpError(400, 'No .glb files received');
  const splits = addPieces(c.id, req.files);
  db.prepare("UPDATE characters SET status = 'processing', error = NULL WHERE id = ?").run(c.id);
  enqueue([...splits, () => rebuild(c.id)]);
  res.status(202).json(characterDetail(characterRow(c.id)));
});

parent.delete('/pieces/:id', (req, res) => {
  const p = db.prepare('SELECT * FROM pieces WHERE id = ?').get(Number(req.params.id));
  if (!p) throw httpError(404, 'No such piece');
  db.prepare('DELETE FROM pieces WHERE id = ?').run(p.id);
  fs.rmSync(path.join(characterDir(p.character_id), 'src', 'pieces', `${p.id}.glb`), { force: true });
  const left = db.prepare('SELECT COUNT(*) AS n FROM pieces WHERE character_id = ?').get(p.character_id).n;
  if (left) {
    db.prepare("UPDATE characters SET status = 'processing', error = NULL WHERE id = ?").run(p.character_id);
    enqueue([() => rebuild(p.character_id)]);
  }
  res.json(characterDetail(characterRow(p.character_id)));
});

parent.post('/characters/:id/rigged', upload.single('rigged'), (req, res) => {
  const c = characterRow(Number(req.params.id));
  if (!req.file) throw httpError(400, 'No .glb file received');
  enqueue(riggedJobs(c.id, req.file));
  res.status(202).json(characterDetail(c));
});

parent.post('/characters/:id/dances', upload.array('dances', 60), (req, res) => {
  const c = characterRow(Number(req.params.id));
  if (!req.files?.length) throw httpError(400, 'No .glb or .fbx files received');
  enqueue(danceJobs(c.id, req.files));
  res.status(202).json(characterDetail(characterRow(c.id)));
});

parent.put('/dances/:id', (req, res) => {
  db.prepare('UPDATE dances SET name = ? WHERE id = ?').run(String(req.body.name || '').trim().slice(0, 60) || 'Dance', Number(req.params.id));
  res.json({ ok: true });
});

parent.delete('/dances/:id', (req, res) => {
  const d = db.prepare('SELECT * FROM dances WHERE id = ?').get(Number(req.params.id));
  if (d) {
    db.prepare('DELETE FROM dances WHERE id = ?').run(d.id);
    fs.rmSync(path.join(characterDir(d.character_id), 'dances', `${d.id}.glb`), { force: true });
  }
  res.json({ ok: true });
});

// A partner's voice lines

const audioUpload = multer({ dest: TMP_DIR, limits: { fileSize: 8 * 1024 * 1024, files: 1 } });

parent.put('/characters/:id/lines/:line', audioUpload.single('audio'), (req, res) => {
  const tmp = req.file?.path;
  try {
    const c = characterRow(Number(req.params.id));
    const line = String(req.params.line);
    if (!LINE_KEY.test(line)) throw httpError(400, 'Bad line name');
    if (!tmp) throw httpError(400, 'No recording received');
    const seconds = wavSeconds(tmp);
    if (!seconds) throw httpError(400, 'That recording is not a WAV file');
    moveFile(tmp, path.join(voiceDir(c.id), `${line}.wav`));
    db.prepare(`INSERT INTO voice_lines (character_id, key, text, version, seconds) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(character_id, key) DO UPDATE SET version = excluded.version, seconds = excluded.seconds`)
      .run(c.id, line, starterText(line), newVersion(), seconds);
    res.json(characterDetail(c));
  } finally {
    if (tmp) fs.rmSync(tmp, { force: true });
  }
});

// New lines: { texts: ['Hold it!', …] } -> their keys, in order.
parent.post('/characters/:id/lines', (req, res) => {
  const c = characterRow(Number(req.params.id));
  const texts = (Array.isArray(req.body?.texts) ? req.body.texts : []).map(cleanWords).slice(0, 200);
  if (!texts.length) throw httpError(400, 'No words for the new line');
  const keys = db.transaction(() => texts.map((t) => {
    const key = newLineKey();
    addVoiceLine.run(c.id, key, t);
    return key;
  }))();
  res.status(201).json({ keys, character: characterDetail(characterRow(c.id)) });
});

// The words a line says (shown on screen too, unless a scene has its own).
parent.put('/characters/:id/lines/:line/words', (req, res) => {
  const c = characterRow(Number(req.params.id));
  const line = String(req.params.line);
  if (!LINE_KEY.test(line)) throw httpError(400, 'Bad line name');
  db.prepare(`INSERT INTO voice_lines (character_id, key, text) VALUES (?, ?, ?)
    ON CONFLICT(character_id, key) DO UPDATE SET text = excluded.text`).run(c.id, line, cleanWords(req.body?.text));
  res.json(characterDetail(c));
});

parent.delete('/characters/:id/lines/:line', (req, res) => {
  const c = characterRow(Number(req.params.id));
  const line = String(req.params.line);
  if (!LINE_KEY.test(line)) throw httpError(400, 'Bad line name');
  db.prepare('DELETE FROM voice_lines WHERE character_id = ? AND key = ?').run(c.id, line);
  fs.rmSync(path.join(voiceDir(c.id), `${line}.wav`), { force: true });
  res.json(characterDetail(c));
});

// Length of a PCM WAV file in seconds, or 0 if it isn't one.
function wavSeconds(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return 0;
  let byteRate = 0;
  for (let at = 12; at + 8 <= buf.length;) {
    const id = buf.toString('ascii', at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    if (id === 'fmt ') byteRate = buf.readUInt32LE(at + 16);
    if (id === 'data') return byteRate ? Math.round((Math.min(size, buf.length - at - 8) / byteRate) * 1000) / 1000 : 0;
    at += 8 + size + (size % 2);
  }
  return 0;
}

// History & devices

parent.get('/brush-sessions', (req, res) => {
  const rows = db.prepare(`
    SELECT s.*, pr.name AS profile_name, pc.name AS piece_name, pb.name AS bonus_name,
      (SELECT COALESCE(SUM(amount), 0) FROM brush_credits bc WHERE bc.session_id = s.id AND bc.amount > 0) AS credits_earned,
      (SELECT COUNT(*) FROM brush_credits bc WHERE bc.session_id = s.id AND bc.kind = 'bonus') AS bonus_credits
    FROM brush_sessions s
    JOIN profiles pr ON pr.id = s.profile_id
    LEFT JOIN pieces pc ON pc.id = s.unlocked_piece_id
    LEFT JOIN pieces pb ON pb.id = s.bonus_piece_id
    WHERE pr.is_test = 0 AND (? IS NULL OR s.profile_id = ?)
    ORDER BY s.id DESC LIMIT 200`).all(req.query.profileId ?? null, req.query.profileId ?? null);
  res.json(rows.map((s) => ({
    id: s.id, profileId: s.profile_id, profileName: s.profile_name, date: s.local_date, finishedAt: s.finished_at,
    secondsBrushed: s.seconds_brushed, secondsPaused: s.seconds_paused, completed: !!s.completed, unlockedPiece: s.piece_name,
    bonusPiece: s.bonus_name, manual: !!s.manual,
    creditsEarned: s.credits_earned, bonusCredit: s.bonus_credits > 0,
    pausedFace: s.paused_face, pausedMotion: s.paused_motion, pausedMoving: s.paused_moving, pauseCount: s.pause_count,
    secondsFlossed: s.seconds_flossed
  })));
});

parent.get('/devices', (req, res) => {
  res.json(db.prepare(`
    SELECT d.id, d.name, d.created_at AS createdAt, d.last_seen_at AS lastSeenAt, p.name AS accountName, p.emoji AS accountEmoji
    FROM devices d LEFT JOIN profiles p ON p.id = d.profile_id ORDER BY d.id`).all()
    .map((d) => ({ ...d, isThisDevice: d.id === req.device.id })));
});

parent.delete('/devices/:id', (req, res) => {
  db.prepare('DELETE FROM devices WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ---------- processing queue ----------
// One job at a time: shrinking models is CPU-heavy and the server runs
// plenty of other things.

let queue = Promise.resolve();
function enqueue(jobs) {
  for (const job of jobs) queue = queue.then(job).catch((e) => console.error('job failed:', e));
}

// Adds a piece for each file, or for each object in a file that has several
// (every piece exported together from Blender, named after the objects).
// Returns the jobs that split those files up; run them before rebuild().
function addPieces(characterId, files) {
  const srcDir = path.join(characterDir(characterId), 'src', 'pieces');
  fs.mkdirSync(srcDir, { recursive: true });
  let sort = db.prepare('SELECT COALESCE(MAX(sort), -1) AS s FROM pieces WHERE character_id = ?').get(characterId).s;
  const addRow = (raw) => {
    const { name, reveal } = pieceName(raw);
    const id = db.prepare('INSERT INTO pieces (character_id, name, sort, node_name, reveal) VALUES (?, ?, ?, ?, ?)')
      .run(characterId, name, ++sort, 'pending', reveal ? 1 : 0).lastInsertRowid;
    db.prepare('UPDATE pieces SET node_name = ? WHERE id = ?').run(`piece_${id}`, id);
    return id;
  };
  const jobs = [];
  // Keep originals so the model can be rebuilt (new pieces, bigger budgets).
  const sorted = [...files].sort((a, b) => a.originalname.localeCompare(b.originalname, undefined, { numeric: true }));
  for (const f of sorted) {
    const objects = glbObjects(f.path);
    if (objects.length <= 1) {
      moveFile(f.path, path.join(srcDir, `${addRow(niceName(f.originalname))}.glb`));
      continue;
    }
    const outs = objects.map((o, i) => ({ index: o.index, out: path.join(srcDir, `${addRow(cleanObjectName(o.name, `Piece ${i + 1}`))}.glb`) }));
    const whole = path.join(srcDir, `whole-${Date.now()}-${outs.length}.glb`);
    moveFile(f.path, whole);
    jobs.push(async () => {
      try {
        await splitPieces(whole, outs);
        console.log(`character ${characterId}: split ${path.basename(f.originalname)} into ${outs.length} pieces`);
      } finally {
        fs.rmSync(whole, { force: true });
      }
    });
  }
  return jobs;
}

// Devices cache 3D files forever by URL (…?v=<version>), so a version must
// never repeat, even when a deleted character's id gets reused. New rows
// start at 1 ("never built"); every build gets a fresh timestamp.
let lastVersion = 0;
function newVersion() {
  lastVersion = Math.max(Date.now(), lastVersion + 1);
  return lastVersion;
}

async function rebuild(characterId) {
  const pieces = db.prepare('SELECT id, node_name FROM pieces WHERE character_id = ? ORDER BY id').all(characterId);
  const srcDir = path.join(characterDir(characterId), 'src', 'pieces');
  try {
    const t = Date.now();
    const tris = await buildCharacterModel(characterId, pieces.map((p) => ({ nodeName: p.node_name, file: path.join(srcDir, `${p.id}.glb`) })));
    const first = db.prepare('SELECT version FROM characters WHERE id = ?').get(characterId).version === 1;
    db.transaction(() => {
      // Brand-new character: unlock order bottom-up. Later rebuilds keep the
      // order the parent set.
      if (first) {
        [...pieces].sort((a, b) => tris.bottoms[a.node_name] - tris.bottoms[b.node_name])
          .forEach((p, i) => db.prepare('UPDATE pieces SET sort = ? WHERE id = ?').run(i, p.id));
      }
      db.prepare("UPDATE characters SET status = 'ready', error = NULL, version = ? WHERE id = ?").run(newVersion(), characterId);
    })();
    console.log(`character ${characterId}: ${pieces.length} pieces, ${tris.before} -> ${tris.after} triangles in ${Date.now() - t} ms`);
  } catch (e) {
    db.prepare("UPDATE characters SET status = 'error', error = ? WHERE id = ?").run(String(e.message || e), characterId);
    throw e;
  }
}

function riggedJobs(characterId, file) {
  const src = path.join(characterDir(characterId), 'src', 'rigged.glb');
  moveFile(file.path, src);
  return [async () => {
    const tris = await processRigged(characterId, src);
    db.prepare('UPDATE characters SET has_rigged = 1, version = ? WHERE id = ?').run(newVersion(), characterId);
    console.log(`character ${characterId}: rigged model ${tris.before} -> ${tris.after} triangles`);
  }];
}

// One dance per file, or one per animation in a file that has several
// (named after the animations).
function danceJobs(characterId, files) {
  return files.flatMap((f) => {
    const names = glbAnimations(f.path);
    const many = names.length > 1;
    const dances = many ? names.map((n, i) => ({ name: cleanObjectName(n, `Dance ${i + 1}`), which: i })) : [{ name: niceName(f.originalname), which: 0 }];
    let left = dances.length;
    return dances.map(({ name, which }) => {
      const id = db.prepare('INSERT INTO dances (character_id, name) VALUES (?, ?)').run(characterId, name).lastInsertRowid;
      return async () => {
        try {
          await processDance(characterId, id, f.path, which);
          db.prepare("UPDATE dances SET status = 'ready' WHERE id = ?").run(id);
        } catch (e) {
          db.prepare("UPDATE dances SET status = 'error', error = ? WHERE id = ?").run(String(e.message || e), id);
        } finally {
          if (--left === 0) fs.rmSync(f.path, { force: true });
        }
      };
    });
  });
}

// The original is kept (src/exercise.glb) so it can be shrunk again later.
// Animations named like "Starfish_Sit_Up.L" or "Wave" get their use guessed;
// uses and pause marks already set are kept when the animation is still there.
function exerciseJobs(characterId, file) {
  moveFile(file.path, path.join(characterDir(characterId), 'src', 'exercise.glb'));
  const ex = safeJson(characterRow(characterId).exercise);
  db.prepare('UPDATE characters SET exercise = ? WHERE id = ?').run(JSON.stringify({ ...ex, status: 'processing', error: null }), characterId);
  return [exerciseJob(characterId)];
}

function exerciseJob(characterId) {
  const src = path.join(characterDir(characterId), 'src', 'exercise.glb');
  const setExercise = (ex) => db.prepare('UPDATE characters SET exercise = ? WHERE id = ?').run(JSON.stringify(ex), characterId);
  return async () => {
    const before = safeJson(characterRow(characterId).exercise);
    try {
      const r = await processExercise(characterId, src);
      const names = new Set(r.animations.map((a) => a.name));
      const uses = {};
      for (const [use, name] of Object.entries(before.uses || {})) if (names.has(name)) uses[use] = name;
      for (const a of r.animations) {
        const use = guessUse(a.name);
        if (use && !uses[use]) uses[use] = a.name;
      }
      const marks = {};
      for (const [name, list] of Object.entries(before.marks || {})) if (names.has(name)) marks[name] = list;
      const ex = { status: 'ready', error: null, version: newVersion(), animations: r.animations, uses, marks };
      setExercise(ex);
      // A first model with "get into position" animations starts out with Hug & Starfish to edit.
      const none = !db.prepare('SELECT 1 FROM exercises WHERE character_id = ?').get(characterId);
      if (none && starfishScript(ex)) addExercise(characterId, { starter: 'starfish' });
      console.log(`character ${characterId}: exercise model ${r.before} -> ${r.after} triangles, ${r.animations.length} animations`);
    } catch (e) {
      setExercise({ ...before, status: 'error', error: String(e.message || e) });
    }
  };
}

// "Starfish_Sit_Up.L" -> starfish_in_left, "Starfish_Sit_Up_Rev.R" -> starfish_out_right,
// "Wave" / "Cheer" -> cheer.
function guessUse(name) {
  const n = name.toLowerCase();
  if (/wave|cheer|yay|celebrat/.test(n)) return 'cheer';
  if (!/starfish|sit/.test(n)) return null;
  const side = /(\.|_|-|\s)l$|left/.test(n) ? 'left' : /(\.|_|-|\s)r$|right/.test(n) ? 'right' : null;
  if (!side) return null;
  return `starfish_${/rev|out|back|down|undo/.test(n) ? 'out' : 'in'}_${side}`;
}

function moveFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  fs.rmSync(from, { force: true });
}

function cleanup(req) {
  for (const list of Object.values(req.files || {})) cleanupFiles(list);
}
function cleanupFiles(list) {
  for (const f of list) fs.rmSync(f.path, { force: true });
}

// ---------- web app + errors ----------

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
app.use(express.static(publicDir));
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
  const index = path.join(publicDir, 'index.html');
  if (fs.existsSync(index)) return res.sendFile(index);
  next();
});

app.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'That file is too big' : err.message });
  if (!err.status) {
    console.error(err);
    logEvent('server error', { at: `${req.method} ${req.originalUrl.split('?')[0]}`, error: String(err.message || err).slice(0, 200) }, req);
  }
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Something went wrong on the server' });
});

// Characters stuck mid-processing (server restarted) get retried.
// Dance uploads live in the temp folder until processed, so those are lost.
for (const c of db.prepare("SELECT id FROM characters WHERE status = 'processing'").all()) enqueue([() => rebuild(c.id)]);
for (const c of db.prepare("SELECT id FROM characters WHERE json_extract(exercise, '$.status') = 'processing'").all()) enqueue([exerciseJob(c.id)]);
db.prepare("UPDATE dances SET status = 'error', error = 'The server restarted before this finished. Upload it again.' WHERE status = 'processing'").run();
fs.rmSync(TMP_DIR, { recursive: true, force: true });
fs.mkdirSync(TMP_DIR, { recursive: true });

const server = app.listen(PORT, () => logEvent('server started', { version: VERSION, port: PORT }));
// A long story's video can take a while to upload (Node stops a request after 5 minutes).
server.requestTimeout = 30 * 60 * 1000;
startBackups();
// Sleep sounds: a row for each built-in, and their files made in the background.
addBuiltins();
makeBuiltins();
storiesAfterRestart();
