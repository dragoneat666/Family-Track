import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { VRMAnimationLoaderPlugin, createVRMAnimationClip } from '@pixiv/three-vrm-animation';
import { ACTIONS, idlePose, newPose } from './poses.js';
import { retargetClip } from './retarget.js';
import { AvatarLook } from './look.js';

// A kid's avatar (a VRM model from VRoid Studio) standing about like a
// video game character: breathing, shifting its weight, blinking, looking
// around, and now and then doing something (waving, jumping, spinning, …).
// Tap it and it does something; swipe to turn it around. Moves added in
// Kids Setup -> Avatars join in: an idle move replaces the built-in
// standing about, actions and dances join the random ones.
//
// Each frame the pose is worked out in code (built-in moves, or a move
// file sampled at a time) and blended: standing about underneath, an action
// faded in and out on top.
//
// The pieces it wears can change the actions (a show option's moves, from
// its parts set): leave a built-in one out (no clap with a sword in the
// hand), play a file from the parts set in its place (same button, label
// and face), or add one of their own (Ward off). A move file can also move
// the avatar's expressions (the sword drawn and lit): they play with it and
// go back to 0 when it ends or is cut short.

const FADE_IN = 0.3;
const FADE_OUT = 0.45;
const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const between = (a, b) => a + Math.random() * (b - a);
const I = new THREE.Quaternion();
// A material's name as the parts set has it (without what three-vrm or the
// export added on the end).
const baseName = (name) => (name || '').replace(/( \((Outline|Instance)\))+$/, '');
// Each shoulder with its elbow and wrist bones (armLimit).
const ARM_SIDES = [['leftShoulder', ['leftLowerArm', 'leftHand']], ['rightShoulder', ['rightLowerArm', 'rightHand']]];
// Expressions the scene itself sets each frame (a move file's are set on top).
const OWN_FACES = new Set(['happy', 'blink']);
const PRESET_FACES = new Set(['happy', 'angry', 'sad', 'relaxed', 'surprised', 'aa', 'ih', 'ou', 'ee', 'oh', 'blink', 'blinkLeft', 'blinkRight', 'neutral']);

export class AvatarScene {
  // options: auto (random actions now and then, default true), onAction(label)
  // when something starts, turn (swipe to turn it, default true), actionGap
  // ([min, max] seconds between random actions), fitWidth (room at the sides,
  // in its heights: less lets it stand taller in a narrow space), maxFps (draw
  // less often, to leave the tablet time for other things, like the brushing
  // camera), maxPixelRatio.
  constructor(container, { auto = true, turn = true, onAction, actionGap = [8, 18], fitWidth = 1, maxFps = 0, maxPixelRatio = 1.5 } = {}) {
    this.container = container;
    this.auto = auto;
    this.onAction = onAction;
    this.actionGap = actionGap;
    this.fitWidth = fitWidth;
    this.clock = new THREE.Clock();
    this.t = 0;
    const renderer = new THREE.WebGLRenderer({ antialias: window.devicePixelRatio < 2, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, maxPixelRatio));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.touchAction = 'none';
    container.appendChild(renderer.domElement);
    this.renderer = renderer;

    this.scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x667788, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(1, 2, 3);
    this.scene.add(sun);
    this.camera = new THREE.PerspectiveCamera(30, 1, 0.01, 100);
    this.holder = new THREE.Group();
    this.scene.add(this.holder);
    this.userTurn = 0;

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);

    const el = renderer.domElement;
    this.handlers = {
      down: (e) => {
        this.press = { x: e.clientX, y: e.clientY, turn: this.userTurn, pointerId: e.pointerId, moved: false };
        el.setPointerCapture(e.pointerId);
      },
      move: (e) => {
        const p = this.press;
        if (p?.pointerId !== e.pointerId) return;
        if (Math.abs(e.clientX - p.x) > 8) p.moved = true;
        if (turn && p.moved) this.userTurn = p.turn + (e.clientX - p.x) * 0.012;
      },
      up: (e) => {
        const p = this.press;
        this.press = null;
        if (p && !p.moved && e.type === 'pointerup') this.tapped(e);
      }
    };
    el.addEventListener('pointerdown', this.handlers.down);
    el.addEventListener('pointermove', this.handlers.move);
    el.addEventListener('pointerup', this.handlers.up);
    el.addEventListener('pointercancel', this.handlers.up);

