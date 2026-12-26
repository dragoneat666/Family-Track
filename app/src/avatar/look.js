import * as THREE from 'three';

// A kid's own look on top of a base avatar, from the base's parts set
// (parts.json, uploaded with the avatar in Kids Setup -> Avatars):
// - colors: a tint multiplied into named materials' color, shade color and
//   emissive color (VRoid's hair shine); #ffffff = as the file has it, tints
//   only darken, and every material with a listed name gets it (hair
//   materials repeat once per hairstyle);
// - show slots: one part of the avatar shown, the others hidden (hairstyles,
//   clothes, each a group node in the file), and spring bone collider groups
//   named on an option (colliderGroups) only pushing while it's picked;
// - texture slots: another picture on one material (eye and eyebrow styles);
// - resting face slots: face shapes (morph targets) held all the time, like
//   a smile, faded out while the avatar talks, blinks or looks happy.
// A look is { colors: { skin: '#93644a', … }, slots: { iris: 'heart', … } };
// anything missing is the parts set's default, and so is a piece a grown-up
// hid (hidden: true) unless { hidden: true } is asked for (the parts viewer).
// A show option may name several parts (nodes) and an armLimit: the moves
// it rules out while worn (see avatarScene.js), and hides: slots it takes
// off while worn (picking one of those takes it off instead).
// Finishes: options that are one piece in different looks (the Minecraft
// chest in diamond, copper, iron and gold); kids see one piece with a row of
// finish swatches. Each finish stays its own option, with its own price.
// swaps on an option: while it shows, another slot shows another option in
// place of the kid's choice (the Minecraft chests show the flame sword in
// the hand, not at the hip, where it would stick through); the choice is
// kept. moves on an option: what the avatar does while it shows (a built-in
// action left out or played from a file, or an extra one; avatarScene.js).
// A tab color ({ slot, byOption }) is one color for a slot, kept when the
// kid wears another piece there: each piece has its own materials and
// default (as it's painted), and a piece that's locked, or a tab color
// nobody has picked yet, shows its default.

const outlineless = (name) => name.replace(/ \(Outline\)$/, '');
const HEX = /^#[0-9a-f]{6}$/i;

// The parts of the avatar a show option shows (none: an empty list).
export const nodesOf = (option) => option?.nodes || (option?.node ? [option.node] : []);

// A tab color's piece for what's worn (none: no color for it).
export const tabPiece = (c, slots) => c.byOption?.[slots?.[c.slot]] || null;

// The slots a worn piece takes off (its hides: the Minecraft chest hides the
// top): { <hidden slot>: { slot, option } of the piece hiding it }.
export function hiddenSlots(parts, slots) {
  const out = {};
  for (const s of parts?.slots || []) {
    const o = s.options.find((x) => x.id === slots?.[s.id]);
    for (const h of o?.hides || []) if (h !== s.id && !out[h]) out[h] = { slot: s, option: o };
  }
  return out;
}

// What each slot shows for a look's slots: nothing where a worn piece hides
// the slot, and another option where a shown piece swaps it. Returns {
// shown: { <slot>: option id or null }, swapped: { <slot>: { from, to, by:
// { slot, option } } } }.
export function shownSlots(parts, slots) {
  const hidden = hiddenSlots(parts, slots);
  const shown = {};
  for (const s of parts?.slots || []) shown[s.id] = hidden[s.id] && s.kind === 'show' ? null : slots?.[s.id] ?? null;
  const swapped = {};
  for (const s of parts?.slots || []) {
    const o = shown[s.id] != null && s.options.find((x) => x.id === shown[s.id]);
    for (const [slot, map] of Object.entries(o?.swaps || {})) {
      const from = slots?.[slot];
      if (swapped[slot] || shown[slot] == null || !map[from]) continue;
      swapped[slot] = { from, to: map[from], by: { slot: s, option: o } };
    }
  }
  for (const [slot, w] of Object.entries(swapped)) shown[slot] = w.to;
  return { shown, swapped };
}

