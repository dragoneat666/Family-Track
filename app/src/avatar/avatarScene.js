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

const FADE_IN = 0.3;
const FADE_OUT = 0.45;
const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const between = (a, b) => a + Math.random() * (b - a);
const I = new THREE.Quaternion();
// A material's name as the parts set has it (without what three-vrm or the
// export added on the end).
const baseName = (name) => (name || '').replace(/( \((Outline|Instance)\))+$/, '');

export class AvatarScene {
  // options: auto (random actions now and then, default true), onAction(label)
  // when something starts, turn (swipe to turn it, default true)
  constructor(container, { auto = true, turn = true, onAction } = {}) {
    this.container = container;
    this.auto = auto;
    this.onAction = onAction;
    this.clock = new THREE.Clock();
    this.t = 0;
    const renderer = new THREE.WebGLRenderer({ antialias: window.devicePixelRatio < 2, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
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
    this.idleMove = null;
    this.action = null; // { label, duration, start, face, pose(t, p) }
    this.nextAction = between(5, 9);
    this.blink = { next: between(1.5, 4), at: -1 };
    this.look = { now: 0, to: 0, next: between(2, 5) };
    renderer.setAnimationLoop(() => this.frame());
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
  }

  // A picture of part of the avatar as it stands now (a parts set's preview
  // pictures). frame: { nodes: [names] } fits those parts of it (with head:
  // true, only down to the shoulders: a long braid would make the head
  // tiny), { materials: [names] } the meshes showing those materials, 'face'
  // its head, 'mouth' its mouth and chin. turn: how far it's turned (0 =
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
    this.loader.setRequestHeader(this.moveHeaders || {});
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
    for (const track of clip.tracks) {
      const dot = track.name.lastIndexOf('.');
      const bone = this.nodeBone.get(track.name.slice(0, dot));
      const prop = track.name.slice(dot + 1);
      if (!bone || !(prop === 'quaternion' || (prop === 'position' && bone === 'hips'))) continue;
      parts.push({ bone, prop, interp: track.createInterpolant() });
    }
    if (!parts.length) return null;
    const hipsRest = this.hipsRest;
    const hipsHeight = this.hipsHeight;
    return {
      label: move.name,
      duration: Math.max(0.2, clip.duration),
      model: true, // already in the avatar's own bone space
      face: move.kind === 'dance' ? 'happy' : null,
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
  // move's id. Returns false if it couldn't.
  async play(what) {
    if (!this.vrm) return false;
    let src = ACTIONS[what];
    if (!src) {
      const move = this.moves.find((m) => m.id === what);
      if (!move) return false;
      try {
        src = await this.loadMove(move);
      } catch {
        src = null;
      }
      if (!src || this.destroyed) return false;
    }
    this.action = { ...src, start: this.t };
    this.nextAction = this.t + src.duration + between(8, 18);
    this.onAction?.(src.label);
    return true;
  }

  // Something at random: the built-in actions, and the added action and dance moves.
  playRandom() {
    const options = [...Object.keys(ACTIONS), ...this.moves.filter((m) => m.kind !== 'idle' && m.source !== null).map((m) => m.id)];
    const last = this.lastRandom;
    const pick = options.filter((o) => o !== last);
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
      const dist = Math.max(visH / (2 * tanHalf), (this.height * 1.0) / (2 * tanHalf * this.camera.aspect));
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

    // Standing about underneath.
    const base = newPose();
    if (this.idleMove) {
      this.idleMove.pose((t - this.idleMove.start) % this.idleMove.duration, base);
    } else {
      idlePose(t, base, this.look.now);
      this.toModel(base);
    }

    // An action on top, faded in and out.
    let pose = base;
    let yaw = 0;
    let happy = 0;
    const a = this.action;
    if (a) {
      const at = t - a.start;
      if (at >= a.duration) {
        this.action = null;
      } else {
        const w = ease(Math.min(at / FADE_IN, (a.duration - at) / FADE_OUT, 1));
        const top = newPose();
        a.pose(at, top);
        if (!a.model) this.toModel(top);
        yaw = top.yaw;
        if (a.face === 'happy') happy = w;
        pose = newPose();
        for (const bone of new Set([...base.rot.keys(), ...top.rot.keys()])) {
          const from = base.rot.get(bone) || I;
          const to = top.rot.get(bone) || from;
          pose.rot.set(bone, from.clone().slerp(to, w));
        }
        pose.hips.copy(base.hips).lerp(top.hips, w);
      }
    } else if (this.auto && t > this.nextAction) {
      this.playRandom();
    }

    for (const [name, node] of this.bones) node.quaternion.copy(pose.rot.get(name) || I);
    this.bones.get('hips').position.copy(this.hipsRest).addScaledVector(pose.hips, this.hipsHeight);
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
