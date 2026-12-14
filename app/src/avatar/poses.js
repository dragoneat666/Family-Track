import * as THREE from 'three';

// Built-in moves for any avatar, made of bone turns (no animation files
// needed): how it stands about (breathing, shifting its weight, looking
// around) and short actions it does now and then or when tapped. Moves
// added in Kids Setup -> Avatars play alongside these.
//
// Everything here is for a VRM 1.0 avatar's normalized bones: they start
// unrotated in a T-pose, facing +z, its left arm along +x. (avatarScene.js
// flips them for VRM 0.x avatars.) A pose is { rot: Map(bone -> quaternion),
// hips: offset in units of the avatar's hip height, yaw: a turn of the whole
// avatar }.

const AXES = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };
const _s = new THREE.Quaternion();

// Turns applied one after another: rot(pose, 'leftUpperArm', ['z', -1.2], ['x', 0.3])
// lowers the arm, then swings it back.
export function rot(pose, bone, ...steps) {
  const q = pose.rot.get(bone) || new THREE.Quaternion();
  q.identity();
  for (const [axis, angle] of steps) q.premultiply(_s.setFromAxisAngle(AXES[axis], angle));
  pose.rot.set(bone, q);
}

export const newPose = () => ({ rot: new Map(), hips: new THREE.Vector3(), yaw: 0 });
const ARM_DOWN = 1.25; // radians from straight out
const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const wave = (t, f) => Math.sin(t * Math.PI * 2 * f);

// Arms down by its sides, elbows a little bent.
function armsDown(p, swingL = 0, swingR = 0, bend = 0.2) {
  rot(p, 'leftUpperArm', ['z', -ARM_DOWN], ['x', swingL]);
  rot(p, 'rightUpperArm', ['z', ARM_DOWN], ['x', swingR]);
  rot(p, 'leftLowerArm', ['y', -bend]);
  rot(p, 'rightLowerArm', ['y', bend]);
}

// Standing about. look: where the head is turned now (-1 left .. 1 right).
export function idlePose(t, p, look = 0) {
  const breath = wave(t, 0.28);
  const sway = wave(t, 0.11);
  armsDown(p, 0.04 + 0.02 * breath, 0.04 + 0.02 * breath, 0.22 + 0.03 * breath);
  rot(p, 'hips', ['z', 0.025 * sway]);
  rot(p, 'spine', ['z', -0.02 * sway], ['x', 0.01 * breath]);
  rot(p, 'chest', ['x', -0.02 * breath]);
  rot(p, 'neck', ['y', 0.15 * look]);
  rot(p, 'head', ['z', 0.03 * sway], ['y', 0.25 * look], ['x', 0.03 * wave(t, 0.07)]);
  rot(p, 'leftUpperLeg', ['z', 0.02 + 0.015 * sway]);
  rot(p, 'rightUpperLeg', ['z', -0.02 + 0.015 * sway]);
  p.hips.set(0.02 * sway, 0.004 * breath, 0);
}

