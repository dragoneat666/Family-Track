import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { starfishScript, starterText, linesUsed } from './exerciseScript.js';
import { pieceName } from './steps.js';

fs.mkdirSync(DATA_DIR, { recursive: true });
const raw = new DatabaseSync(path.join(DATA_DIR, 'family-track.db'));
raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

export const db = {
  prepare: (sql) => raw.prepare(sql),
  exec: (sql) => raw.exec(sql),
  // Wraps fn so that calling the result runs it inside one transaction.
  transaction: (fn) => (...args) => {
    raw.exec('BEGIN');
    try {
      const result = fn(...args);
      raw.exec('COMMIT');
      return result;
    } catch (e) {
      raw.exec('ROLLBACK');
      throw e;
    }
  }
};

// Each entry runs once, in order. Never edit a shipped migration; add a new one.
const MIGRATIONS = [
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE profiles (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    emoji TEXT NOT NULL DEFAULT '🙂',
    color TEXT NOT NULL DEFAULT '#4f8cff',
    is_parent INTEGER NOT NULL DEFAULT 0,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE devices (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_seen_at TEXT
  );

  -- kind: 'build' (snap parts together) or 'dress' (outfit pieces on an outline)
  -- status: 'processing' | 'ready' | 'error'
  CREATE TABLE characters (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'build',
    status TEXT NOT NULL DEFAULT 'processing',
    error TEXT,
    has_rigged INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE pieces (
    id INTEGER PRIMARY KEY,
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    sort INTEGER NOT NULL,
    node_name TEXT NOT NULL
  );

  CREATE TABLE dances (
    id INTEGER PRIMARY KEY,
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'processing',
    error TEXT
  );

  -- Which character each kid is working on. Progress is kept per character,
  -- so switching back and forth never loses pieces.
  CREATE TABLE profile_characters (
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    active INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (profile_id, character_id)
  );

  CREATE TABLE unlocks (
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    piece_id INTEGER NOT NULL REFERENCES pieces(id) ON DELETE CASCADE,
    unlocked_on TEXT NOT NULL,
    placed_at TEXT,
    PRIMARY KEY (profile_id, piece_id)
  );

  CREATE TABLE brush_sessions (
    id INTEGER PRIMARY KEY,
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    local_date TEXT NOT NULL,
    finished_at TEXT NOT NULL DEFAULT (datetime('now')),
    seconds_brushed INTEGER NOT NULL,
    seconds_paused INTEGER NOT NULL,
    completed INTEGER NOT NULL,
    unlocked_piece_id INTEGER REFERENCES pieces(id) ON DELETE SET NULL
  );
  CREATE INDEX brush_sessions_profile ON brush_sessions(profile_id, local_date);
  `,
  // The hidden "Test kid" parents use to try the whole kid flow.
  `ALTER TABLE profiles ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0;`,
  // Accounts: grown-ups (is_parent = 1) each get their own PIN, and every
  // device remembers which account is signed in on it. The old shared parent
  // PIN becomes a grown-up account called "Parent" (rename it in the app).
  `
  ALTER TABLE profiles ADD COLUMN pin_hash TEXT;
  ALTER TABLE devices ADD COLUMN profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL;
  INSERT INTO profiles (name, emoji, color, is_parent, pin_hash)
    SELECT 'Parent', '🧑', '#2ec27e', 1, value FROM settings
    WHERE key = 'parent_pin' AND NOT EXISTS (SELECT 1 FROM profiles WHERE is_parent = 1 AND is_test = 0);
  DELETE FROM settings WHERE key = 'parent_pin';
  `,
  // Pieces a grown-up gave by hand (brushed, but the camera didn't count it).
  `ALTER TABLE brush_sessions ADD COLUMN manual INTEGER NOT NULL DEFAULT 0;`,
  // Exercise coaches: a name, a voice effect and lines a grown-up recorded.
  // Each kid picks a coach and has their own exercise settings.
  `
  CREATE TABLE coaches (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    emoji TEXT NOT NULL DEFAULT '🤖',
    effect TEXT NOT NULL DEFAULT 'none',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE coach_lines (
    coach_id INTEGER NOT NULL REFERENCES coaches(id) ON DELETE CASCADE,
    line TEXT NOT NULL,
    version INTEGER NOT NULL,
    seconds REAL NOT NULL,
    PRIMARY KEY (coach_id, line)
  );
  ALTER TABLE profiles ADD COLUMN coach_id INTEGER REFERENCES coaches(id) ON DELETE SET NULL;
  ALTER TABLE profiles ADD COLUMN exercise_settings TEXT;
  `,
  // How hard building is: easy (outlines + snap), medium (no outlines, tap
  // Check), hard (medium + turn the pieces). Each kid picks their own.
  `ALTER TABLE profiles ADD COLUMN puzzle_level TEXT NOT NULL DEFAULT 'easy';`,
  // Exercise partners replace coaches: any character with an exercise model
  // (its own .glb with the exercise animations) can be a kid's partner, once
  // they've built it or if it's open to everyone. Its voice lines live with it.
  // kind 'partner' = only a partner, nothing to build.
  // exercise: JSON { status, error, version, animations: [{ name, seconds }],
  //   uses: { useKey: animationName }, marks: { animationName: [seconds] } }
  `
  ALTER TABLE characters ADD COLUMN partner_for_all INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE characters ADD COLUMN voice_effect TEXT NOT NULL DEFAULT 'none';
  ALTER TABLE characters ADD COLUMN exercise TEXT;
  CREATE TABLE character_lines (
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    line TEXT NOT NULL,
    version INTEGER NOT NULL,
    seconds REAL NOT NULL,
    PRIMARY KEY (character_id, line)
  );
  ALTER TABLE profiles ADD COLUMN partner_id INTEGER REFERENCES characters(id) ON DELETE SET NULL;
  `,
  // A partner's own wording for lines: JSON { lineKey: text }. Missing = the
  // app's standard wording.
  `ALTER TABLE characters ADD COLUMN phrases TEXT;`,
  // Exercises a grown-up edits like a movie: each character has its own, made
  // of scenes (see exerciseScript.js). Voice lines become a library of clips
  // with the words they say, instead of a fixed list. Hug & Starfish, which
  // used to be built in, becomes a script for every partner that had it, and
  // a kid's rounds now count both sides (old rounds counted each side).
  () => {
    db.exec(`
      CREATE TABLE voice_lines (
        character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        text TEXT NOT NULL DEFAULT '',
        version INTEGER,
        seconds REAL,
        PRIMARY KEY (character_id, key)
      );
      CREATE TABLE exercises (
        id INTEGER PRIMARY KEY,
        character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
        slug TEXT NOT NULL,
        name TEXT NOT NULL,
        emoji TEXT NOT NULL DEFAULT '⭐',
        sort INTEGER NOT NULL DEFAULT 0,
        script TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    const json = (s) => { try { return JSON.parse(s) || {}; } catch { return {}; } };
    const addLine = db.prepare(`INSERT INTO voice_lines (character_id, key, text, version, seconds) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(character_id, key) DO NOTHING`);
    for (const c of db.prepare('SELECT * FROM characters ORDER BY id').all()) {
      const phrases = json(c.phrases);
      const words = (key) => phrases[key] || starterText(key);
      const script = c.exercise ? starfishScript(json(c.exercise)) : null;
      const recorded = new Map(db.prepare('SELECT line, version, seconds FROM character_lines WHERE character_id = ?').all(c.id).map((l) => [l.line, l]));
      // Lines in the order they're used, then any others that were recorded.
      for (const key of [...linesUsed(script), ...recorded.keys()]) {
        const l = recorded.get(key);
        addLine.run(c.id, key, words(key), l?.version ?? null, l?.seconds ?? null);
      }
      if (script) {
        db.prepare("INSERT INTO exercises (character_id, slug, name, emoji, script) VALUES (?, 'starfish', 'Hug & Starfish', '⭐', ?)")
          .run(c.id, JSON.stringify(script));
      }
    }
    db.exec('DROP TABLE character_lines;');
    for (const p of db.prepare('SELECT id, exercise_settings FROM profiles WHERE exercise_settings IS NOT NULL').all()) {
      const settings = json(p.exercise_settings);
      if (settings.starfish?.rounds) {
        settings.starfish.rounds = Math.max(1, Math.ceil(settings.starfish.rounds / 2));
        db.prepare('UPDATE profiles SET exercise_settings = ? WHERE id = ?').run(JSON.stringify(settings), p.id);
      }
    }
  },
  // A kid's own brushing setting from a tracking check, per place they brush:
  // JSON { standing|sitting: { threshold, d, at } } (d = face size then).
  `ALTER TABLE profiles ADD COLUMN brush_tuning TEXT;`,
  // Dress up: body parts aren't placed, they're revealed (the kid rubs away
  // sparkly clouds). Marked by "(Body)" in the name from Blender, or by hand.
  () => {
    db.exec('ALTER TABLE pieces ADD COLUMN reveal INTEGER NOT NULL DEFAULT 0;');
    for (const p of db.prepare('SELECT id, name FROM pieces').all()) {
      const { name, reveal } = pieceName(p.name);
      if (reveal) db.prepare('UPDATE pieces SET name = ?, reveal = 1 WHERE id = ?').run(name, p.id);
    }
  },
  // Shared lists (see lists.js). Phones keep their own copy so lists work
  // without the server, which shapes these tables: ids are made on the phone,
  // every change stamps the row with the next "rev" (a phone asks for
  // everything after the last rev it saw), and deleted rows stay behind as
  // markers until phones have had time to see them.
  `
  CREATE TABLE list_sync (id INTEGER PRIMARY KEY CHECK (id = 1), rev INTEGER NOT NULL, floor INTEGER NOT NULL);
  INSERT INTO list_sync (id, rev, floor) VALUES (1, 0, 0);

  -- kind: 'store' (sections + grocery suggestions) or 'plain' (to-dos and the like)
  -- private: "Just me", only its owner sees it
  CREATE TABLE lists (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'plain',
    owner_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
    private INTEGER NOT NULL DEFAULT 0,
    sort REAL NOT NULL DEFAULT 0,
    rev INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    changed_at INTEGER NOT NULL
  );
  -- key: the standard section it started as, so the starter grocery list
  -- still knows where things go after a rename
  CREATE TABLE list_sections (
    id TEXT PRIMARY KEY,
    list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    key TEXT,
    sort REAL NOT NULL DEFAULT 0,
    rev INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    changed_at INTEGER NOT NULL
  );
  -- Times are milliseconds since 1970. remind_who: JSON { all: true } (every
  -- grown-up) or { ids: [account ids] }.
  CREATE TABLE list_items (
    id TEXT PRIMARY KEY,
    list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    section_id TEXT,
    name TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    sort REAL NOT NULL DEFAULT 0,
    checked INTEGER NOT NULL DEFAULT 0,
    checked_at INTEGER,
    checked_by INTEGER,
    added_by INTEGER,
    remind_at INTEGER,
    remind_who TEXT,
    rev INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    changed_at INTEGER NOT NULL
  );
  CREATE INDEX lists_rev ON lists(rev);
  CREATE INDEX list_sections_rev ON list_sections(rev);
  CREATE INDEX list_items_rev ON list_items(rev);
  CREATE INDEX list_items_list ON list_items(list_id);
  -- What each list has learned: which section a thing goes in there, and
  -- how often it's been put on the list (for suggestions).
  CREATE TABLE list_memory (
    list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    name TEXT NOT NULL,
    section_id TEXT,
    uses INTEGER NOT NULL DEFAULT 0,
    used_at INTEGER,
    rev INTEGER NOT NULL,
    PRIMARY KEY (list_id, key)
  );
  CREATE INDEX list_memory_rev ON list_memory(rev);
  -- Changes already applied: a phone that didn't hear back sends them again.
  CREATE TABLE list_ops (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
  -- Things pinned to one phone's notifications by whoever is signed in there.
  CREATE TABLE list_pins (
    device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    target TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (device_id, profile_id, kind, target)
  );
  `,
  // A reminder for a whole day instead of a time: it shows up quietly when
  // that day starts (remind_at is then midnight on the phone that set it).
  `ALTER TABLE list_items ADD COLUMN remind_all_day INTEGER NOT NULL DEFAULT 0;`,
  // Reminders at set times (pills morning and evening...), made by grown-ups.
  //   times     JSON ["08:00", "20:00"], the server's local time
  //   days      JSON weekdays it goes off on, 0 = Sunday
  //   who       JSON { all: true } or { groups: ['adults'|'kids'], ids: [profile ids] }
  //   each      everyone taps their own Done (else one Done counts for everyone)
  //   nudges    JSON minutes after the time to remind again while it isn't done
  //   starts_at nothing earlier than this goes out (set when it's made, and
  //             when its times, days or people change), so a reminder made at
  //             9:00 for 8:00 doesn't pop up as "late" straight away
  // reminder_done: occ is which time it was, 'YYYY-MM-DDTHH:MM' local;
  // profile_id 0 = done for everyone, else done by/for that person (each).
  `
  CREATE TABLE reminders (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    times TEXT NOT NULL,
    days TEXT NOT NULL,
    who TEXT NOT NULL,
    each INTEGER NOT NULL DEFAULT 0,
    nudges TEXT NOT NULL,
    paused INTEGER NOT NULL DEFAULT 0,
    starts_at INTEGER NOT NULL,
    created_by INTEGER,
    created_at INTEGER NOT NULL,
    changed_at INTEGER NOT NULL
  );
  CREATE TABLE reminder_done (
    reminder_id INTEGER NOT NULL REFERENCES reminders(id) ON DELETE CASCADE,
    occ TEXT NOT NULL,
    profile_id INTEGER NOT NULL DEFAULT 0,
    done_by INTEGER,
    done_at INTEGER NOT NULL,
    PRIMARY KEY (reminder_id, occ, profile_id)
  );
  `,
  // The family calendar. Days are 'YYYY-MM-DD' and times 'HH:MM', in the
  // server's local time; times are null for all-day events. end_day is the
  // last day (the same as start_day unless it spans days).
  //   kind       'event' | 'birthday' (title is then the person's name)
  //   repeat     JSON null or { every: 'day'|'week'|'month'|'year', n, by: 'date'|'weekday', until }
  //   people     JSON account ids it's about (its colour); [] = the whole family
  //   remind     JSON minutes before it starts to remind (all day: before midnight that day)
  //   remind_who JSON { groups: ['adults'] } or { ids: [grown-up ids] }
  //   sched_at   when its times or reminders last changed: reminders due before
  //              then aren't sent late
  // event_changes: one date of a repeating event skipped or changed. occ is
  // the day it would have been; data holds what's different (JSON).
  `
  CREATE TABLE events (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL DEFAULT 'event',
    title TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    place TEXT NOT NULL DEFAULT '',
    all_day INTEGER NOT NULL DEFAULT 0,
    start_day TEXT NOT NULL,
    start_time TEXT,
    end_day TEXT NOT NULL,
    end_time TEXT,
    repeat TEXT,
    people TEXT NOT NULL DEFAULT '[]',
    grownups_only INTEGER NOT NULL DEFAULT 0,
    remind TEXT NOT NULL DEFAULT '[]',
    remind_who TEXT NOT NULL,
    birth_year INTEGER,
    sched_at INTEGER NOT NULL,
    created_by INTEGER,
    created_at INTEGER NOT NULL,
    changed_at INTEGER NOT NULL
  );
  CREATE TABLE event_changes (
    event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    occ TEXT NOT NULL,
    skipped INTEGER NOT NULL DEFAULT 0,
    data TEXT NOT NULL DEFAULT '{}',
    sched_at INTEGER NOT NULL,
    PRIMARY KEY (event_id, occ)
  );
  `,
  // The family's contacts (mostly family). birthday is 'MM-DD' (birth_year
  // if known); a contact with a birthday has a birthday event on the
  // calendar (events.contact_id), kept in step both ways.
  //   phones     JSON [{ label, number }]
  //   emails     JSON [{ label, address }]
  //   profile_id this person's Family Track account, if they have one
  //   kids_name  what the kids call them ("Grandpa"), shown to kids instead of name
  //   calendar   whose calendar their birthday is on: 'everyone' | 'kids' | 'grownups' | 'none'
  //   phone_key  the phone contact it's kept up to date from (Android lookup
  //              key), on the device phone_device; null = not kept up to date
  // events.kids_only: on the kids' calendar only (a contact's birthday).
  `
  CREATE TABLE contacts (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    relation TEXT NOT NULL DEFAULT '',
    kids_name TEXT NOT NULL DEFAULT '',
    phones TEXT NOT NULL DEFAULT '[]',
    emails TEXT NOT NULL DEFAULT '[]',
    address TEXT NOT NULL DEFAULT '',
    birthday TEXT,
    birth_year INTEGER,
    note TEXT NOT NULL DEFAULT '',
    profile_id INTEGER,
    grownups_only INTEGER NOT NULL DEFAULT 0,
    calendar TEXT NOT NULL DEFAULT 'everyone',
    phone_key TEXT,
    phone_device INTEGER,
    created_by INTEGER,
    created_at INTEGER NOT NULL,
    changed_at INTEGER NOT NULL
  );
  ALTER TABLE events ADD COLUMN contact_id INTEGER;
  ALTER TABLE events ADD COLUMN kids_only INTEGER NOT NULL DEFAULT 0;
  `,
  // Which phones keep a contact in step with their own contacts: one link
  // per grown-up's phone (device), with that phone's lookup key for it.
  // (Replaces contacts.phone_key / phone_device, which held just one.)
  `
  CREATE TABLE contact_links (
    contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    device_id INTEGER NOT NULL,
    phone_key TEXT NOT NULL,
    PRIMARY KEY (contact_id, device_id)
  );
  INSERT INTO contact_links (contact_id, device_id, phone_key)
    SELECT id, phone_device, phone_key FROM contacts WHERE phone_key IS NOT NULL AND phone_device IS NOT NULL;
  UPDATE contacts SET phone_key = NULL, phone_device = NULL;
  `,
  // Who can tap Done on a reminder, like `who`: null = whoever gets it
  // (and any grown-up), else { all } / { groups, ids }.
  `ALTER TABLE reminders ADD COLUMN done_who TEXT;`,
  // Recipes. ingredients: [{ section } | { text, qty, qty2, unit, name, note }],
  // steps: [{ section } | { text }], tags: [text]. photo: a file in
  // DATA_DIR/recipes. imported_from: 'mealie:<id>', 'tandoor:<id>' or the
  // web page's address, so importing again doesn't make a second copy.
  `
  CREATE TABLE recipes (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    servings INTEGER,
    yield TEXT NOT NULL DEFAULT '',
    prep_min INTEGER,
    cook_min INTEGER,
    total_min INTEGER,
    ingredients TEXT NOT NULL DEFAULT '[]',
    steps TEXT NOT NULL DEFAULT '[]',
    notes TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]',
    source_url TEXT NOT NULL DEFAULT '',
    photo TEXT,
    imported_from TEXT UNIQUE,
    created_by INTEGER,
    created_at INTEGER NOT NULL,
    changed_at INTEGER NOT NULL
  );
  `,
  // The meal planner: a recipe (for how many) or a note ("Leftovers") for a
  // day's breakfast, lunch or dinner. Deleting a recipe takes its meals too.
  `
  CREATE TABLE meals (
    id INTEGER PRIMARY KEY,
    day TEXT NOT NULL,
    slot TEXT NOT NULL,
    recipe_id INTEGER REFERENCES recipes(id) ON DELETE CASCADE,
    note TEXT NOT NULL DEFAULT '',
    servings INTEGER,
    sort INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER,
    changed_at INTEGER NOT NULL
  );
  CREATE INDEX meals_day ON meals(day);
  `,
  // A list's color (a name from LIST_COLORS in lists.js), or null for the
  // standard look.
  `ALTER TABLE lists ADD COLUMN color TEXT;`,
  // Backgrounds (characters of kind 'scene': a picture cut into 9 jigsaw
  // pieces) belong to a group ("Transformers"), and each kid can stand their
  // characters in front of one they finished.
  `
  ALTER TABLE characters ADD COLUMN grp TEXT;
  ALTER TABLE profiles ADD COLUMN background_id INTEGER REFERENCES characters(id) ON DELETE SET NULL;
  `,
  // Background groups are their own things (made, renamed and emptied on the
  // Backgrounds screen) instead of a name typed on each background. The
  // names typed so far become groups.
  `
  CREATE TABLE scene_groups (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  ALTER TABLE characters ADD COLUMN group_id INTEGER REFERENCES scene_groups(id) ON DELETE SET NULL;
  INSERT OR IGNORE INTO scene_groups (name)
    SELECT grp FROM characters WHERE kind = 'scene' AND grp IS NOT NULL AND grp <> '' ORDER BY id;
  UPDATE characters SET group_id = (SELECT g.id FROM scene_groups g WHERE g.name = characters.grp)
    WHERE kind = 'scene' AND grp IS NOT NULL AND grp <> '';
  `,
  // Chores that earn allowance (see chores.js). A check-off (chore_done) is
  // one of the chore's times that week; each kid who did it gets a money row
  // for the chore's amount. Money taken out when a kid spends it is a money
  // row with no check-off and a minus amount. Amounts are in cents.
  `
  CREATE TABLE chores (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    times INTEGER NOT NULL DEFAULT 1,
    cents INTEGER NOT NULL DEFAULT 100,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    deleted_at TEXT
  );
  CREATE TABLE chore_done (
    id INTEGER PRIMARY KEY,
    chore_id INTEGER NOT NULL REFERENCES chores(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    done_at TEXT NOT NULL DEFAULT (datetime('now')),
    by_account INTEGER
  );
  CREATE INDEX chore_done_day ON chore_done(day);
  CREATE TABLE money (
    id INTEGER PRIMARY KEY,
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    cents INTEGER NOT NULL,
    done_id INTEGER REFERENCES chore_done(id) ON DELETE CASCADE,
    note TEXT,
    at TEXT NOT NULL DEFAULT (datetime('now')),
    by_account INTEGER
  );
  CREATE INDEX money_profile ON money(profile_id);
  CREATE INDEX money_done ON money(done_id);
  `,
  // Chores can come round on set days (JSON [0-6], Sunday = 0; null = any
  // day), have the kids who usually do them (JSON ids), and be linked to a
  // reminder. chore_asks: a linked reminder was marked Done, so that
  // grown-up's app asks whether to check the chore off too.
  `
  ALTER TABLE chores ADD COLUMN days TEXT;
  ALTER TABLE chores ADD COLUMN kids TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE chores ADD COLUMN reminder_id INTEGER REFERENCES reminders(id) ON DELETE SET NULL;
  CREATE TABLE chore_asks (
    id INTEGER PRIMARY KEY,
    chore_id INTEGER NOT NULL REFERENCES chores(id) ON DELETE CASCADE,
    reminder_id INTEGER,
    occ TEXT NOT NULL,
    account_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (chore_id, occ)
  );
  `,
  // Reminders and set-day chores can come round every so many weeks
  // (every_weeks; week_of is the Sunday of a week they're on). A chore can be
  // linked to any number of reminders (chore_reminders; the old one-reminder
  // column is moved over and left empty).
  `
  ALTER TABLE reminders ADD COLUMN every_weeks INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE reminders ADD COLUMN week_of TEXT;
  ALTER TABLE chores ADD COLUMN every_weeks INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE chores ADD COLUMN week_of TEXT;
  CREATE TABLE chore_reminders (
    chore_id INTEGER NOT NULL REFERENCES chores(id) ON DELETE CASCADE,
    reminder_id INTEGER NOT NULL REFERENCES reminders(id) ON DELETE CASCADE,
    PRIMARY KEY (chore_id, reminder_id)
  );
  CREATE INDEX chore_reminders_reminder ON chore_reminders(reminder_id);
  INSERT INTO chore_reminders (chore_id, reminder_id) SELECT id, reminder_id FROM chores WHERE reminder_id IS NOT NULL;
  UPDATE chores SET reminder_id = NULL;
  `,
  // A background picture can be one characters dance in front of (the
  // stage-like ones), or only a puzzle and phone background (pictures with
  // characters already in them).
  `
  ALTER TABLE characters ADD COLUMN for_dancing INTEGER NOT NULL DEFAULT 1;
  `,
  // Songs to brush to. Groups (scene_groups) are now for characters too, not
  // only backgrounds: a brush plays a random song from the group of the
  // character the kid is working on (or, with none there, a song in no
  // group). The file is songs/<id>.<ext> next to the 3D files.
  `
  CREATE TABLE songs (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    group_id INTEGER REFERENCES scene_groups(id) ON DELETE SET NULL,
    ext TEXT NOT NULL,
    version INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `,
  // Songs take turns: each kid works through every song in the group (pool 0
  // = the songs in no group) before any plays again, and never gets the same
  // one twice in a row (unless it's the only one).
  `
  CREATE TABLE song_rotation (
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    pool INTEGER NOT NULL,
    song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    PRIMARY KEY (profile_id, pool, song_id)
  );
  ALTER TABLE profiles ADD COLUMN last_song_id INTEGER REFERENCES songs(id) ON DELETE SET NULL;
  `,
  // The extra piece a brushing streak earns (the first brush of the day).
  `ALTER TABLE brush_sessions ADD COLUMN bonus_piece_id INTEGER REFERENCES pieces(id) ON DELETE SET NULL;`,
  // Why a brush paused, in seconds: face not seen, not enough brushing around
  // the mouth, face (head or tablet) moving; and how many separate stops.
  `
  ALTER TABLE brush_sessions ADD COLUMN paused_face REAL;
  ALTER TABLE brush_sessions ADD COLUMN paused_motion REAL;
  ALTER TABLE brush_sessions ADD COLUMN paused_moving REAL;
  ALTER TABLE brush_sessions ADD COLUMN pause_count INTEGER;
  `,
  // Brush credits: each counted brush earns one (plus bonus ones for brushes
  // in a row); kids spend one to unlock the next piece of any character.
  // amount +1 (kind brush / bonus / given) or -1 (spent, with the piece).
  `
  CREATE TABLE brush_credits (
    id INTEGER PRIMARY KEY,
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL,
    kind TEXT NOT NULL,
    session_id INTEGER REFERENCES brush_sessions(id) ON DELETE SET NULL,
    piece_id INTEGER REFERENCES pieces(id) ON DELETE SET NULL,
    character_id INTEGER REFERENCES characters(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX brush_credits_profile ON brush_credits(profile_id);
  `,
  // How long the kid flossed after this brush (flossing is once a day, in
  // the evening; null = no flossing).
  `ALTER TABLE brush_sessions ADD COLUMN seconds_flossed REAL;`,
  // The daily list (credits.js): things kids do each day for credits, and
  // each kid's marks on each day. Credits go up 100 times (a brush was 1, now
  // 100). The list starts with the grown-ups' first ballpark; all of it can
  // be changed in Kids Setup -> Credits.
  () => {
    db.exec(`
    CREATE TABLE daily_items (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      emoji TEXT,
      kind TEXT NOT NULL DEFAULT 'ask', -- ask (a kid asks, a grown-up OKs) | chore | brush_am | brush_pm
      credits INTEGER NOT NULL,
      time_label TEXT,                  -- "Before bed"
      days TEXT,                        -- JSON weekdays 0-6; null = every day
      kids TEXT,                        -- JSON profile ids; null = every kid
      sort INTEGER NOT NULL DEFAULT 0,
      created_on TEXT NOT NULL,         -- local date added: earlier days don't list it
      deleted_on TEXT                   -- local date taken off: from then on it's gone
    );
    CREATE TABLE daily_marks (
      id INTEGER PRIMARY KEY,
      item_id INTEGER NOT NULL REFERENCES daily_items(id) ON DELETE CASCADE,
      profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      day TEXT NOT NULL,
      status TEXT NOT NULL,             -- asked | no | done | skipped
      source TEXT,                      -- brush | chore | ask | grown-up
      by_account INTEGER,
      session_id INTEGER REFERENCES brush_sessions(id) ON DELETE SET NULL,
      asked_at TEXT,
      done_at TEXT,
      UNIQUE (item_id, profile_id, day)
    );
    CREATE INDEX daily_marks_kid_day ON daily_marks(profile_id, day);
    ALTER TABLE brush_credits ADD COLUMN mark_id INTEGER REFERENCES daily_marks(id) ON DELETE SET NULL;
    ALTER TABLE brush_credits ADD COLUMN day TEXT;
    ALTER TABLE brush_credits ADD COLUMN note TEXT;
    ALTER TABLE brush_credits ADD COLUMN by_account INTEGER;
    UPDATE brush_credits SET amount = amount * 100;
    `);
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const add = db.prepare('INSERT INTO daily_items (name, emoji, kind, credits, time_label, days, sort, created_on) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    [
      ['Brush teeth', '🪥', 'brush_am', 100, 'Morning', null],
      ['Homework or brain work', '📝', 'ask', 50, 'After school', '[1,2,3,4,5]'],
      ['A chore', '🧹', 'chore', 50, '', null],
      ['Exercise: arms', '💪', 'ask', 50, 'Before bed', null],
      ['Exercise: legs', '🦵', 'ask', 50, 'Before bed', null],
      ['Brush teeth', '🪥', 'brush_pm', 100, 'Before bed', null],
      ['Read for 15 minutes', '📚', 'ask', 100, 'In bed', null]
    ].forEach((x, n) => add.run(...x, n + 1, day));
  },
  // Avatars (avatars.js): VRM models made in VRoid Studio, each kid's pick,
  // and moves (animations any avatar can do).
  `CREATE TABLE avatars (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE avatar_moves (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'action', -- idle (stands like this) | action (now and then, or a tap) | dance
    type TEXT NOT NULL DEFAULT 'rig',    -- rig (bones + one animation, .glb) | vrma (VRM Animation)
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  ALTER TABLE profiles ADD COLUMN avatar_id INTEGER REFERENCES avatars(id) ON DELETE SET NULL;`,
  // An avatar's parts set (the kids' choices of colors, eye and eyebrow
  // styles and resting faces, from parts.json), and each kid's look for
  // each avatar ({ colors, slots }).
  `ALTER TABLE avatars ADD COLUMN parts TEXT;
  ALTER TABLE avatars ADD COLUMN parts_version INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE avatar_moves ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE avatar_looks (
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    avatar_id INTEGER NOT NULL REFERENCES avatars(id) ON DELETE CASCADE,
    look TEXT NOT NULL,
    PRIMARY KEY (profile_id, avatar_id)
  );`,
  // A grown-up's changes to an avatar's parts set (avatars.js): new names,
  // starting choices, hidden pieces and pictures the app took. Kept apart
  // from the parts set so a new parts zip keeps them.
  `ALTER TABLE avatars ADD COLUMN parts_edits TEXT;`,
  // Avatar pieces a kid owns (avatars.js), per avatar: bought with credits
  // (price), or free when they wore it, so a price set later doesn't take
  // it away.
  `CREATE TABLE avatar_owned (
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    avatar_id INTEGER NOT NULL REFERENCES avatars(id) ON DELETE CASCADE,
    slot TEXT NOT NULL,
    option TEXT NOT NULL,
    price INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (profile_id, avatar_id, slot, option)
  );`,
  // A kid's theme (a group: "Transformers") picks the songs they brush to,
  // instead of the group of the puzzle they're working on. Each kid starts on
  // that puzzle's group, so their songs stay the same until they pick (a 3D
  // character's group isn't a theme: its songs still come from it, as before).
  `
  ALTER TABLE profiles ADD COLUMN theme_id INTEGER REFERENCES scene_groups(id) ON DELETE SET NULL;
  UPDATE profiles SET theme_id = (SELECT c.group_id FROM profile_characters pc JOIN characters c ON c.id = pc.character_id
    WHERE pc.profile_id = profiles.id AND pc.active = 1 AND c.kind = 'scene');
  `,
  // Sleep sounds (sleep.js): the built-in ones (builtin: their key; rows
  // added by the server) and the ones a grown-up adds (a WAV loop each).
  `CREATE TABLE sleep_sounds (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    emoji TEXT NOT NULL DEFAULT '🎵',
    builtin TEXT UNIQUE,
    hidden INTEGER NOT NULL DEFAULT 0,
    sort INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL DEFAULT 0,
    bytes INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );`,
  // Bedtime stories (stories.js): a grown-up adds each one with its name,
  // author, narrator and a picture of the book. status: making (the sound
  // is being got ready), ready or failed (error says why).
  // (AUTOINCREMENT: a deleted story's number is never used again, so a new
  // one never picks up where a kid got to in the old one.)
  `CREATE TABLE stories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    author TEXT NOT NULL DEFAULT '',
    narrator TEXT NOT NULL DEFAULT '',
    cover TEXT,
    hidden INTEGER NOT NULL DEFAULT 0,
    sort INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'making',
    error TEXT,
    version INTEGER NOT NULL DEFAULT 0,
    seconds INTEGER NOT NULL DEFAULT 0,
    bytes INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );`,
  // 42: pictures a grown-up sends to the kids. Every kid sees all of them;
  // pictures_seen keeps the highest id each kid has looked past, so their
  // tile can say how many are new (AUTOINCREMENT: ids only go up).
  `CREATE TABLE pictures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    file TEXT NOT NULL,
    caption TEXT NOT NULL DEFAULT '',
    width INTEGER NOT NULL DEFAULT 0,
    height INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE pictures_seen (
    profile_id INTEGER PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
    seen_up_to INTEGER NOT NULL DEFAULT 0
  );`,
  // 43: avatar presets: an avatar in a look, kept by a kid under a name to
  // put on again (picture: the version of its picture file, 0 for none).
  `CREATE TABLE avatar_presets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    avatar_id INTEGER NOT NULL REFERENCES avatars(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    look TEXT NOT NULL,
    picture INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );`,
  // 44: the "New" marks (news.js): when a thing became new, and when each kid
  // last had it in front of them. Starts empty: what's there now isn't new.
  `CREATE TABLE news (
    kind TEXT NOT NULL,
    item TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (kind, item)
  );
  CREATE TABLE news_seen (
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    item TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (profile_id, kind, item)
  );`
];

const current = db.prepare('PRAGMA user_version').get().user_version;
for (let v = current; v < MIGRATIONS.length; v++) {
  db.transaction(() => {
    if (typeof MIGRATIONS[v] === 'function') MIGRATIONS[v]();
    else db.exec(MIGRATIONS[v]);
    db.exec(`PRAGMA user_version = ${v + 1}`);
  })();
}

const DEFAULT_SETTINGS = {
  mainSeconds: 120,
  frontSeconds: 15,
  // Flossing after brushing (camera off, the song keeps playing). 0 = none.
  // Once a day, for a brush started from flossFrom o'clock until flossUntil
  // (24 = midnight; a window can run past midnight, e.g. 20 to 2).
  flossSeconds: 45,
  flossFrom: 17,
  flossUntil: 24,
  // A finished brush counts (for credits and streaks) if it's at least
  // hoursBetween hours after the last one that counted, so morning and
  // evening both count but brushing twice in a row doesn't.
  hoursBetween: 6,
  // Credits (credits.js). A counted brush ticks the daily list's morning
  // brushing if it's before brushSplitHour o'clock, else the evening one,
  // and earns what that item is worth. Every streakBrushes-th brush in a row
  // (4th, 8th, ...) earns streakBonus more (streakBrushes 0 = no streaks);
  // both brushings ticked 7 days in a row earns weekBonus; everything on a
  // day's list done earns dayBonus. A piece of a character or background
  // costs piecePrice.
  brushSplitHour: 15,
  streakBrushes: 4,
  streakBonus: 100,
  weekBonus: 500,
  dayBonus: 100,
  piecePrice: 200,
  // 'low' | 'normal' | 'high' — how much movement counts as brushing.
  sensitivity: 'normal',
  // The 3D characters kids build and dress up (picture puzzles always
  // show). Off: kids don't see them, and their pieces are kept for later.
  characters: true,
  // Kids can change their avatar's look (Make it mine). Off: they still
  // pick an avatar and see it, in the look they have.
  makeItMine: true,
  // Avatar colors a grown-up picks for all avatars: eye, hair and clothing
  // rows. Each color in a parts set names its row (palette); kids pick from
  // that row, unless a piece is set to its own colors or none (the parts
  // viewer). An empty row: each piece's own colors.
  avatarColors: { eye: [], hair: [], clothing: [] },
  // New names for finishes (the Minecraft armor's looks), the same in every
  // avatar: { <finish set>: { <finish>: name, _name: the set's name } }.
  avatarFinishNames: {},
  // The weather on kids' My Day and My Week (weather.js): the place a
  // grown-up picked ({ name, lat, lon }, null = no weather) and 'F' or 'C'.
  weatherPlace: null,
  weatherUnits: 'F',
  showTrackingInfo: false
};

export function getSettings() {
  const out = { ...DEFAULT_SETTINGS };
  for (const { key, value } of db.prepare('SELECT key, value FROM settings').all()) {
    if (key in DEFAULT_SETTINGS) out[key] = JSON.parse(value);
  }
  return out;
}

export function setSettings(patch) {
  const upsert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  db.transaction(() => {
    for (const [key, value] of Object.entries(patch)) {
      if (key in DEFAULT_SETTINGS) upsert.run(key, JSON.stringify(value));
    }
  })();
  return getSettings();
}