// The moves the shown pieces change ({ <move>: false | file | { file,
// label } }, the first piece naming a move wins).
export function movesOf(parts, shown) {
  const out = {};
  for (const s of parts?.slots || []) {
    const o = shown?.[s.id] != null && s.options.find((x) => x.id === shown[s.id]);
    for (const [k, v] of Object.entries(o?.moves || {})) if (!(k in out)) out[k] = v;
  }
  return out;
}

// The files the shown pieces play all the time (an option's loop: the wings'
// flutter): only their expressions are used.
export function loopsOf(parts, shown) {
  const out = [];
  for (const s of parts?.slots || []) {
    const o = shown?.[s.id] != null && s.options.find((x) => x.id === shown[s.id]);
    if (o?.loop && !out.includes(o.loop)) out.push(o.loop);
  }
  return out;
}

// The slots after a kid picks option in slot: a piece that hides that slot
// comes off (picking a top takes the Minecraft chest off), back to the
// slot's "none" (else a piece with no parts, else its starting choice).
export function pick(parts, slots, slotId, option) {
  const next = { ...slots, [slotId]: option };
  for (const s of parts?.slots || []) {
    if (s.id === slotId) continue;
    const worn = s.options.find((o) => o.id === next[s.id]);
    if (!worn?.hides?.includes(slotId)) continue;
    const ok = s.options.filter((o) => !o.hidden && !o.hides?.includes(slotId));
    const off = ok.find((o) => o.id === 'none') || ok.find((o) => !nodesOf(o).length) || ok.find((o) => o.id === s.default) || ok[0];
    if (off) next[s.id] = off.id;
  }
  return next;
}

// A finish set (parts.finishes: the Minecraft armor's diamond, copper, iron
// and gold) and the options of a slot that are its finishes.
export const finishSet = (parts, id) => (parts?.finishes || []).find((f) => f.id === id) || null;

// The look with every color and slot filled in from the defaults (a tab
// color nobody picked stays out: each piece shows its own default).
export function fullLook(parts, look, { hidden = false } = {}) {
  const colors = {};
  const slots = {};
  for (const c of parts?.colors || []) {
    const v = look?.colors?.[c.id];
    if (HEX.test(v || '')) colors[c.id] = v.toLowerCase();
    else if (!c.byOption) colors[c.id] = c.default;
  }
  for (const s of parts?.slots || []) {
    const v = look?.slots?.[s.id];
    slots[s.id] = s.options.some((o) => o.id === v && (hidden || !o.hidden)) ? v : s.default;
  }
  return { colors, slots };
}

export class AvatarLook {
  // fileUrl(path) -> URL of a file in the parts set; headers for fetching it.
  constructor(vrm, parts, fileUrl, headers) {
    this.vrm = vrm;
    this.parts = parts;
    this.fileUrl = fileUrl;
    this.headers = headers || {};
    this.bitmaps = new Map(); // url -> Promise<ImageBitmap>
    this.orig = new Map(); // material -> { color, shade, map, shadeMap }
    this.faces = []; // meshes with the face shapes
    this.resting = {}; // morph name -> weight
    this.touched = new Set();
    vrm.scene.traverse((o) => {
      if (!o.isMesh) return;
      for (const m of [].concat(o.material)) {
        if (!this.orig.has(m)) {
          this.orig.set(m, { color: m.color?.clone(), shade: m.shadeColorFactor?.clone(), emissive: m.emissive?.clone(), map: m.map, shadeMap: m.shadeMultiplyTexture });
        }
      }
      if (o.morphTargetDictionary && Object.keys(o.morphTargetDictionary).some((n) => n.startsWith('Fcl_'))) this.faces.push(o);
    });
    // Each spring bone joint's collider groups as the file has them: a group
    // named on a show option only pushes while that option is picked.
    this.springGroups = new Map([...(vrm.springBoneManager?.joints || [])].map((j) => [j, j.colliderGroups]));
    this.applied = { colors: {}, slots: {} };
  }

  colliders(slots) {
    const listed = new Set();
    const active = new Set();
    for (const s of this.parts?.slots || []) {
      if (s.kind !== 'show') continue;
      for (const o of s.options) {
        for (const g of o.colliderGroups || []) {
          listed.add(g);
          if (slots && o.id === slots[s.id]) active.add(g);
        }
      }
    }
    for (const [j, all] of this.springGroups) j.colliderGroups = all.filter((g) => !listed.has(g.name) || active.has(g.name));
  }

