# Family Track

A family app for the house: kids' tooth brushing, home exercises, and the
grown-ups' shared lists.

- **Brushing**: the tablet's front camera checks the kid is really brushing.
  The countdown (2:00, then 0:15 for the front teeth) only moves while they
  are. Stop brushing or walk away and it just waits. Once a day, the first
  brush started in the evening (5 PM to midnight) goes on to 0:45 of
  flossing: the camera turns off and a timer runs (top teeth, then bottom)
  while the song keeps playing; that brush only counts once flossing is
  done too. Kids Setup → Brushing sets the times and hours (0 seconds turns
  flossing off) and the history marks brushes with 🧵 flossed. A tracking check done
  by a kid where they brush (standing at the sink, or sitting further
  away) can give them their own setting; with both saved, it picks by how
  big their face looks to the camera. The kid's avatar (if they have one)
  stands between the camera and the timer, a little in front of both, going
  from one move to the next (portrait: the camera on top, the avatar and the
  timer side by side under it).
- **Building**: each finished brush (at least 6 hours after the last one, so
  morning and bedtime both count) unlocks one piece of a 3D character.
  When the whole character is built, it dances. Each kid picks how hard
  building is in Settings:
  - *Easy*: drag the piece onto a faint outline and it snaps into place.
  - *Medium*: no outlines. Put the piece where you think it goes and tap
    **Check**: close enough clicks in, otherwise it wiggles and you try again
    (after three misses the outline flashes for a moment).
  - *Hard*: like medium, but pieces arrive turned and the arrows turn them back.
  The first piece of a character always works like easy, to show where it starts.