// Short actions. pose(t, p): t = seconds in; the avatar blends in and out
// of them at the ends.
export const ACTIONS = {
  wave: {
    label: '👋 Wave', duration: 2.6, face: 'happy',
    pose(t, p) {
      rot(p, 'rightUpperArm', ['z', -0.75], ['y', 0.2]);
      rot(p, 'rightLowerArm', ['z', -1.3 + 0.35 * wave(t, 1.6)]);
      rot(p, 'rightHand', ['z', 0.2 * wave(t, 1.6)]);
      rot(p, 'head', ['z', -0.1], ['y', -0.1]);
    }
  },
  jump: {
    label: '⬆️ Jump', duration: 1.5, face: 'happy',
    pose(t, p) {
      // crouch 0-0.35, in the air 0.35-0.95, land and stand 0.95-1.5
      const crouch = t < 0.35 ? ease(t / 0.35) : t < 0.5 ? 1 - ease((t - 0.35) / 0.15) : t < 0.95 ? 0 : t < 1.1 ? ease((t - 0.95) / 0.15) : 1 - ease((t - 1.1) / 0.4);
      const air = t > 0.35 && t < 0.95 ? Math.sin(((t - 0.35) / 0.6) * Math.PI) : 0;
      for (const [side, s] of [['left', 1], ['right', -1]]) {
        rot(p, `${side}UpperLeg`, ['x', -0.7 * crouch - 0.25 * air]);
        rot(p, `${side}LowerLeg`, ['x', 1.3 * crouch + 0.4 * air]);
        rot(p, `${side}Foot`, ['x', -0.5 * crouch]);
        rot(p, `${side}UpperArm`, ['z', s * (-ARM_DOWN + 1.9 * air)], ['x', 0.4 * crouch]);
      }
      rot(p, 'spine', ['x', 0.35 * crouch]);
      p.hips.set(0, -0.18 * crouch + 0.35 * air, 0);
    }
  },
  spin: {
    label: '🌀 Spin', duration: 1.8, face: 'happy',
    pose(t, p) {
      const k = ease(Math.min(1, t / 1.6));
      p.yaw = Math.PI * 2 * k;
      const out = Math.sin(k * Math.PI);
      rot(p, 'leftUpperArm', ['z', -ARM_DOWN + 1.0 * out]);
      rot(p, 'rightUpperArm', ['z', ARM_DOWN - 1.0 * out]);
      rot(p, 'head', ['z', 0.15 * out]);
    }
  },
  run: {
    label: '🏃 Run', duration: 3.2,
    pose(t, p) {
      const s = wave(t, 2.2);
      rot(p, 'leftUpperLeg', ['x', -0.9 * Math.max(0, s)]);
      rot(p, 'rightUpperLeg', ['x', -0.9 * Math.max(0, -s)]);
      rot(p, 'leftLowerLeg', ['x', 1.4 * Math.max(0, s)]);
      rot(p, 'rightLowerLeg', ['x', 1.4 * Math.max(0, -s)]);
      rot(p, 'leftUpperArm', ['z', -1.35], ['x', 0.7 * s]);
      rot(p, 'rightUpperArm', ['z', 1.35], ['x', -0.7 * s]);
      rot(p, 'leftLowerArm', ['y', -1.4]);
      rot(p, 'rightLowerArm', ['y', 1.4]);
      rot(p, 'spine', ['x', 0.12], ['y', 0.08 * s]);
      p.hips.set(0, 0.05 * Math.abs(s), 0);
    }
  },
  stretch: {
    label: '🙆 Stretch', duration: 3.2,
    pose(t, p) {
      const up = Math.sin(Math.min(1, t / 3) * Math.PI);
      rot(p, 'leftUpperArm', ['z', -ARM_DOWN + 2.7 * up]);
      rot(p, 'rightUpperArm', ['z', ARM_DOWN - 2.7 * up]);
      rot(p, 'leftLowerArm', ['z', 0.3 * up]);
      rot(p, 'rightLowerArm', ['z', -0.3 * up]);
      rot(p, 'spine', ['x', -0.12 * up]);
      rot(p, 'head', ['x', -0.2 * up]);
      p.hips.set(0, 0.03 * up, 0);
    }
  },
  look: {
    label: '👀 Look around', duration: 3.4,
    pose(t, p) {
      const k = Math.sin((t / 3.4) * Math.PI * 2);
      rot(p, 'neck', ['y', 0.3 * k]);
      rot(p, 'head', ['y', 0.5 * k], ['x', 0.08]);
      rot(p, 'spine', ['y', 0.15 * k]);
    }
  },
  dance: {
    label: '💃 Dance', duration: 4.2, face: 'happy',
    pose(t, p) {
      const beat = wave(t, 2);
      const sway = wave(t, 1);
      rot(p, 'hips', ['y', 0.25 * sway]);
      rot(p, 'spine', ['z', 0.1 * sway]);
      rot(p, 'leftUpperArm', ['z', -0.6 + 0.5 * beat], ['x', -0.3]);
      rot(p, 'rightUpperArm', ['z', 0.6 + 0.5 * beat], ['x', -0.3]);
      rot(p, 'leftLowerArm', ['y', -1.2]);
      rot(p, 'rightLowerArm', ['y', 1.2]);
      rot(p, 'head', ['z', 0.12 * sway]);
      for (const side of ['left', 'right']) {
        rot(p, `${side}UpperLeg`, ['x', -0.25 * Math.abs(beat)]);
        rot(p, `${side}LowerLeg`, ['x', 0.5 * Math.abs(beat)]);
      }
      p.hips.set(0.05 * sway, -0.06 * Math.abs(beat), 0);
    }
  },
  clap: {
    label: '👏 Clap', duration: 2.6, face: 'happy',
    pose(t, p) {
      const c = 0.5 + 0.5 * wave(t, 2.5);
      rot(p, 'leftUpperArm', ['z', -0.9], ['y', -1.0 - 0.35 * c]);
      rot(p, 'rightUpperArm', ['z', 0.9], ['y', 1.0 + 0.35 * c]);
      rot(p, 'leftLowerArm', ['y', -0.7]);
      rot(p, 'rightLowerArm', ['y', 0.7]);
      rot(p, 'head', ['x', 0.05]);
    }
  },
  bow: {
    label: '🙇 Bow', duration: 2.6,
    pose(t, p) {
      const k = Math.sin(Math.min(1, t / 2.4) * Math.PI);
      rot(p, 'spine', ['x', 0.45 * k]);
      rot(p, 'chest', ['x', 0.2 * k]);
      rot(p, 'head', ['x', 0.25 * k]);
      armsDown(p, -0.1 * k, -0.1 * k);
    }
  }
};