  // Another parts set (re-uploaded): everything is put on again.
  setParts(parts, fileUrl) {
    // Parts the old set hid come back first, as the file has them.
    for (const s of this.parts?.slots || []) {
      if (s.kind !== 'show') continue;
      for (const o of s.options) {
        for (const n of nodesOf(o)) {
          const node = this.vrm.scene.getObjectByName(n);
          if (node) node.visible = true;
        }
      }
    }
    this.parts = parts;
    this.fileUrl = fileUrl;
    this.colliders(null);
    this.applied = { colors: {}, slots: {} };
  }

  materials(names) {
    return [...this.orig.keys()].filter((m) => names.includes(outlineless(m.name || '')));
  }

  tint(names, hex) {
    const t = new THREE.Color(hex);
    for (const m of this.materials(names)) {
      if (m.isOutline) continue;
      const o = this.orig.get(m);
      if (o.color && m.color) m.color.copy(o.color).multiply(t);
      if (o.shade && m.shadeColorFactor) m.shadeColorFactor.copy(o.shade).multiply(t);
      if (o.emissive && m.emissive) m.emissive.copy(o.emissive).multiply(t);
    }
  }

  // Show the chosen option's parts, hide the ones only other options name.
  // A name is needed: getObjectByName('') would find the avatar itself.
  show(slot, chosen) {
    const on = new Set(nodesOf(slot.options.find((o) => o.id === chosen)));
    for (const o of slot.options) {
      for (const n of nodesOf(o)) {
        const node = this.vrm.scene.getObjectByName(n);
        if (node) node.visible = on.has(n);
      }
    }
  }