    this.loader = new GLTFLoader();
    this.loader.setMeshoptDecoder(MeshoptDecoder);
    this.loader.register((parser) => new VRMLoaderPlugin(parser));
    this.loader.register((parser) => new VRMAnimationLoaderPlugin(parser));

    this.moves = []; // { id, name, kind, url, source (once loaded) }
    this.partMoves = new Map(); // url|label -> a move from the parts set (a piece's moves)
    this.faceSet = new Set(); // expressions a move file set last frame
    this.loops = []; // what the pieces worn now play all the time (their loop files)
    this.lookWidth = 0; // room at the sides what it wears needs (narrow screens)
    this.idleMove = null;
    this.fitted = new WeakMap(); // move -> { key, ok } (fits)
    this.action = null; // { label, duration, start, face, pose(t, p) }
    this.nextAction = between(Math.min(5, actionGap[0]), Math.min(9, actionGap[1]));
    this.blink = { next: between(1.5, 4), at: -1 };
    this.look = { now: 0, to: 0, next: between(2, 5) };
    const frameMs = maxFps > 0 ? 1000 / maxFps : 0;
    let last = 0;
    renderer.setAnimationLoop((now) => {
      if (frameMs && now - last < frameMs - 4) return;
      last = now;
      this.frame();
    });
  }

  async load(url, headers) {
    this.loader.setRequestHeader(headers || {});
    const gltf = await this.loader.loadAsync(url);
    const vrm = gltf.userData.vrm;
    if (!vrm?.humanoid) throw new Error('That isn’t a VRM avatar');
    if (this.destroyed) {
      VRMUtils.deepDispose(gltf.scene);
      return;
    }
    VRMUtils.removeUnnecessaryVertices(gltf.scene);
    VRMUtils.combineSkeletons(gltf.scene);
    VRMUtils.rotateVRM0(vrm);
    vrm.scene.traverse((o) => { o.frustumCulled = false; });
    this.vrm = vrm;
    this.vrm0 = vrm.meta?.metaVersion === '0';
    this.holder.add(vrm.scene);
    if (vrm.lookAt) vrm.lookAt.target = this.camera;

    // Its bones by name, where its hips stand at rest, and how tall it is.
    this.bones = new Map();
    this.nodeBone = new Map();
    for (const name of Object.keys(vrm.humanoid.humanBones)) {
      const node = vrm.humanoid.getNormalizedBoneNode(name);
      if (!node) continue;
      this.bones.set(name, node);
      this.nodeBone.set(node.name, name);
    }
    vrm.scene.updateMatrixWorld(true);
    const hips = this.bones.get('hips');
    this.hipsRest = hips.position.clone();
    this.hipsHeight = Math.max(0.1, hips.getWorldPosition(new THREE.Vector3()).y - vrm.scene.getWorldPosition(new THREE.Vector3()).y);
    const box = new THREE.Box3().setFromObject(vrm.scene);
    this.height = Math.max(0.3, box.max.y - Math.min(0, box.min.y));
    this.resize();
  }

  // The kid's look from the avatar's parts set (see look.js). Call again
  // with a new look to change it straight away.
  async setLook(parts, look, fileUrl, headers, options) {
    if (!this.vrm || !parts) return;
    // One per loaded avatar: it remembers the materials as the file had them.
    if (!this.appearance) this.appearance = new AvatarLook(this.vrm, parts, fileUrl, headers);
    else if (JSON.stringify(this.appearance.parts) !== JSON.stringify(parts)) this.appearance.setParts(parts, fileUrl);
    await this.appearance.apply(look, options);
    this.setLoops(this.appearance.loops || []);
    // An action that what it wears now plays differently (or not) stops.
    const a = this.action;
    if (a?.what != null) {
      const r = this.resolve(a.what);
      if (!r || (r.src || r.move.source) !== a.src) this.action = null;
    }
    this.measureWidth();
    this.resize();
  }

  // The loop files of the pieces worn now (the wings' flutter), loaded and
  // then played over and over; one that can't be loaded is left out.
  async setLoops(files) {
    const key = files.map((f) => this.appearance.fileUrl(f)).join('|');
    if (key === this.loopKey) return;
    this.loopKey = key;
    const list = await Promise.all(files.map((f) => this.loadMove(this.partMove(f, f, null)).catch(() => null)));
    if (this.loopKey === key && !this.destroyed) this.loops = list.filter((src) => src?.faces);
  }

  // On a narrow screen (fitWidth under 1): how much room at the sides what
  // it wears needs, standing about (a sword held out to the side), in its
  // heights. Every shown vertex is looked at, as posed.
  measureWidth() {
    this.lookWidth = 0;
    const vrm = this.vrm;
    if (!vrm || this.fitWidth >= 1) return;
    this.putOn(this.basePose(0, null));
    vrm.humanoid.update();
    const turn = this.holder.rotation.y;
    this.holder.rotation.y = 0;
    this.scene.updateMatrixWorld(true);
    const toHolder = this.holder.matrixWorld.clone().invert();
    const v = new THREE.Vector3();
    let most = 0;
    vrm.scene.traverse((o) => {
      if (!o.isMesh || !o.geometry?.attributes?.position) return;
      for (let x = o; x; x = x.parent) if (!x.visible) return;
      const m = new THREE.Matrix4().multiplyMatrices(toHolder, o.matrixWorld);
      const n = o.geometry.attributes.position.count;
      for (let i = 0; i < n; i++) {
        o.getVertexPosition(i, v).applyMatrix4(m);
        if (Math.abs(v.x) > most) most = Math.abs(v.x);
      }
    });
    this.holder.rotation.y = turn;
    // A little more than standing needs: moves swing it further out.
    this.lookWidth = (most * 2 * 1.15) / this.height;
  }

  // A picture of part of the avatar as it stands now (a parts set's preview
  // pictures). frame: { nodes: [names] } fits those parts of it (with head:
  // true, only down to the shoulders: a long braid would make the head
  // tiny), { materials: [names] } the meshes showing those materials, 'face'
  // its head, 'mouth' its mouth and chin, 'body' all of it (a preset's
  // picture). turn: how far it's turned (0 =
  // from the front); margin: room around it (1.25 = a quarter of its size).
  // Returns a PNG blob, size × size, see-through behind, or null if there's
  // nothing of that to see.
  async snapshot(frame, { size = 256, turn = 0, margin = 1.25 } = {}) {
    const vrm = this.vrm;
    if (!vrm) return null;
    // Standing about with its eyes open, head straight, facing the front:
    // one frame like that.
    const keep = { turn: this.userTurn, blink: { ...this.blink }, look: { ...this.look } };
    this.action = null;
    this.smile = 0;
    this.userTurn = turn;
    this.blink.at = -10;
    this.blink.next = Infinity;
    this.look.now = this.look.to = 0;
    this.look.next = Infinity;
    try {
      this.frame();
      vrm.scene.updateMatrixWorld(true);
      const box = new THREE.Box3();
      const shown = (o) => { for (let x = o; x; x = x.parent) if (!x.visible) return false; return true; };
      const h = this.height;
      if (frame === 'face' || frame === 'mouth') {
        const head = this.bones.get('head').getWorldPosition(new THREE.Vector3());
        const [up, across] = frame === 'face' ? [0.05, 0.2] : [0.005, 0.07];
        head.y += up * h;
        box.setFromCenterAndSize(head, new THREE.Vector3(across * h, across * h, 0.1 * h));
      } else if (frame === 'body') {
        vrm.scene.traverse((o) => { if (o.isMesh && shown(o)) box.expandByObject(o, true); });
      } else if (frame?.nodes) {
        for (const n of frame.nodes) {
          const o = n && vrm.scene.getObjectByName(n);
          if (o && shown(o)) box.expandByObject(o, true);
        }
      } else if (frame?.materials) {
        vrm.scene.traverse((o) => {
          if (o.isMesh && shown(o) && [].concat(o.material).some((m) => !m.isOutline && frame.materials.includes(baseName(m.name)))) box.expandByObject(o, true);
        });
      }
      if (frame?.head && !box.isEmpty()) {
        box.min.y = Math.max(box.min.y, this.bones.get('head').getWorldPosition(new THREE.Vector3()).y - 0.12 * h);
      }
      if (box.isEmpty()) return null;

      const c = box.getCenter(new THREE.Vector3());
      const s = box.getSize(new THREE.Vector3());
      const span = Math.max(s.x, s.y) * margin;
      const cam = new THREE.PerspectiveCamera(20, 1, 0.01, 100);
      const dist = span / 2 / Math.tan(THREE.MathUtils.degToRad(10)) + s.z / 2;
      cam.position.set(c.x, c.y, c.z + dist);
      cam.lookAt(c);
      cam.near = dist / 50;
      cam.far = dist * 10;
      cam.updateProjectionMatrix();

      // Drawn once into the canvas at the picture's size, copied out, and the
      // canvas put back, all before the screen shows it.
      const r = this.renderer;
      const ratio = r.getPixelRatio();
      const was = r.getSize(new THREE.Vector2());
      const out = document.createElement('canvas');
      out.width = out.height = size;
      try {
        r.setPixelRatio(1);
        r.setSize(size * 2, size * 2, false);
        r.render(this.scene, cam);
        out.getContext('2d').drawImage(r.domElement, 0, 0, size * 2, size * 2, 0, 0, size, size);
      } finally {
        r.setPixelRatio(ratio);
        r.setSize(was.x, was.y, false);
        r.render(this.scene, this.camera);
      }
      return await new Promise((ok) => out.toBlob(ok, 'image/png'));
    } finally {
      this.userTurn = keep.turn;
      Object.assign(this.blink, keep.blink);
      Object.assign(this.look, keep.look);
    }
  }

  // The moves added in Kids Setup: [{ id, name, kind, url }]. Idle moves
  // load straight away; the others when first used.
  setMoves(moves, headers) {
    this.moveHeaders = headers || {};
    this.moves = moves.map((m) => ({ ...m }));
    const idles = this.moves.filter((m) => m.kind === 'idle');
    if (idles.length) {
      const pick = idles[Math.floor(Math.random() * idles.length)];
      this.loadMove(pick).then((src) => { if (src && !this.destroyed) this.idleMove = { ...src, start: this.t }; }).catch(() => {});
    }
  }

  async loadMove(move) {
    if (move.source !== undefined) return move.source;
    if (!this.vrm) return null;
    this.loader.setRequestHeader(move.headers || this.moveHeaders || {});
    const gltf = await this.loader.loadAsync(move.url);
    let clip = null;
    const anim = gltf.userData.vrmAnimations?.[0];
    if (anim) clip = createVRMAnimationClip(anim, this.vrm);
    else if (gltf.animations[0]) clip = retargetClip(gltf.animations[0], gltf.scene, this.vrm, this.hipsRest, this.hipsHeight);
    move.source = clip ? this.clipSource(clip, move) : null;
    return move.source;
  }

  // A move file as something that can be asked for its pose at a time.
  clipSource(clip, move) {
    const parts = [];
    const faces = [];
    const byNode = new Map((this.vrm.expressionManager?.expressions || []).map((e) => [e.name, e.expressionName]));
    const last = (interp) => interp.parameterPositions[interp.parameterPositions.length - 1];
    for (const track of clip.tracks) {
      const dot = track.name.lastIndexOf('.');
      const prop = track.name.slice(dot + 1);
      // An expression's track (VRMExpression_<name>.weight).
      const face = prop === 'weight' && byNode.get(track.name.slice(0, dot));
      if (face) {
        faces.push({ name: face, preset: PRESET_FACES.has(face), interp: track.createInterpolant() });
        continue;
      }
      const bone = this.nodeBone.get(track.name.slice(0, dot));
      if (!bone || !(prop === 'quaternion' || (prop === 'position' && bone === 'hips'))) continue;
      parts.push({ bone, prop, interp: track.createInterpolant() });
    }
    if (!parts.length && !faces.length) return null;
    const hipsRest = this.hipsRest;
    const hipsHeight = this.hipsHeight;
    return {
      label: move.name,
      duration: Math.max(0.2, clip.duration),
      model: true, // already in the avatar's own bone space
      face: move.face !== undefined ? move.face : move.kind === 'dance' ? 'happy' : null,
      // Its expressions at t: [{ name, value, preset }] (a preset face, like
      // angry, fades in and out with the move; the avatar's own, like the
      // sword's, play as they are).
      faces: faces.length ? (t) => faces.map(({ name, preset, interp }) => ({ name, preset, value: interp.evaluate(Math.min(t, last(interp)))[0] })) : null,
      pose(t, p) {
        for (const { bone, prop, interp } of parts) {
          const v = interp.evaluate(Math.min(t, interp.parameterPositions[interp.parameterPositions.length - 1]));
          if (prop === 'quaternion') {
            const q = p.rot.get(bone) || new THREE.Quaternion();
            p.rot.set(bone, q.fromArray(v));
          } else {
            p.hips.set(v[0] - hipsRest.x, v[1] - hipsRest.y, v[2] - hipsRest.z).divideScalar(hipsHeight);
          }
        }
      }
    };
  }

  // Do something now: a built-in action's key ('wave', 'jump', …) or a
  // move's id. Returns false if it couldn't, or if what the avatar wears
  // rules it out (fits).
  async play(what) {
    if (!this.vrm) return false;
    const r = this.resolve(what);
    if (!r) return false;
    let src = r.src;
    if (!src) {
      try {
        src = await this.loadMove(r.move);
      } catch {
        src = null;
      }
      if (!src || this.destroyed) return false;
    }
    if (!this.fits(src)) return false;
    this.action = { ...src, start: this.t, what, src };
    this.nextAction = this.t + src.duration + between(...this.actionGap);
    this.onAction?.(src.label);
    return true;
  }

  // What a built-in action's key, a piece's own action or an added move's
  // id plays with what the avatar wears now: { src } (built in) or { move }
  // (a file), or null if it doesn't play.
  resolve(what) {
    const rules = this.appearance?.moves || {};
    const r = typeof what === 'string' ? rules[what] : undefined;
    const a = ACTIONS[what];
    if (a) {
      if (r === false) return null;
      return typeof r === 'string' ? { move: this.partMove(r, a.label, a.face || null) } : { src: a };
    }
    if (r && typeof r === 'object') return { move: this.partMove(r.file, r.label, null) };
    const move = this.moves.find((m) => m.id === what);
    return move ? { move } : null;
  }

  // A move file in the parts set (a piece's moves), shown as label.
  partMove(file, label, face) {
    const look = this.appearance;
    const url = look.fileUrl(file);
    const key = `${url}|${label}`;
    if (!this.partMoves.has(key)) this.partMoves.set(key, { id: key, name: label, kind: 'action', face, url, headers: look.headers });
    return this.partMoves.get(key);
  }

  // The actions it has with what it wears now, as buttons: [key, label]:
  // the built-in ones a piece doesn't leave out, then the pieces' own.
  actions() {
    const rules = this.appearance?.moves || {};
    const out = Object.entries(ACTIONS).filter(([k]) => rules[k] !== false).map(([k, a]) => [k, a.label]);
    for (const [k, v] of Object.entries(rules)) if (!ACTIONS[k] && v && typeof v === 'object') out.push([k, v.label]);
    return out;
  }

  // Whether an action or move can play with what the avatar wears now
  // (undefined: a file not loaded yet, so not known).
  canPlay(what) {
    const r = this.resolve(what);
    if (!r) return false;
    if (r.src) return this.fits(r.src);
    if (r.move.source === null) return false;
    return r.move.source === undefined ? undefined : this.fits(r.move.source);
  }

  // The actions (keys) and added moves (ids) that what the avatar wears now
  // rules out. Files are loaded to try them, only while something limits
  // the moves.
  async ruledOut() {
    if (!this.appearance?.armLimits?.length) return [];
    const out = [];
    for (const what of [...this.actions().map(([k]) => k), ...this.moves.filter((x) => x.kind !== 'idle').map((m) => m.id)]) {
      const r = this.resolve(what);
      const src = r?.src || (r && await this.loadMove(r.move).catch(() => null));
      if (src && !this.fits(src)) out.push(what);
    }
    return out;
  }

  // Something at random: the actions it has now, and the added action and
  // dance moves, leaving out the ones ruled out now.
  playRandom() {
    const options = [...this.actions().map(([k]) => k), ...this.moves.filter((m) => m.kind !== 'idle').map((m) => m.id)]
      .filter((o) => this.canPlay(o) !== false);
    const last = this.lastRandom;
    const pick = options.length > 1 ? options.filter((o) => o !== last) : options;
    // If this one can't play after all, another try in a moment.
    this.nextAction = this.t + 1;
    if (!pick.length) return Promise.resolve(false);
    const choice = pick[Math.floor(Math.random() * pick.length)];
    this.lastRandom = choice;
    return this.play(choice);
  }

  tapped() {
    if (this.action) return;
    this.playRandom();
  }

  // 'face': the camera close on its face (choosing eyes or a mouth); 'body': all of it.
  setFocus(focus) {
    this.focus = focus;
    this.resize();
  }

  resize() {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    const head = this.focus === 'face' && this.bones?.get('head');
    if (head && this.height) {
      const y = head.getWorldPosition(new THREE.Vector3()).y + this.height * 0.04;
      const tanHalf = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
      const visH = this.height * 0.34;
      const dist = Math.max(visH / (2 * tanHalf), (this.height * 0.26) / (2 * tanHalf * this.camera.aspect));
      this.camera.position.set(0, y, dist);
      this.camera.lookAt(0, y, 0);
      this.camera.near = dist / 50;
      this.camera.far = dist * 10;
    } else if (this.height) {
      // Room above and around it for jumping and stretching.
      const tanHalf = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
      const visH = this.height * 1.32;
      const dist = Math.max(visH / (2 * tanHalf), (this.height * Math.max(this.fitWidth, Math.min(1, this.lookWidth))) / (2 * tanHalf * this.camera.aspect));
      this.camera.position.set(0, this.height * 0.58, dist);
      this.camera.lookAt(0, this.height * 0.56, 0);
      this.camera.near = dist / 50;
      this.camera.far = dist * 10;
    }
    this.camera.updateProjectionMatrix();
  }

  // VRM 0.x avatars face the other way inside: their bones' turns are mirrored.
  toModel(p) {
    if (!this.vrm0) return p;
    for (const q of p.rot.values()) { q.x = -q.x; q.z = -q.z; }
    p.hips.x = -p.hips.x;
    p.hips.z = -p.hips.z;
    return p;
  }

  // Standing about at time t: an added idle move, or the built-in one.
  basePose(t, idle) {
    const base = newPose();
    if (idle) {
      idle.pose((t - idle.start) % idle.duration, base);
    } else {
      idlePose(t, base, this.look.now);
      this.toModel(base);
    }
    return base;
  }

  // An action at `at` seconds in, on top of standing about, faded in and out.
  blend(base, a, at) {
    const w = ease(Math.min(at / FADE_IN, (a.duration - at) / FADE_OUT, 1));
    const top = newPose();
    a.pose(at, top);
    if (!a.model) this.toModel(top);
    const pose = newPose();
    for (const bone of new Set([...base.rot.keys(), ...top.rot.keys()])) {
      const from = base.rot.get(bone) || I;
      const to = top.rot.get(bone) || from;
      pose.rot.set(bone, from.clone().slerp(to, w));
    }
    pose.hips.copy(base.hips).lerp(top.hips, w);
    return { pose, yaw: top.yaw, w };
  }

  putOn(pose) {
    for (const [name, node] of this.bones) node.quaternion.copy(pose.rot.get(name) || I);
    this.bones.get('hips').position.copy(this.hipsRest).addScaledVector(pose.hips, this.hipsHeight);
  }

  // The added idle move, unless the pieces worn now rule it out.
  standing() {
    return this.idleMove && this.fits(this.idleMove, true) ? this.idleMove : null;
  }

  // Whether a move keeps the arms clear of the pieces fixed on the shoulders
  // that the avatar wears now (an option's armLimit, like the diamond
  // chest's shoulder boxes). Every frame of it is tried, as it would play:
  // standing about underneath, faded in and out. Worked out once per move
  // and look.
  fits(src, idle = false) {
    const limits = this.appearance?.armLimits;
    if (!limits?.length || !src || !this.bones) return true;
    const key = JSON.stringify(limits);
    const known = this.fitted.get(src);
    if (known?.key === key) return known.ok;
    const under = idle ? null : this.standing();
    let ok = true;
    for (let at = 0; ok && at < src.duration; at += 1 / 30) {
      let pose;
      if (idle) {
        pose = newPose();
        src.pose(at, pose);
      } else {
        pose = this.blend(this.basePose(at, under), src, at).pose;
      }
      this.putOn(pose);
      ok = limits.every((l) => this.armsClear(l));
    }
    // (The next frame puts its own pose on.)
    this.fitted.set(src, { key, ok });
    return ok;
  }

  // The bones as they're posed now against one armLimit: per side, the
  // elbow and wrist in the shoulder bone's space (+y up, +z forward).
  armsClear(limit) {
    for (const [side, [elbow, wrist]] of ARM_SIDES) {
      const l = limit[side];
      const shoulder = this.bones.get(side);
      if (!l || !shoulder || !this.bones.get(elbow) || !this.bones.get(wrist)) continue;
      const at = (bone) => {
        const p = shoulder.worldToLocal(this.bones.get(bone).getWorldPosition(new THREE.Vector3()));
        if (this.vrm0) { p.x = -p.x; p.z = -p.z; }
        return p;
      };
      const e = at(elbow);
      const w = at(wrist);
      const inBox = (p) => l.maxY != null && p.y > l.maxY && (l.unlessZ == null || p.z < l.unlessZ);
      if (inBox(e) || inBox(w) || (l.elbowMaxY != null && e.y > l.elbowMaxY)) return false;
    }
    return true;
  }

  frame() {
    const dt = Math.min(this.clock.getDelta(), 0.1);
    this.t += dt;
    const t = this.t;
    const vrm = this.vrm;
    if (!vrm) {
      this.renderer.render(this.scene, this.camera);
      return;
    }

    // Where it looks, now and then somewhere else.
    if (t > this.look.next) {
      this.look.to = Math.random() < 0.45 ? 0 : between(-1, 1);
      this.look.next = t + between(2.5, 6);
    }
    this.look.now += (this.look.to - this.look.now) * Math.min(1, dt * 2.5);

    // Standing about underneath, an action on top, faded in and out.
    const base = this.basePose(t, this.standing());
    let pose = base;
    let yaw = 0;
    let happy = 0;
    const a = this.action;
    if (a) {
      const at = t - a.start;
      if (at >= a.duration) {
        this.action = null;
      } else {
        const b = this.blend(base, a, at);
        pose = b.pose;
        yaw = b.yaw;
        if (a.face === 'happy') happy = b.w;
      }
    } else if (this.auto && t > this.nextAction) {
      this.playRandom();
    }

    this.putOn(pose);
    this.holder.rotation.y = this.userTurn + yaw;

    // Blinking, and smiling while it does something fun.
    const em = vrm.expressionManager;
    if (em) {
      if (t > this.blink.next) {
        this.blink.at = t;
        this.blink.next = Math.random() < 0.15 ? t + 0.35 : t + between(2, 6); // now and then a double blink
      }
      const b = t - this.blink.at;
      this.smile = (this.smile || 0) + (happy * 0.8 - (this.smile || 0)) * Math.min(1, dt * 6);
      em.setValue('happy', this.smile);
      // VRoid's happy face already closes the eyes: blinking on top of it
      // would push the eyelids too far.
      const blink = b >= 0 && b < 0.16 ? Math.sin((b / 0.16) * Math.PI) : 0;
      em.setValue('blink', blink * (1 - this.smile));
      // A move file's expressions, and back to 0 the ones it stopped setting.
      // Under it, what the pieces play all the time (the wings' flutter); a
      // move that sets the same expressions fades in over it and out again.
      const set = new Set();
      const loop = new Map();
      for (const src of this.loops) for (const f of src.faces(t % src.duration)) loop.set(f.name, f.value);
      for (const [n, v] of loop) { em.setValue(n, v); set.add(n); }
      if (this.action?.faces) {
        const at = t - this.action.start;
        const w = ease(Math.min(at / FADE_IN, (this.action.duration - at) / FADE_OUT, 1));
        for (const f of this.action.faces(at)) {
          const under = loop.get(f.name);
          em.setValue(f.name, under != null ? under + (f.value - under) * w : f.preset ? f.value * w : f.value);
          set.add(f.name);
        }
      }
      for (const n of this.faceSet) if (!set.has(n) && !OWN_FACES.has(n)) em.setValue(n, 0);
      this.faceSet = set;
    }

    this.appearance?.beforeUpdate();
    vrm.update(dt);
    this.appearance?.afterUpdate();
    this.renderer.render(this.scene, this.camera);
  }

  destroy() {
    this.destroyed = true;
    this.renderer.setAnimationLoop(null);
    this.resizeObserver.disconnect();
    const el = this.renderer.domElement;
    for (const [ev, h] of [['pointerdown', 'down'], ['pointermove', 'move'], ['pointerup', 'up'], ['pointercancel', 'up']]) {
      el.removeEventListener(ev, this.handlers[h]);
    }
    this.appearance?.dispose();
    if (this.vrm) VRMUtils.deepDispose(this.vrm.scene);
    this.scene.environment?.dispose();
    this.renderer.dispose();
    el.remove();
  }
}