- **Exercises**: home exercises from an occupational therapist.
  - *Metronome*: a steady tick to clap along to, faster or slower by 5 beats
    a minute (each kid's speed is remembered on the device).
  - *The partner's exercises*: each exercise partner (a character) has its
    own exercises, made by a grown-up in the exercise editor (below), like
    Hug & Starfish: arms on the chest, cross the leg, sit up and hold while it
    counts, lie back as a starfish, then the other side. The wait, hold and
    number of rounds are set per kid by a grown-up.
  - *Exercise partners*: any character can be one. Kids pick their partner in
    Settings, from the characters they've finished building plus any open to
    everyone, and get that partner's exercises.
- **Calendar**: the family's appointments, practices and birthdays, with
  US holidays. A month at the top and, below it, what's on day by day.
  Events can repeat (every week, every other week, every month…) and remind
  grown-ups on their phones beforehand. More under [Calendar](#calendar).
- **My Day** (kids): a card on each kid's home screen with today's things
  and their reminders (with **Done**), what's for dinner, and what's on
  tomorrow; tap it for
  **My Week**. More under [My Day and My Week](#my-day-and-my-week).
- **Contacts**: the family's phone numbers, emails, addresses and
  birthdays. Grown-ups can call, text, email or map from there, and fill one
  in from the phone's own contacts; each grown-up's phone can stay linked
  to its own contacts (both ways, names untouched); kids can look numbers
  up. Birthdays go on the calendar by themselves, for
  everyone, just the kids, just grown-ups or nobody. More under
  [Contacts](#contacts).
- **Meals**: a planner for the week's dinners (and breakfasts and lunches
  if wanted), the family's recipes with photos and amounts that scale to
  how many are eating, imports from recipe web pages, and a button that
  puts what a recipe or the whole week needs on a grocery list. More under
  [Meals and recipes](#meals-and-recipes).
- **Lists**: the grown-ups' shared lists, one per store plus anything else
  (to-dos, packing). Store lists are sorted by section in the order you walk
  that store and suggest groceries as you type; anything can be pinned to the
  phone's notifications or given a reminder. They work with no connection
  and catch up later. More under [Lists](#lists).
- **Reminders**: things like pills, at set times on chosen days (every week,
  every other week, or every few weeks), for
  everyone or just some of the family. They pop up on phones and tablets
  with a **Done** button, and remind again a little later if nobody taps it.
  More under [Reminders](#reminders).
- **Accounts**: grown-up and kid accounts. Each device asks "Who are you?"
  once and remembers. Grown-ups sign in with their own PIN; signing in as a
  kid, or switching away from a kid's account, needs any grown-up's PIN.
  Switching is in Settings.
- **Grown-ups**: a home screen of buttons. **Calendar**, **Lists**, **Reminders**, **Contacts**, **Meals** and **Chores** are there; **Kids Setup**
  has each kid's day, then Characters, Backgrounds, Brushing (rules and
  history), Exercises and Test (brushing and building that save nothing). Accounts and
  Devices are under the gear, in Settings. Everything except brushing also
  works in a browser (the web app is served by the server itself).
- **Dark mode**: the app and the web app follow the phone's or computer's
  light/dark setting.

- **Chores**: chores that earn the kids allowance money. More under
  [Chores and allowance](#chores-and-allowance).

Later: a family tree.

## Privacy

The camera is only used on the device. Each frame is looked at in memory
(face position and how much the area around the mouth moves) and thrown
away. **No video or pictures are saved or sent anywhere**, and the face
detection model ships inside the app, so nothing is loaded from the
internet while brushing.

## How it's built

| Part | What |
|---|---|
| `server/` | Node 24, Express, SQLite (built into Node). Stores everything in `/data`. Shrinks uploaded 3D files for the tablets. |
| `app/` | React + three.js, packaged as an Android app with Capacitor. The same build is served by the server for testing in a browser. |
| `app/android/…/notify/` | The Android side of reminders and pins (alarms, notification buttons, the background check), in Java. |
| Brushing | MediaPipe face detector (BlazeFace) + movement in a patch around the mouth that follows the face. |

The app talks to the server over a private network (e.g. a VPN such as
NetBird or Tailscale). The server isn't meant to be exposed to the internet.

## Running the server

```
docker compose up -d
```

Then open `http://<server>:14200` in a browser once to create the parent PIN
(or do it from the app's first launch).

Settings by environment variable: `TZ` (when "today" starts),
`BUILD_MAX_TRIANGLES` (default 80000), `RIGGED_MAX_TRIANGLES` (50000),
`TEXTURE_SIZE` (2048). Lower them for slow tablets.

**Backups:** every night at 1:30 (and when the server starts, if there's
none from the last day) the server saves a full copy of the database in
`data/backups` as `family-track-YYYY-MM-DD.db`, and keeps two weeks of them.
To go back to one, stop the server and put it in place of
`data/family-track.db`. The 3D files and voice recordings (`data/characters`)
are not in it.

**Logs:** the server writes a line for each thing worth knowing later to its
output (`docker logs family-track`) and to `data/logs/YYYY-MM-DD.log`, kept
60 days (a new server version starts a fresh `docker logs`, the files stay).
Ids only, never names or anything typed: `kid=3` is account 3, `device=5` is
device 5 in Settings → Devices, `by=` the account that did it. Each line
starts with the date and time.

- **Brushing**: `brush start` (theme, song), `brush done` (brushed, paused,
  pauses and why: face / motion / moving seconds, flossed, which brushing it
  counted for) and `brush numbers saved` (the tracker file in
  `data/brush-logs`; the only trace of a brush stopped in its first 10
  seconds).
- **Credits**: every one earned, given, spent (puzzle pieces, avatar pieces)
  or taken back, with the kid's new total.
- **Avatars and puzzles**: looks saved, avatars, themes and backgrounds
  picked, puzzle pieces placed.
- **Downloads** of 1 MB or more (an avatar file, a move, a song, the app):
  a tablet that kept the file doesn't ask again, so a line means it really
  downloaded it.
- **Every change** anyone makes (any request that isn't a plain read), slow
  answers (5 s or more), server errors, sign-ins, new devices, wrong PINs and
  lockouts, settings changes, and the nightly backup.

## The Android app

Install it from the server: open `http://<server>:14200/download` in the
phone or tablet's browser, tap **Download the app**, and allow installing
from the browser when Android asks. When a newer build is on the server, the
app shows a green "update available" banner.

Android only installs updates signed with the same key, so pick one place to
build releases and keep that key forever.

### Building on the server (recommended)

`tools/android` is a Docker build environment (Android SDK 36, JDK 21, Node).
It needs a folder with `family-track.keystore` and `signing.env`
(`KEYSTORE_PASSWORD=…`, `KEY_ALIAS=family-track`, `KEY_PASSWORD=…`), and
writes `family-track.apk` + `version.json` to the server's `data/apk` folder:

```
docker build -t family-track-android tools/android
docker run --rm -v "$PWD:/src:ro" -v /path/to/signing:/signing:ro -v /path/to/data/apk:/out -e VERSION_CODE=1 -e VERSION_NAME=0.1.1 family-track-android
```

Raise `VERSION_CODE` on every build. Make the key once with:

```
docker run --rm -it -v /path/to/signing:/out eclipse-temurin:21 keytool -genkeypair -v -keystore /out/family-track.keystore -alias family-track -keyalg RSA -keysize 4096 -validity 36500
```

### Building on GitHub (alternative)

**Actions → Android app → Run workflow**, then download `family-track-apk`
from the run (a `v*` tag also attaches it to a release). It signs with these
repository secrets, or makes a debug APK without them:

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | the keystore file, base64-encoded (`base64 -w0 family-track.keystore`) |
| `ANDROID_KEYSTORE_PASSWORD` | the keystore password you chose |
| `ANDROID_KEY_ALIAS` | `family-track` |
| `ANDROID_KEY_PASSWORD` | the key password (same as the keystore password if you pressed Enter) |

Either way, keep the keystore and its password somewhere safe (a password
manager) and out of git.

## Adding characters

Kids Setup → **Characters** → Add. Upload:

1. **Pieces**: one `.glb` from Blender with each piece as its own object
   (the pieces are named after the objects), or one `.glb` per piece. All
   exported from the whole model *without moving them*, so each piece
   already sits where it belongs. They unlock bottom-up at first (feet
   first, head last); reorder as you like.
2. **Dancing model** (optional): the rigged `.glb`.
3. **Dances** (optional): animation `.glb` files made for the same rig
   (e.g. Meshy/Mixamo exports); a file with several animations becomes one
   dance each. Only the motion is kept.

Big files are fine. The server shrinks them (merges the pieces into one
file, WebP textures, simplified meshes, meshopt compression) and keeps the
originals so it can rebuild them later.

Kind **Build** is for things that snap together (a robot): every piece is
dragged on, bought a piece at a time with credits. **Exercise partner only** has nothing to
build: just the exercise model.

**Dress up** is for people. Clothes are dragged on like pieces, but body
parts are *uncovered*: once the clothes before them are on, the camera
zooms in on each body part in turn, it shows up under sparkly clouds in its
exact shape, and the kid rubs the clouds away with a finger (it takes a few
swipes). Body parts next to each other in the unlock order come with the same
unlock, so for example:

| Unlock | Gets |
|---|---|
| 1 | Shorts |
| 2 | Stomach, legs (uncovered) |
| 3, 4 | Left boot, right boot |
| 5 | Top |
| 6 | Hands, head (uncovered) |
| 7 | Braid |

Name a body part with `(Body)` in Blender (`Stomach (Body)`, `Left Leg [body
part]`) and it's marked as one for you (the tag is left out of its name), or
tick **Body part** next to it on the character's page. Set the order there
too: each piece shows which unlock gets it.

### Kids pick their own character

Every Build and Dress up character is open to every kid. The kid home has a
**Characters** button showing each one as a picture of how far that kid got
(finished pieces drawn for real, the rest as the faint outline), marked
Unlocked (finished), the one they're on now, new pieces waiting, or locked.
Tapping one shows its page: **Unlock** spends credits (200 to start) on its next
piece, and **Build** / **Dress up** opens it whenever pieces are waiting. A
finished character's page plays its dances. Pieces on every character are
kept, so a kid can switch and come back. **Set as my character** (Build and
Dress up characters) picks the one they're on; unlocking a piece of one does
that too. Grown-ups can still set a kid's character in Settings → Accounts.
Backgrounds have no "working on": kids unlock and put together any of them
from the Backgrounds (or Characters) screen.

**Kids can build and dress up characters** (at the top of Kids Setup →
Characters) turns the 3D characters off for a while: kids then see only the
picture puzzles (the home button and its screen say **Backgrounds**), and can't open, pick or
unlock a Build or Dress up character. Their pieces and the one they were on
are kept for when it's turned back on.

### Credits: the daily list

Kids earn **credits** 🪙 from a **daily list**: brushing in the morning and
evening, homework, a chore, exercises, reading in bed… Each thing is worth
some credits and shows when it's meant for ("Before bed"); some are only on
some days (homework on school days) or for some kids. Credits buy the next
piece of any character or background (200 to start), on its page or right
from the brush result. Chores money stays separate.

- **Brushing ticks itself.** A brush that counts (at least the set hours
  after the last one that counted, so morning and bedtime both count but
  brushing twice in a row doesn't) ticks the morning brushing if it's before
  3 PM, the evening one after.
- **A chore** checked off in Chores ticks the "chore" thing that day (undoing
  the check-off unticks it).
- **Everything else** the kid asks for on their **Credits** screen ("I did
  it!"), today or yesterday, and a grown-up OKs it (or says not this time) on
  the grown-ups' Credits screen or from the phone notification's **Approve**
  button.

Bonuses on top: everything on a day's list done (or marked "not today") +100;
every 4th brush in a row (each within 17 hours of the last: no morning or
bedtime brush missed) +100; both brushings 7 days in a row +500. Unticking
something takes back what it earned, and that day's or week's bonus.

The kid's Credits screen shows their credits, the day's list (back through
the last 60 days), the streak and week lines, and what they earned and
spent. The grown-ups' **Credits** screen (on Home) has the asks waiting for an
OK, each kid's list on any day to tick, mark "not today" or undo (ticking a
brushing counts as a brush), **Give or take** credits with a note, each kid's
history, and the list itself: add, change, reorder or take things off (from
today on; earlier days keep them and what they earned). **Bonuses + prices**
sets the bonuses, the piece price and the morning/evening hour. The
grown-ups' overview in Kids Setup shows each kid's credits, today's list and
brushes in a row, with **Tick a brushing** for a brush the camera didn't
count.

### Backgrounds (picture puzzles)

A background is a picture the kids put together as a jigsaw. They live in
Kids Setup → **Backgrounds**, in groups: make a group (like "Transformers";
kids see backgrounds by group), then **Add a background** in it with a name
and the picture (JPG or PNG; the server makes it 1920 px on its longest side
and turns it the right way up). A background's page moves it to another group (or
none), gives it a new picture or deletes it. Renaming a group renames it for
the kids too; deleting a group keeps its backgrounds, in no group. The app cuts it into 9 jigsaw pieces (3 × 3). The shapes come from the
background's id, so they're the same every time and on every tablet.

Kids unlock its pieces with credits on its page, the same as a
character's. The pieces wait next to the frame. Drag one close
to where it goes and it clicks in. Easy shows the picture faintly in the
frame. Medium shows only the shapes. Hard hands pieces out turned, and a tap
turns one.

A finished background can go behind any finished character: **Put it behind
my characters** on its page, or the 🖼️ button when
looking at a finished character (pick from the finished ones by group, or
none). A new picture for a background keeps everyone's pieces.

In the Android app, any finished background can also be the phone's or
tablet's own background: **📱 Make it my background** on its page, then
**Home screen**, **Lock screen** or **Both**. Kids do this themselves; there's
no permission to give. Tall pictures fill a phone best (wide ones are cropped
from the middle). Some phones put their own lock screen over it (Samsung's
dynamic lock screen, say) until that's turned off.

### Avatars

Each kid's own character, standing about in front of their background like a
video game character: it breathes, shifts its weight, blinks, looks around
and follows you with its eyes, and every so often waves, jumps, spins, runs
on the spot, stretches, claps, bows or dances. Tapping it makes it do
something, swiping turns it around, and a row of buttons does each move.

Avatars are VRM models: make one in VRoid Studio (free, Windows and Mac) and
use **Export → Export as VRM** (VRM 0.x and 1.0 both work). Kids Setup →
**Avatars** adds them (**＋ Add avatar** with the .vrm file; the name comes
from the file unless you type one), shows one moving with buttons to try
each move, and has **Rename**, **New file** (kids keep it) and **Delete**.
**Who has which** picks each kid's; the first avatar is everyone's until
then. Kids get a **My avatar** button on their home screen once there's at
least one avatar, and can change theirs (🔁) and their background (🖼️, the
same one their characters stand in front of) there.

The built-in moves work on any avatar. **Moves** adds more: Mixamo
animations (pick any character on Mixamo, then **Download → FBX, Without
Skin**), .glb animations, VRM Animations (.vrma), or **Copy a character's
dance**. They're fitted to each avatar's own size and shape. A move is
**Standing about** (how avatars stand around, instead of the built-in
breathing and swaying), **Now and then** (done at random and when tapped)
or **Dance**; the last two also get a button on the kid's screen. The files
are kept with the 3D files (not in the nightly database backup).

#### Make it mine (parts sets)

An avatar can come with a **parts set** so kids can change how it looks:
colors (skin, hair, eyes, eyebrows), eye and eyebrow styles, and a resting
face (smile, grin, …). Kids tap **✏️ Make it mine** on their Avatar screen:
a tab per part, with pictures to pick from and color swatches; the avatar
wears each choice straight away (close up on its face for the face parts),
and **Save** keeps it. Each kid's look is kept per avatar. **Kids can use
Make it mine** (at the top of Kids Setup → Avatars) hides the button for a
while; kids keep the look they have.

Pieces can cost credits: **🪙 Price** on a piece in the parts viewer (0 =
free). Free pieces and each group's starting choice are every kid's straight
away; a piece with a price shows 🔒 and its price in Make it mine. Kids can
try it on, and **Buy it** spends their credits (the same credits as
puzzle pieces); they can only save a look with pieces that are theirs.
Colors are free. What a kid owns is kept per avatar, and a piece they have
(bought, or worn while it was free) stays theirs if its price changes.

**⭐ Presets** (on the Avatar screen, and **Save as preset** in Make it mine)
keep the avatar as it's dressed now under a name, with a picture the app takes
of it. Tapping a preset puts it back on: the avatar and its look. A piece that
isn't theirs any more is left off, and it says which. Each kid has their own,
up to 30, and can rename and delete them.

A parts set is a zip of a folder holding `parts.json` and its pictures
(made in the avatar design work for each base avatar). Add it with the
avatar (**Parts (.zip)** next to the .vrm) or later with **Add parts** /
**New parts**; **No parts** takes it off (kids' choices are kept). The app
checks it and says if a material it names isn't in the avatar. In
`parts.json` (format `family-track-avatar-parts`):

- `colors`: `{ id, label, materials: [names], default, swatches: [hex] }`.
  A color is a tint multiplied into those materials' color and shade color;
  `#ffffff` leaves the file's own color, and tints only darken. A color
  with `onlyWith: { slot, option }` belongs to one piece of clothing: its
  swatches show on that slot's tab while that option is picked (it's put on
  either way). Kids who saved before a color was added get its `default`.
  `palette: "eye" | "hair" | "clothing"` makes kids pick from that row of
  the grown-up's **🎨 Avatar colors** (Kids Setup -> Avatars, one set for
  every avatar) instead of its own swatches; an empty row means its own.
- A tab color: `{ id, label, slot, palette, byOption: { <option>: {
  materials, default, swatches, locked } } }`, one color for a slot (the
  id is usually the slot's), kept when the kid wears another piece there.
  Each piece has its own materials, and its `default` is the tint that
  gives its painted look: a piece shows it until the kid picks a color on
  that tab, and always when it's locked (`locked: true` starts it that
  way). A piece not listed has no color. The parts viewer sets each piece
  to the avatar colors, its own swatches, or 🔒 no color change, and each
  whole color with a palette to its row or its own swatches.
- `finishes`: `[{ id, label, options: [{ id, label, swatch }] }]`, the looks
  one piece comes in (the Minecraft armor in diamond, copper, iron and gold).
  Each look is a show option of its own, with its own price and picture,
  that has the look's id and `finish: "<set id>"`; kids see one piece with a
  row of swatches (the `swatch` color and the name) under it. A finish has no
  tab color (not in `byOption`). The grown-up can rename the looks on the
  Avatars page (one name for every avatar) but not add any. A set with
  `row: "<word>"` shows its looks as word buttons after that word, not
  color dots (the flame sword: "Where": In hand, open / At hip, closed), and
  `samePrice: true` makes it one piece with one price: a price set on one
  look is set on all of them, and buying one look buys them all.
- A show option's `swaps: { "<slot>": { "<option>": "<other option>" } }`:
  while it shows, that slot shows the other option (its parts, moves and
  arm limits) in place of the kid's choice, which is kept and comes back
  when the piece comes off; the swapped choice can't be picked meanwhile
  (the Minecraft chests show the flame sword in the hand, not at the hip,
  where it would stick through them).
- A show option's `moves` change what the avatar does while it shows:
  `{ "<built-in action>": false }` leaves it out (no button, not at
  random); `{ "<built-in action>": "<file>.vrma" }` plays that file from the
  zip in its place (same button, name and face); `{ "<new id>": { file,
  label } }` adds an action of its own. The files are kept with the parts
  set and arm limits apply to them too. Expressions a file moves (a
  custom one like the sword's `swordHand`, or a face like `angry`) play
  with it and go back to 0 when it ends, is cut short, or the piece comes
  off. On the brushing screen, which leaves little room at the sides, the
  camera makes room for what's worn standing about (a sword held out).
- A show option's `loop: "<file>.vrma"` plays over and over while it shows
  (the wings' flutter). Only its expressions are used. A move that sets the
  same expressions (Fly) fades in over it and back out again, and they go
  back to 0 when the piece comes off.
- A show option's `hides: ["<slot>"]` takes those slots off while it's worn
  (the Minecraft chest hides the top, so nothing shows through); picking
  something in one of them takes the piece off instead, back to its slot's
  `none`.
- `slots` with `kind: "texture"`: `{ id, label, material, default, preview,
  options: [{ id, label, texture, thumb }] }`, another picture on that
  material (and its outline). `preview` names a color shown on the same tab.
- `slots` with `kind: "restingFace"`: options with `restingFace: { morph
  name: weight }`, face shapes held all the time and faded out while the
  avatar blinks, smiles or talks.
- `slots` with `kind: "show"`: options with `node`, the name of a part of
  the avatar (a hairstyle's or a piece of clothing's group node, `Hair_<id>`,
  `Top_<id>`). The chosen one shows and the other options' parts hide. Kids'
  looks keep only the option id. An option's `colliderGroups` (names of
  the file's spring bone collider groups, like the hoodie's hood) only push
  swinging hair while that option is picked. `nodes: [names]` shows several
  parts together (`node` is the first); a part two options name stays on
  when switching between them, and a part inside another option's part shows
  only while both are picked (sleeves under armor arms).
- A show option's `armLimit: { leftShoulder: { maxY, unlessZ, elbowMaxY },
  rightShoulder: {…} }` rules out moves while it's worn (pieces fixed on the
  shoulders, like a chest armor's shoulder boxes). Every frame of a move is
  tried as it would play: with the elbow and wrist in the normalized
  shoulder bone's space (meters, +y up, +z forward), an elbow or wrist above
  `maxY` (unless further forward than `unlessZ`), or an elbow above
  `elbowMaxY`, rules the move out. Those moves don't play (random ones are
  picked from the rest), their buttons are hidden on the kid's avatar
  screen (the parts viewer lists them), and an added idle move that fails
  gives way to the built-in standing about.

A parts list holds up to 20 colors, 20 slots and 60 options per slot. The
upload warns and names what it had to leave out when a list is longer.

Any slot can have `focus: "face"` or `"body"`: what the creator shows on its
tab (the face close up, or the whole avatar). Without it, a slot with a tab
color or `onlyWith` colors (clothes) shows the whole avatar and other slots
the face.
A slot's `previewWith: { slot: option }` names other choices worn in its
pictures (the bottoms with the crop top, so the hoodie doesn't hide them);
an option's own `previewWith` goes on top for that option's picture.

Colors also tint the materials' emissive color (VRoid's hair shine), and
every material with a listed name (hair materials repeat per hairstyle).

Paths are relative to `parts.json`; pictures are PNG, JPEG or WebP.

**🧩 Parts** on an avatar with a parts set opens the parts viewer: the avatar
(tap a piece to put it on, try the moves, swipe to turn it) beside a tab per
group, a **🎨 Colors** tab and **🙈 Hidden pieces**. Grown-ups can:

- rename pieces, groups and colors (an empty name goes back to the parts
  set's own);
- pick a group's **⭐ starting choice** (what kids wear until they pick);
- **🙈 Hide** a piece: kids don't see it, and a kid wearing it goes back to
  the starting choice (the starting choice can't be hidden: pick another
  first). Hidden pieces can still be tried on in the viewer, and
  **Bring back** gives them back to the kids;
- take pictures: **📷** on a piece takes its picture from the way the
  avatar is turned, **📷 Take all pictures** takes every piece's from the
  front. Eyes and eyebrows close up, mouths by VRoid's mouth material, head
  pieces down to the shoulders, clothes whole. The app's picture replaces
  the parts set's one.

These changes are kept apart from the parts set (`avatars.parts_edits`,
pictures in `data/avatars/pictures/<id>/`), so **New parts** keeps them.

### Before a brush

**🪥 Brush my teeth** first opens a screen with the song that's up next and the
kid's avatar (with its preset's name). **Change** by the song lists every song
by group, the kid's own group first, to pick one for this brush; **Change** by
the avatar opens their presets. The camera and the countdown only begin with
**▶ Start brushing**. A song counts as having had its turn once the brush
starts with it.

### Songs to brush to

Kids Setup → **Songs** has music for brushing, in the same groups as
backgrounds. Characters go in a group too (**Group** on a character's
Details). Each kid picks their songs from the home screen (**🎵 Pick your
songs**, in the code a **theme**): every group that has songs in it, shown
with one of the kid's pictures from it when the group has backgrounds. Each
brush plays a random song from the kid's theme
(no theme yet: the group of the character they're working on); when that
group has no songs, a random song from **No group**; with none there either,
brushing is quiet as before. **＋ Add songs** takes several files at once (MP3, M4A, AAC,
OGG, WAV or FLAC, up to 400 MB each; FLAC and WAV are made into smaller
M4A files as they're added); the name comes from the file name and
can be changed. The song loops if it's shorter than the brush and stops while
brushing is paused. Songs take turns: each kid hears every song in the group
before one plays again, and never the same song twice in a row (unless it's
the only one). The files are kept with the 3D files (not in the nightly
database backup), and each tablet keeps a copy after the first play.

### Sleep sounds

Kids get **🌙 Sleep sounds** on their home screen: pick up to three sounds
to play together, each with its own volume, and when it turns off (15 or 30
minutes, 1 or 2 hours, with a slow fade over the last minute) or **All
night**. **Dim the screen** turns the screen black. On the tablets it plays
from a media service with a "Stop" notification, the kind Android keeps
running with the screen locked, and each sound is downloaded once and kept,
so it works offline after the first time. If Android may still put the app
to sleep to save battery, the screen offers its one-tap "let it run in the
background" question. In a browser it plays while the page is open.

The built-in sounds are made by the server (`server/src/sleepSynth.js`, no
recordings to license): ocean waves, rain, a thunderstorm, wind, a fan,
and white, pink and brown noise. Kids Setup → **🌙 Sleep sounds** can rename
or hide any of them and **＋ Add a sound** from any audio or video file:
on that device, quiet bits at the ends are cut off, it's made into a smooth
loop (the end fades into the start), as loud as the others, at most 6
minutes, then sent as a WAV. Sound files are kept with the songs (not in the
nightly database backup).

### Bedtime stories

Kids get **📖 Bedtime stories** on their home screen: a picture of each
book to pick from, then the story's own window with its name, author and
narrator, play/pause, a slider and 30-second jumps. Its **😴 Sleep timer**
is on at 20 minutes unless they pick another (off, 10, 30, 45 minutes or an
hour). It counts down only while the story plays, fades out over the last
30 seconds, then stops the story where it is: next time the window offers
**Keep listening from 20:00** or **Start over** (each kid's place in each
story is kept on the tablet). On the tablets a story plays from its own
media service (Pause/Play and Stop on its notification) next to any sleep
sounds, with the screen locked, and each story is downloaded once and kept
(the last 6 played), so it works offline after that.

Kids Setup → **📖 Stories** adds them: **＋ Add a story** takes any audio or
video file (a long video is fine, up to 2 GB) with its name, author,
narrator and a picture of the book. The server keeps only the sound
(`server/src/stories.js`, with ffmpeg): one mono AAC file, about as loud as
the other stories, roughly 30 MB an hour. That takes a minute or two for a
long video; the list shows how far along it is, and kids see the story once
it's ready. Each story can be changed (details, picture), hidden or deleted.
Story files are kept with the songs (not in the nightly database backup).

### Pictures

Kids Setup → **📸 Pictures** sends photos to the kids' tablets: **＋ Send
pictures** takes up to 30 at a time, with an optional caption for all of
them. Each is made tablet-sized on the server (at most 2048 px across, plus a
small one for the grid). Every kid sees all of them on **📸 Pictures** on
their home screen (the button shows up once there's one), newest first, with
a "new" badge until they've opened the album. A picture opens full screen;
swipe or use the arrows for the next one, swipe down to close. Kids can only
look; captions can be changed and pictures deleted from Kids Setup.

### "New" marks

Something a grown-up added shows a yellow **New** to each kid until they've had
it in front of them: on the button that leads to it (home screen, then the tab
or Change button inside) and on the thing itself. It covers songs, backgrounds
and characters, stories, sleep sounds, avatars, avatar pieces and moves,
exercises, chores and the daily list. Opening the screen that shows it clears
it for next time, and nothing stays new longer than 30 days. Hidden things
aren't new until they're shown. A parts zip marks only the pieces that weren't
in the old one, and only for kids using that avatar.

A change to a chore, a daily-list item or an exercise that kids can see marks
it again by itself. For anything else that changed, **✨** next to a song,
story, sleep sound, background or avatar piece marks it new by hand. Contacts,
the calendar, reminders and meals have no marks (Pictures has its own count).

### Each character's page

Characters shows every character as a tile; tapping one opens its page:

- **Details**: name, kind, whether every kid can pick it as a partner.
- **Build**: pieces in unlock order (with the brush that unlocks each, and
  the Body part ticks for dress up), the dancing model and dances.
- **Exercise model**: one .glb with the model, any props and every exercise
  animation (Blender: export with all actions), with a viewer to scrub
  through each animation.
- **Voice**: the partner's lines, each with its words. Record them in the
  app, add audio files, or split one long recording (from a voice tool, say)
  into lines: it finds each line by the pauses and matches them up in order.
  Pick a voice effect (robot, radio, giant, sparkly, echo). Recordings are
  trimmed and evened out on the device and stored on the server only.
  Counting (one to thirty) is used while the kid holds.
- **Exercises**: start one from scratch, make Hug & Starfish from animations
  named like `Starfish_Sit_Up.L` / `.R` and `Starfish_Sit_Up_Rev.L` / `.R`, or
  copy one from another character (same animation names, its words come along
  to record again).
- **Test**: try this one character without touching any kid's progress.
  **See it finished** shows it put together in front of any background, with
  every dance in a list to play by name; **Test building** puts it together
  from scratch at any puzzle level; **Test exercises** runs its exercises as a
  kid gets them (hold time and rounds changed there aren't saved). The 🖼️
  button swaps the background while it's showing, mid-dance too.

### The exercise editor

An exercise is a row of scenes, shown on a timeline with a preview that plays
it exactly as the kid sees it. Each scene has:

- a **move**: part of an animation (from and to, scrubbed to the spot;
  backwards if to is before from), its speed, and whether it keeps repeating;
  no move holds the last pose,
- a **voice** line from the partner's voice (or a new one made from the
  scene's words), starting when you like,
- **words** on the screen (the voice line's words unless you type others),
- **then**: go straight on, wait for the kid, or count while they hold,
  using each kid's own time or a set number of seconds.

A stretch of scenes can repeat for the kid's rounds, with scenes skipped in
the first round (like "Let's do it again!") or the last round (like a rest
before the next round). "Copy for the other side" copies scenes
with left and right swapped in the words, the animations (.L/.R) and the voice
lines. "Make voice lines from the words" and "Split one recording into the
scenes" give a whole exercise its voice in one go. Changes save by themselves.

## Lists

The **Lists** button on a grown-up's home screen. Kids don't see them.

- **Store lists** group things by section (Produce, Dairy & Eggs, …). A new
  one starts with a standard set of sections and a few hundred common
  groceries that know where they go, so typing "ban" offers Bananas and puts
  them under Produce. Each list then learns its own store: under ⋯ →
  **Sections**, drag them into the order you walk the aisles, rename them, add
  your own. Move an item to another section and that list remembers it for
  next time. A new store list can copy another list's sections.
- **Plain lists** are for everything else.
- Tapping an item checks it off and moves it to **Checked** at the bottom,
  where it stays until **Clear checked**. Adding something that's sitting in
  Checked brings it back instead of adding it twice. `milk x2` or
  `milk (the big one)` adds a note.
- **Just me** (when making a list, or under ⋯) hides a list from everyone else.
- **Color** (when making a list, or under ⋯) tints its card and its header.
- **➡️ Send to list…** (⋯ next to an item) moves it to another list (store
  lists first), into the section that list keeps it in, with its note and
  reminder. If that list already has it, the two become one.
- Everyone's phone shows a change within a second or two.

**Without the server.** Each phone keeps its own copy of the lists, so they
open and change with no connection (the VPN is off, no signal in the store).
A grown-up's phone opens straight to where it was, without asking the server
first. Changes wait on the phone and are sent when the server is in reach
again; a note at the top says so meanwhile.

**Reminders** (⋯ next to an item):

- **Pin to this phone's notifications**: it sits in the notification area
  with a **Done** button until it's checked off. A whole list can be pinned
  too (under the list's ⋯) and shows what's left. Pins are per phone, come
  back after a restart, and go away if swiped off (Android 14 and later let
  you swipe them).
- **When**: a notification with **Done** at a time, for you or for the
  grown-ups you tick. **All day** means a day with no time: it's there,
  with no sound, from the start of that day.
- **Both**: pinned with a day or time, nothing shows until then; then it
  shows up as the pin and stays. So "call them Monday" can be put in on
  Sunday and stay out of the way until Monday. Moving the time later hides
  it again until then.

Done works from the notification without opening the app. Reminders are set
as alarms on the phone itself, so they go off on time with no connection.
About every 15 minutes (as often as Android allows) the phone also checks the
server in the background, which is how a reminder someone else set for you
arrives while the app is closed. Android asks once for permission to show
notifications.

After the phone restarts, pins and alarms are put back straight away, before
it has even been unlocked (only what to show is kept where Android can read
it that early; the sign-in stays locked until the unlock, so a Done tapped
before then is sent afterwards). Settings → **Reminders and pins on this
phone** shows whether notifications are allowed, when the phone last heard
from the server, and a short list of what the notification side did lately,
which can be sent to the server (`data/notify-logs`) to work out a problem.

How it fits together, for the curious: the phone sends each change as a small
"op" and asks the server for everything after the last change it saw
(`server/src/lists.js`, `app/src/lists/store.js`); the server tells each
phone which notifications it should be showing (`GET /api/notify/plan`), and
the Java code in `app/android/…/notify/` turns that into alarms and
notifications.

## Reminders

The **Reminders** button on a grown-up's home screen, for things that happen
at the same times every day or week: pills in the morning and evening,
vitamins, feeding the dog. A grown-up makes them; nothing is made for you.

Each one has:

- **At**: one or more times of day, and **On**: every day or chosen days,
  **every week** or every 2 to 12 weeks ("Recycling" every other Monday).
  Every 2 weeks or more also says which week it starts (this week, next
  week, ...), and shows the next day it comes round.
- **Who gets it**: Everyone, or untick that to pick Adults and/or Kids, or
  untick one of those to pick its people. Groups stay groups, so someone
  added to the family later gets it too.
- **Done**: by default one Done counts for everyone, whoever taps it first.
  Or **Everyone taps their own Done**, and each person is reminded until
  they do.
- **Who can tap Done**: whoever gets it and any grown-up, or just the
  people picked (the same Everyone / Adults / Kids / people picker), say
  only grown-ups for a kid's pills: the kid is still reminded, with no Done
  button. Done only shows (and only counts) once the time has come.
- **If it isn't done**: remind again after 30 minutes and again after an
  hour (both can be changed or turned off), then stop. A notification
  nobody dealt with goes away when the next time comes round.
- **Paused**: kept, but no notifications for now.

The screen also shows today's times: who tapped Done and when, which are not
done yet, and a Done (or Undo) button for each once its time comes, for
those who can tap Done.

On the phones it works like list reminders: a week of times is set as alarms
on the phone, so they go off with no connection. Before reminding again the
phone asks the server whether someone already tapped Done somewhere else, and
if so takes the notification down instead (with no server in reach, it
reminds anyway). A kid's tablet asks once for permission to show
notifications, when the app opens there with a reminder for that kid today.
Times are in the server's time zone.

## Calendar

The **Calendar** button, first on a grown-up's home screen (it says what's
next today, or tomorrow). The calendar fills the screen:

- **The month** at the top, Sunday first, with a coloured dot under a day for
  each thing on it. Tap a day to see from there; the handle under it folds
  the month to one week. ‹ › change month; the month's name goes back to
  today.
- **What's on**, day by day from the day picked: each of the next seven days
  (with "Nothing planned" when that's so), then only the days with something
  on. All-day things come first, then by time. Something that lasts several
  days shows on each of them.
- **Today**, **+ Add** and **Show** along the bottom. Show hides or brings
  back each person's things (things for the whole family always show) and
  holidays, on that device.

Tap something for its details, and to change it, skip just that date, change
just that date (its time, place, name or note), or delete it.

An **event** has a name, who it's for (the whole family, or some of it: its
colour is the first person's), a start and end (a time, or all day; it can
last several days), how it repeats (every day, every week, every 2 weeks,
every month on the same date or on, say, the 2nd Tuesday, or every year;
**Custom…** for every 3 weeks and the like, up to 12; until a date if you
like), where, a note, and **Grown-ups only** to keep it
from the kids. A **birthday** is a name (or someone in the family), the date
(with the year they were born, to show how old they turn), every year, on an
orange card.

**Reminders** go to grown-ups' phones (all of them, or the ones picked):
by default a day before and 30 minutes before; for all-day things and
birthdays, 6 PM the evening before (or 8 AM that day, 2 days or a week
before). Like the other reminders they're alarms on the phone, set a week
ahead, so they go off with no connection; one made too late for a reminder
time doesn't pop up late. Kids see the calendar but get no reminders.

US holidays (New Year's Day, Martin Luther King Jr. Day, Valentine's Day,
Presidents' Day, St. Patrick's Day, Easter, Mother's Day, Memorial Day,
Father's Day, Juneteenth, Independence Day, Labor Day, Columbus Day,
Halloween, Veterans Day, Thanksgiving, Christmas Eve, Christmas and New
Year's Eve) are worked out by the app; nothing is stored for them.

The server works out every date (`server/src/calendar.js`); the app keeps
from a month back to about a year ahead on the device, so the calendar shows
with no server in reach, and fetches older months when you look at them.

## My Day and My Week

A kid's home screen starts with **My Day**: today's things (all day first,
then by time) and that kid's reminders for today in among them, with
**Done** to tick one off, then "Tomorrow: …". It shows the kid's own
things, the whole family's, everyone's birthdays and holidays; never
grown-ups-only ones or other people's. On a tablet held sideways it sits
beside the buttons.

Tap it for **My Week**: the next seven days, today first (outlined), with
"Nothing planned" on empty days and weekends tinted. Both refresh every few
minutes and keep the last answer on the tablet, so they still show with no
server in reach.

### The weather

Once a grown-up picks the place (Settings → **🌤️ Weather**, by town or ZIP
code), My Day shows the weather now with today's high and low and a line
on what to wear or bring ("🧥 Cold today: wear a warm coat", "☔ Rain after
2 PM: bring a raincoat"); from 5 PM on, that line is about tomorrow. Each
day in My Week has its weather, chance of rain and the same kind of line.
°F or °C is set there too. The forecast comes from
[Open-Meteo](https://open-meteo.com) (free, no account): the server asks at
most every half hour and keeps the last answer (also on disk), and phones
and tablets get it from the server. Only the town's name and a rounded spot
(about a kilometre) are kept, in the database; the server log only says the
place was set.

**Cancel** on a new or changed event, birthday, reminder, contact or recipe
asks before throwing away what was typed. Tapping outside a panel closes it
(with the same question) without tapping whatever is behind it.

## Contacts

The **Contacts** button on a grown-up's home screen: everyone in A to Z
order, with a search box (a name, who they are, or part of a number). Tap
someone for their numbers (📞 Call and 💬 Text), emails, address (🗺️ Map),
birthday and note.

📞 Call opens the phone's dialer with the number in (you still press call);
💬 Text opens the messaging app to them.

A contact has a name, who they are ("Mom's mom", "the kids' dentist"),
**what the kids call them** ("Grandpa": the kids see that instead of the
name, in Contacts and on their calendar), up to six phone numbers and four
emails, an address, a birthday (the year is optional), a note, their Family
Track account if they have one, and **Grown-ups only** to keep them from
the kids.

### Contacts and your phone's contacts (the app)

- **From my phone's contacts** (in the editor) opens the phone's own
  contact picker and fills in the one picked. The name can be changed
  before saving: the phone's "Beautiful Wife" can be "Abby" here.
- Each grown-up's phone can be **linked** to its own contact for someone
  (picked, added, or found), so the same family contact can be linked to
  two grown-ups' phones. Names are never changed either way.
- When Contacts opens, linked contacts are read again and anything the
  phone has that Family Track doesn't (a number, an email, the address,
  the birthday or its year) is filled in here. Nothing is written to the
  phone then; it says how many contacts don't match.
- **🔄 Check with my phone** (for everyone at the top, or one contact):
  fills in what either side is missing, saving to the phone too (numbers
  and emails are added, never taken away); where both have an address or a
  birthday and they differ, it shows both to pick which is right. It also
  looks up family contacts that aren't linked by their numbers (after
  switching phones, or for a contact another grown-up added), to link them,
  and lists linked ones that are no longer on the phone, to unlink.
- **📲 Add to my phone's contacts**: puts a family contact in the phone's
  contacts (its Google account, if it has one, so it goes to Google
  Contacts as usual) under the name you choose, and links it.
- **🔗 They're already on my phone**: pick them in the phone's contacts to
  link them, then it checks the two.

Android asks once to see contacts, and once more to change them. Only
contacts picked, linked or looked up by number are read, and the phone's
contacts are only changed when a grown-up asks.

A contact's **birthday goes on the calendar** by itself, every year. **On
the calendar for**: **Everyone** (the default, with a reminder to grown-ups
the evening before; change reminders on the calendar), **Just the kids**
(their My Day and My Week, no reminders), **Just grown-ups**, or **Not on
the calendar**. Changing the name or birthday on either side changes the
other; deleting the birthday on the calendar leaves the contact without
one, and deleting the contact takes the birthday away. A contact with just
a name and a birthday (a friend of the kids) is fine.

**Kids** get a 📇 button at the top of their home screen to look numbers
up: no calling or texting from there, and no emails, notes or grown-ups-only
contacts.

## Meals and recipes

The **Meals** button on a grown-up's home screen (it says what's for dinner
tonight) has two parts: **📅 Plan** and **📖 Recipes**.

### The plan

The next seven days (‹ › for other weeks), each with its dinner, or "Not
picked yet". **Breakfast and lunch too** shows those as well (they always
show on a day that has one planned). **+** adds a recipe, or something
quick: Leftovers, Easy night, Takeout, or anything typed. Tapping a planned
meal opens its recipe (at the number it's planned for), moves it to another
day or meal, changes how many it's for, or takes it off. A recipe's page
also has **📅 Plan it**.

**🛒 Add this week's meals to a grocery list** (or **🛒 Add to grocery list**
on a recipe, at the amounts shown) lists everything the recipes need, with
the same things added up ("Ground beef (2⅓ lb)", "Pasta sauce (2 jars)").
Untick what's in the house (salt, pepper and water start unticked, and so
does anything already on the list), change any line, pick the list, and add.

Kids see dinner (only dinner) in **My Day** and each day of **My Week**,
with the recipe's photo.

### Recipes

**📖 Recipes**: every recipe with its
photo, a search that also looks at ingredients and tags, and the most used
tags to tap. Recipes are kept on the device, so they open with no
connection (photos too, once seen).

A recipe shows its photo, prep/cook/total time, ingredients (headings like
"Sauce" included) and numbered steps, then notes, tags and where it's from.
**Serves −/+** (or ½× 1× 2× 3× when it doesn't say how many) changes the
amounts: "1½ cups", "375 g", "2–3 cloves". Tapping an ingredient crosses it
off while getting things out.

**+ Add** or **✏️ Change**: the name, a photo (taken or picked; sent as a
JPEG up to 1600 px, without the camera's location and time), times, how
many it serves, ingredients one per line (a line ending in `:` is a
heading), steps one per line (or a blank line between longer ones), notes,
tags and a web address.

**📥 Import**: paste a recipe page's address. Nearly every recipe site
describes its recipes in a standard way (schema.org), and that's what's
read, photo included. A few big sites turn the server away; add those by
hand. Only addresses out on the internet are fetched, never anything on the
home network. Importing the same page again opens the copy already here.

**Videos** (TikTok, Instagram, Facebook): the recipe is usually in the
caption, and none of those sites let the server read it, so paste the
caption (with the video's link, to keep it). Family Track picks out the
name, the ingredients and the steps and opens it in the editor to check
before saving. If the caption only links to a recipe page, that page is
imported instead. A video's link on its own asks for the caption.

**Share → Family Track** (the Android app): sharing a video or a recipe page
from another app opens the import with it. Sharing screenshots works too.

**Off the screen** (the Android app), for videos whose caption doesn't have
the recipe, or that can't be copied. The text is read on the phone (Google's
on-device text reader, through Play services); **only the text is used, and
the pictures and screen are never saved or sent anywhere**.

- **📷 From screenshots**: open the caption all the way (…more), take one or
  two screenshots, and pick them (or share them to Family Track). The lines
  are put back into sentences from where they sit on the screen, and the
  app's own bits around the caption (the counts, the date, the next video)
  are left out.
- **🎬 Read it as it plays**: Family Track steps aside and a green bubble
  waits while you find the video, so nothing on the way is read. Tap it (or
  **Start** in the notification) and it reads the words that show up on the
  video while it plays; the bubble turns red. Tap it again (or **Done**) when
  the video is over and the recipe opens in the editor. Words that stay on
  screen the whole time (often the name, or the account) are set aside in
  the notes. For a recipe that's only said out loud, turn on the video's
  captions first, or the phone's **Live Caption** (in the volume controls,
  on phones that have it), which puts captions on any video.
  It needs Android 10 or newer, **Display over other apps** turned on for
  Family Track (asked the first time, for the bubble), and Android's
  "Start recording?" OK each time. It stops by itself after 10 minutes.
  Amounts are often missing from what's shown, so check it over.

Photos are kept in the data folder (`data/recipes`).

### Cooking mode

**👩‍🍳 Start cooking** on a recipe opens it full screen, one page at a
time in big letters: the ingredients (at the amounts shown, tap to cross
off), then each step. **◀ Back / Next ▶** or swipe; **🥕** brings the
ingredients back up at any step. The screen stays on while it's open.

**Timers**: a step that says how long ("simmer for 10 minutes") gets a
**⏲ Start a 10 minute timer** button, and **⏲ + Timer** starts any other.
Several can run at once, each counting down at the top (on the recipe page
too). When one is up it rings until **Stop** (or **+1 min**). In the app
each timer is also a phone alarm with a countdown notification, so it goes
off on time with the app closed or the screen off; **Stop** on the
notification (or swiping it away) stops it, and it gives up after ten
minutes. In a browser it beeps while the page is open.

**🎙 Voice** (the app, Android 12 and up): say **"Yes chef"** and then
"next", "back", "read it", "ingredients", "set a timer for 10 minutes",
"stop" or "how long is left". Steps and ingredients are read out loud. It
uses the phone's own offline speech recognition, so nothing said leaves the
phone, and it only listens while cooking mode is open and on screen. The
first time, it asks for the microphone; if the phone doesn't have offline
speech for its language yet, it asks the phone to download it.

## Chores and allowance

Grown-ups make the chores on the **Chores** button: a name, how often, what it
earns each time ($1 unless you change it), and (if you like) who usually
does it and linked reminders. How often is either **times a week** (any
day: "Dishes", 3 times) or **on set days** that come round every week
("Trash" on Wednesday and Saturday, once each day; it shows **Today** when
it's due) or every 2 to 12 weeks, the same as reminders. In a week it's not
on, it shows **Not this week** and can't be checked off. Tap a chore's name
to change or delete it. A new amount counts from then on; deleting a chore
keeps the money it earned.

**✓ Done** checks a chore off: tick every kid who did it (the ones who
usually do it start ticked). Each one ticked earns the full amount (two kids
on the dishes = $1 each), and it counts once towards the week's times. Once
it's been done its times for the week, it waits until next week. Weeks start
on Sunday. **Done this week** lists the check-offs, with **Undo** (which
takes the money back).

**Linked reminders.** Link a chore to reminders with **Link a reminder**
(and **Link another reminder** for more: say "Trash night" and "Bins back
in"), and marking any of them Done (on the Reminders screen, on My Day, or
with the Done button on the phone's notification) asks whether to check the
chore off too, with the usual kids ticked. ✕ unlinks one. After a notification's Done, the question
is waiting the next time the app is opened. A kid marking it Done asks the
grown-ups instead. Linking a reminder to a chore with no days yet gives the
chore the reminder's days (and weeks).

Each kid's money is a running total. **Add** puts money in (birthday money),
**Take out** subtracts what they spend (each with an optional note), and
**History** shows what each chore earned and what was added or taken out
(adding and taking out can be undone there).

Kids have a **Chores** button on their home screen: their money, what they
earned from chores this week, this week's chores (which are theirs, which are
due today, how many times are left), and their history. They only see their
own money, and only grown-ups check chores off.

## Developing

No Node needed on the host. Everything runs in Docker:

```
docker build -t family-track:dev .
docker run --rm -p 8080:8080 -v "$PWD/data:/data" family-track:dev
```

The Android notification code has unit tests that run on the build machine
(on Robolectric, a stand-in for Android); every app build runs them first.
To run only the tests:

```
docker run --rm -v "$PWD:/src:ro" family-track-android test
```
