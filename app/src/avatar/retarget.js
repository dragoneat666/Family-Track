import * as THREE from 'three';
import { stayInPlace } from '../three/dance.js';

// Fitting a Mixamo-style animation (bones named like "mixamorig:LeftArm",
// "LeftArm" or "Spine01") to a VRM avatar's humanoid bones, whatever its
// size and shape.
//
// A VRM stands in a T-pose and its "normalized" bones all start unrotated,
// so a move is turned into how far each bone has turned from a T-pose. The
// rig the move was made on may stand differently: Mixamo downloads are in a
// T-pose, but rigs from Meshy stand in an A-pose (arms down at an angle). So
// that rig is first put into a T-pose (arms straight out, legs straight
// down) and each bone's turn is measured from there:
//   avatar bone = T(parent) * animated bone * T(bone)^-1
// where T is a bone's world rotation in that T-pose. (The same sum as the
// three-vrm Mixamo example, which measures from the rig's own rest pose.)

const NAMES = {
  hips: 'hips', spine: 'spine', spine1: 'chest', spine01: 'chest', spine2: 'upperChest', spine02: 'upperChest', chest: 'chest', upperchest: 'upperChest',
  neck: 'neck', head: 'head'
};
for (const side of ['left', 'right']) {
  Object.assign(NAMES, {
    [`${side}shoulder`]: `${side}Shoulder`, [`${side}arm`]: `${side}UpperArm`, [`${side}forearm`]: `${side}LowerArm`, [`${side}hand`]: `${side}Hand`,
    [`${side}upleg`]: `${side}UpperLeg`, [`${side}leg`]: `${side}LowerLeg`, [`${side}foot`]: `${side}Foot`, [`${side}toebase`]: `${side}Toes`
  });
  const fingers = { thumb: ['Metacarpal', 'Proximal', 'Distal'], index: ['Proximal', 'Intermediate', 'Distal'], middle: ['Proximal', 'Intermediate', 'Distal'], ring: ['Proximal', 'Intermediate', 'Distal'], pinky: ['Proximal', 'Intermediate', 'Distal'] };
  for (const [f, parts] of Object.entries(fingers)) {
    const vrmFinger = f === 'pinky' ? 'Little' : f[0].toUpperCase() + f.slice(1);
    parts.forEach((p, i) => { NAMES[`${side}hand${f}${i + 1}`] = `${side}${vrmFinger}${p}`; });
  }
}
// "mixamorig:LeftArm" (GLTFLoader drops the colon) / "mixamorig9LeftArm" / "LeftArm" -> "leftarm"
const key = (name) => name.replace(/^mixamorig\d*:?/i, '').replace(/[^a-z0-9]/gi, '').toLowerCase();
export const humanBoneOf = (name) => NAMES[key(name)] || null;

const _q = new THREE.Quaternion();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();

// Put the move's rig into a T-pose in place (motionScene is its own copy).
function toTPose(bones) {
  const chains = [];
  for (const [side, x] of [['left', 1], ['right', -1]]) {
    chains.push([`${side}UpperArm`, `${side}LowerArm`, new THREE.Vector3(x, 0, 0)]);
    chains.push([`${side}LowerArm`, `${side}Hand`, new THREE.Vector3(x, 0, 0)]);
    chains.push([`${side}UpperLeg`, `${side}LowerLeg`, new THREE.Vector3(0, -1, 0)]);
    chains.push([`${side}LowerLeg`, `${side}Foot`, new THREE.Vector3(0, -1, 0)]);
  }
  for (const [name, childName, target] of chains) {
    const bone = bones.get(name);
    const child = bones.get(childName);
    if (!bone || !child) continue;
    bone.updateWorldMatrix(true, true);
    const dir = child.getWorldPosition(_b).sub(bone.getWorldPosition(_a)).normalize();
    if (dir.lengthSq() < 0.5) continue;
    const turn = new THREE.Quaternion().setFromUnitVectors(dir, target);
    const world = bone.getWorldQuaternion(new THREE.Quaternion());
    const parentWorld = bone.parent.getWorldQuaternion(new THREE.Quaternion());
    bone.quaternion.copy(parentWorld.invert().multiply(turn.multiply(world)));
  }
  for (const b of bones.values()) b.updateWorldMatrix(true, false);
}

// clip: the move's AnimationClip; motionScene: the scene it came in (its
// bones at rest); vrm: the avatar; hipsRest / hipsHeight: where its
// normalized hips bone stands at rest, and how high that is off the floor.
// Returns a clip for the avatar's normalized bones, or null if nothing in it
// fits.
export function retargetClip(clip, motionScene, vrm, hipsRest, hipsHeight) {
  const scene = motionScene.clone(true);
  const bones = new Map();
  scene.traverse((o) => {
    const h = humanBoneOf(o.name);
    if (h && !bones.has(h)) bones.set(h, o);
  });
  const hipsNode = bones.get('hips');
  if (!hipsNode) return null;
  scene.updateMatrixWorld(true);
  const restHips = hipsNode.getWorldPosition(new THREE.Vector3());
  const hipsParentWorld = hipsNode.parent.matrixWorld.clone();
  toTPose(bones);

  // T-pose world rotations of each bone and of its parent.
  const tWorld = new Map();
  const tParent = new Map();
  for (const [h, node] of bones) {
    tWorld.set(h, node.getWorldQuaternion(new THREE.Quaternion()));
    tParent.set(h, node.parent.getWorldQuaternion(new THREE.Quaternion()));
  }

  const vrm0 = vrm.meta?.metaVersion === '0';
  const humanoid = vrm.humanoid;
  // (Both stand on y = 0.)
  const scale = hipsHeight / Math.max(0.01, restHips.y);

  const tracks = [];
  for (const track of clip.tracks) {
    const [nodeName, prop] = [track.name.slice(0, track.name.lastIndexOf('.')), track.name.slice(track.name.lastIndexOf('.') + 1)];
    const h = humanBoneOf(nodeName);
    const target = h && humanoid.getNormalizedBoneNode(h);
    if (!target || bones.get(h)?.name !== nodeName) continue;
    if (prop === 'quaternion') {
      const values = new Float32Array(track.values.length);
      const pw = tParent.get(h);
      const inv = tWorld.get(h).clone().invert();
      for (let i = 0; i < values.length; i += 4) {
        _q.fromArray(track.values, i);
        _q.premultiply(pw).multiply(inv);
        if (vrm0) { _q.x = -_q.x; _q.z = -_q.z; }
        _q.toArray(values, i);
      }
      tracks.push(new THREE.QuaternionKeyframeTrack(`${target.name}.quaternion`, track.times, values));
    } else if (prop === 'position' && h === 'hips') {
      // Where the hips go, as a change from where they stand, sized to the avatar.
      const values = new Float32Array(track.values.length);
      for (let i = 0; i < values.length; i += 3) {
        _a.fromArray(track.values, i).applyMatrix4(hipsParentWorld).sub(restHips).multiplyScalar(scale);
        if (vrm0) { _a.x = -_a.x; _a.z = -_a.z; }
        _a.add(hipsRest).toArray(values, i);
      }
      const t = new THREE.VectorKeyframeTrack(`${target.name}.position`, track.times, values);
      stayInPlace(t);
      tracks.push(t);
    }
  }
  if (!tracks.length) return null;
  return new THREE.AnimationClip(clip.name, clip.duration, tracks);
}