  bitmap(path) {
    const url = this.fileUrl(path);
    if (!this.bitmaps.has(url)) {
      this.bitmaps.set(url, fetch(url, { headers: this.headers })
        .then((r) => { if (!r.ok) throw new Error(`Picture ${path}: ${r.status}`); return r.blob(); })
        .then((b) => createImageBitmap(b, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })));
    }
    return this.bitmaps.get(url);
  }

  // A material's picture swapped (on it and its outline copy); null = the file's own.
  async picture(name, path) {
    const bitmap = path ? await this.bitmap(path) : null;
    for (const m of this.materials([name])) {
      const o = this.orig.get(m);
      if (!o.map) continue;
      if (m.map && m.map !== o.map) m.map.dispose();
      let tex = o.map;
      if (bitmap) {
        tex = o.map.clone();
        tex.image = bitmap;
        tex.needsUpdate = true;
      }
      m.map = tex;
      if (o.shadeMap === o.map) m.shadeMultiplyTexture = tex;
    }
  }

  // Puts a look on (only what changed since the last one). options.hidden:
  // hidden pieces can be worn too.
  async apply(look, options) {
    const { colors, slots } = fullLook(this.parts, look, options);
    const tinted = {};
    for (const c of this.parts.colors || []) {
      let names = c.materials;
      let hex = colors[c.id];
      if (c.byOption) {
        const p = tabPiece(c, slots);
        if (!p) continue;
        names = p.materials;
        hex = p.locked || !hex ? p.default : hex;
      }
      tinted[c.id] = `${slots[c.slot] ?? ''}:${hex}`;
      if (this.applied.tinted?.[c.id] !== tinted[c.id]) this.tint(names, hex);
    }
    const resting = {};
    const pictures = [];
    // What shows: a slot another worn piece hides (the top under the
    // Minecraft chest) shows none of its parts, and one it swaps shows the
    // other option. The look keeps its choice.
    const { shown } = shownSlots(this.parts, slots);
    const was = this.applied.shown || this.applied.slots;
    for (const s of this.parts.slots || []) {
      const opt = s.options.find((o) => o.id === slots[s.id]);
      if (s.kind === 'texture' && this.applied.slots[s.id] !== slots[s.id]) {
        pictures.push(this.picture(s.material, opt?.texture || null));
      } else if (s.kind === 'show' && was[s.id] !== shown[s.id]) {
        this.show(s, shown[s.id]);
      } else if (s.kind === 'restingFace') {
        Object.assign(resting, opt?.restingFace || {});
      }
    }
    this.colliders(shown);
    // The moves the pieces worn now rule out (the diamond chest's shoulder boxes).
    this.armLimits = (this.parts.slots || []).filter((s) => s.kind === 'show')
      .map((s) => s.options.find((o) => o.id === shown[s.id])?.armLimit).filter(Boolean);
    // What the pieces shown now do to the moves (the flame sword's own run).
    this.moves = movesOf(this.parts, shown);
    this.loops = loopsOf(this.parts, shown);
    this.resting = resting;
    for (const n of Object.keys(resting)) this.touched.add(n);
    this.applied = { colors, slots, shown, tinted };
    await Promise.all(pictures);
  }

  // The slots whose worn piece is on but can't be seen, because other
  // slots' pieces cover all of it (the robot chest and robot arms over a
  // shirt: each slot's "none" holds the body parts that piece covers, so
  // with both on, every part of the shirt sits in a hidden group):
  // { <slot>: [{ slot, option } of each piece covering it] }. A slot that a
  // piece hides outright (hiddenSlots) isn't listed.
  covered() {
    const out = {};
    const { slots, shown } = this.applied;
    if (!shown) return out;
    const owners = new Map();
    for (const s of this.parts?.slots || []) {
      if (s.kind !== 'show') continue;
      for (const o of s.options) for (const n of nodesOf(o)) if (!owners.has(n)) owners.set(n, s);
    }
    const root = this.vrm.scene;
    for (const s of this.parts?.slots || []) {
      if (s.kind !== 'show' || !shown[s.id]) continue;
      const by = new Map();
      let meshes = 0;
      let seen = false;
      for (const n of nodesOf(s.options.find((o) => o.id === shown[s.id]))) {
        root.getObjectByName(n)?.traverse((m) => {
          if (seen || !m.isMesh) return;
          meshes++;
          const off = [];
          for (let x = m; x && x !== root; x = x.parent) if (!x.visible) off.push(x);
          if (!off.length) { seen = true; return; }
          for (const x of off) {
            // Only a piece that's worn covers (not a slot's "none").
            const owner = owners.get(x.name);
            const worn = owner && owner.id !== s.id && owner.options.find((o) => o.id === slots[owner.id]);
            if (worn && worn.id !== 'none' && nodesOf(worn).length) by.set(owner.id, owner);
          }
        });
      }
      if (seen || !meshes || !by.size) continue;
      out[s.id] = [...by.values()].map((o) => ({ slot: o, option: o.options.find((x) => x.id === slots[o.id]) })).filter((c) => c.option);
    }
    return out;
  }

  // Each frame, around vrm.update(): three-vrm sets face shapes used by
  // expressions back each update, and leaves the others, so clear what we
  // set, let it update, then add the resting face on top.
  beforeUpdate() {
    for (const m of this.faces) {
      for (const n of this.touched) {
        const i = m.morphTargetDictionary[n];
        if (i != null) m.morphTargetInfluences[i] = 0;
      }
    }
  }

  afterUpdate() {
    const em = this.vrm.expressionManager;
    const g = (k) => em?.getValue(k) || 0;
    const mouthBusy = Math.min(1, g('aa') + g('ih') + g('ou') + g('ee') + g('oh') + g('happy'));
    const eyesBusy = Math.min(1, g('blink') + g('happy'));
    for (const m of this.faces) {
      for (const [n, w] of Object.entries(this.resting)) {
        const i = m.morphTargetDictionary[n];
        if (i == null) continue;
        const k = /MTH|HA_/.test(n) ? w * (1 - mouthBusy) : /EYE/.test(n) ? w * (1 - eyesBusy) : w;
        m.morphTargetInfluences[i] = Math.min(1, m.morphTargetInfluences[i] + k);
      }
    }
  }

  dispose() {
    for (const [m, o] of this.orig) if (m.map && m.map !== o.map) m.map.dispose();
    for (const p of this.bitmaps.values()) p.then((b) => b.close?.()).catch(() => {});
  }
}
