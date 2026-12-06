import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { WORLD_COLORS, WORLD_NAMES, bookOf, data, loadAtlas, verseRef, verseText } from './data.js';
import { RINGS } from './map.js';
import { el, snippet } from './util.js';

// One universe: three orbits (Old Testament, New Testament, Qur'an), each book a cluster of its verses,
// a sun made of every name, and arcs that carry the connections between clusters.

const GROUP_COLORS = ['#fff2b3', '#ffb86b', '#ff7aa8', '#7ad7ff', '#8a93a8'];
const KIND_GROUP = {};
RINGS.forEach((ring, index) => ring.kinds.forEach((kind) => { KIND_GROUP[kind] = index; }));
const ORBITS = [
  { world: 'ot', radius: 250, tilt: 0.1, speed: 0.011 },
  { world: 'nt', radius: 170, tilt: -0.24, speed: 0.019 },
  { world: 'q', radius: 330, tilt: 0.3, speed: 0.007 },
];
const SUN = 3; // index of the sun among the transforms
const SUN_RADIUS = 36;
const SEGMENTS = 22;
const ARC_CAP = 2600;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const POINT_VERTEX = `
  attribute vec3 aColor;
  attribute float aSize;
  attribute float aGlow;
  uniform float uScale;
  uniform float uBase;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec4 view = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * view;
    gl_PointSize = max(1.2, aSize * (1.0 + aGlow * 2.2) * uScale / -view.z);
    vColor = aColor * (1.0 + aGlow * 1.6);
    vAlpha = aGlow > 0.01 ? 1.0 : uBase;
  }`;
const POINT_FRAGMENT = `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - vec2(0.5));
    if (d > 0.5) discard;
    float a = smoothstep(0.5, 0.05, d);
    gl_FragColor = vec4(vColor, a * vAlpha);
  }`;
const ARC_VERTEX = `
  uniform mat4 uTransforms[4];
  attribute float aT;
  attribute vec3 aStart;
  attribute vec3 aEnd;
  attribute vec2 aOwner;
  attribute vec3 aColor;
  attribute float aAlpha;
  varying vec3 vColor;
  varying float vAlpha;
  mat4 transformOf(float i) {
    if (i < 0.5) return uTransforms[0];
    if (i < 1.5) return uTransforms[1];
    if (i < 2.5) return uTransforms[2];
    return uTransforms[3];
  }
  void main() {
    vec3 s = (transformOf(aOwner.x) * vec4(aStart, 1.0)).xyz;
    vec3 e = (transformOf(aOwner.y) * vec4(aEnd, 1.0)).xyz;
    float span = length(e - s);
    vec3 c = (s + e) * 0.5 * 0.5 + vec3(0.0, span * 0.42 + 14.0, 0.0);
    float t = aT;
    vec3 p = (1.0 - t) * (1.0 - t) * s + 2.0 * (1.0 - t) * t * c + t * t * e;
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
    vColor = aColor;
    vAlpha = aAlpha * (0.25 + 0.75 * sin(t * 3.14159265));
  }`;
const ARC_FRAGMENT = `
  uniform float uOpacity;
  varying vec3 vColor;
  varying float vAlpha;
  void main() { gl_FragColor = vec4(vColor, vAlpha * uOpacity); }`;

function glowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const context = canvas.getContext('2d');
  const gradient = context.createRadialGradient(64, 64, 0, 64, 64, 64);
  gradient.addColorStop(0, 'rgba(255,240,190,1)');
  gradient.addColorStop(0.25, 'rgba(255,200,110,0.55)');
  gradient.addColorStop(1, 'rgba(255,160,60,0)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(canvas);
}

export async function createCosmos(container, { onPick }) {
  const atlas = await loadAtlas();
  const books = data.books;
  const bookIndex = (id) => data.bookById.get(id)?.index;

  // ---------- layout: every verse gets a place inside its book's cluster ----------
  const verseCount = data.verses.length;
  const versePosition = new Float32Array(verseCount * 3);
  const verseRing = new Uint8Array(verseCount);
  const verseSlot = new Uint32Array(verseCount); // index inside its ring's point buffer
  const rings = ORBITS.map((orbit) => ({ ...orbit, ids: [], books: [] }));
  const ringOfWorld = { ot: 0, nt: 1, q: 2 };
  books.forEach((book) => {
    book.radiusUnits = 2.6 + 0.55 * Math.sqrt(book.verseCount);
    rings[ringOfWorld[book.world]].books.push(book);
  });
  for (const ring of rings) {
    const total = ring.books.reduce((sum, book) => sum + book.radiusUnits * 2 + 7, 0);
    ring.radius = Math.max(ring.radius, (total * 1.08) / (Math.PI * 2));
    let used = 0;
    for (const book of ring.books) {
      const share = book.radiusUnits * 2 + 7;
      const angle = ((used + share / 2) / total) * Math.PI * 2;
      used += share;
      const random = mulberry32(book.index * 7919 + 13);
      book.center = new THREE.Vector3(Math.cos(angle) * ring.radius, (random() - 0.5) * 14, Math.sin(angle) * ring.radius);
      book.ring = ringOfWorld[book.world];
      const normal = new THREE.Vector3(random() - 0.5, random() * 0.8 + 0.4, random() - 0.5).normalize();
      const u = new THREE.Vector3().crossVectors(normal, new THREE.Vector3(0, 0, 1)).normalize();
      if (!Number.isFinite(u.x) || u.lengthSq() < 0.1) u.set(1, 0, 0);
      const v = new THREE.Vector3().crossVectors(normal, u).normalize();
      const count = book.verseCount;
      for (let i = 0; i < count; i += 1) {
        const id = book.start + i;
        const along = Math.sqrt((i + 0.5) / count);
        const radius = book.radiusUnits * along;
        const phi = i * 2.399963;
        const thickness = (random() + random() + random() - 1.5) * 0.18 * book.radiusUnits * (0.4 + along);
        const point = book.center.clone()
          .addScaledVector(u, Math.cos(phi) * radius)
          .addScaledVector(v, Math.sin(phi) * radius)
          .addScaledVector(normal, thickness);
        versePosition.set([point.x, point.y, point.z], id * 3);
        verseRing[id] = book.ring;
        verseSlot[id] = ring.ids.length;
        ring.ids.push(id);
      }
    }
  }

  // ---------- scene ----------
  const canvas = el('canvas', { class: 'graph-canvas' });
  const tooltip = el('div', { class: 'graph-tip', hidden: true });
  const labels = el('div', { class: 'graph-labels' });
  const stats = el('span', { class: 'graph-stats' });
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 1, 6000);
  const home = new THREE.Vector3(0, 420, 820);
  camera.position.copy(home);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.maxDistance = 2400;
  controls.minDistance = 14;

  const pointUniforms = { uScale: { value: 330 }, uBase: { value: 1 } };
  const spins = [];
  const pointBuffers = [];
  const tint = new THREE.Color();
  rings.forEach((ring, index) => {
    const tilt = new THREE.Group();
    tilt.rotation.x = ring.tilt;
    tilt.rotation.z = ring.tilt * 0.4;
    const spin = new THREE.Group();
    tilt.add(spin);
    scene.add(tilt);
    spins.push(spin);

    const count = ring.ids.length;
    const position = new Float32Array(count * 3);
    const color = new Float32Array(count * 3);
    const size = new Float32Array(count);
    const glow = new Float32Array(count);
    const base = new THREE.Color(WORLD_COLORS[ring.world]);
    ring.ids.forEach((id, slot) => {
      position.set(versePosition.subarray(id * 3, id * 3 + 3), slot * 3);
      const book = bookOf(id);
      const along = Math.sqrt((id - book.start + 0.5) / book.verseCount);
      tint.copy(base).lerp(new THREE.Color('#ffffff'), 0.5 * (1 - along));
      color.set([tint.r, tint.g, tint.b], slot * 3);
      size[slot] = book.verseCount < 120 ? 2.6 : 1.9;
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geometry.setAttribute('aColor', new THREE.BufferAttribute(color, 3));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geometry.setAttribute('aGlow', new THREE.BufferAttribute(glow, 1));
    const points = new THREE.Points(geometry, new THREE.ShaderMaterial({
      vertexShader: POINT_VERTEX, fragmentShader: POINT_FRAGMENT, uniforms: pointUniforms,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    points.frustumCulled = false;
    spin.add(points);
    pointBuffers.push({ position, glow, geometry });

    // The orbit itself, drawn as a faint dotted ellipse.
    const loop = [];
    for (let i = 0; i <= 160; i += 1) {
      const angle = (i / 160) * Math.PI * 2;
      loop.push(new THREE.Vector3(Math.cos(angle) * ring.radius, 0, Math.sin(angle) * ring.radius));
    }
    const orbit = new THREE.Line(new THREE.BufferGeometry().setFromPoints(loop),
      new THREE.LineDashedMaterial({ color: WORLD_COLORS[ring.world], dashSize: 3, gapSize: 9, transparent: true, opacity: 0.3 }));
    orbit.computeLineDistances();
    tilt.add(orbit);
  });

  // The sun: one point for every name, in a golden sphere.
  const entities = [...data.entities].sort((a, b) => b.mentionCount - a.mentionCount);
  const sunGroup = new THREE.Group();
  const sunSpin = new THREE.Group();
  sunGroup.add(sunSpin);
  scene.add(sunGroup);
  const sunPosition = new Float32Array(entities.length * 3);
  const sunColor = new Float32Array(entities.length * 3);
  const sunSize = new Float32Array(entities.length);
  const sunGlow = new Float32Array(entities.length);
  const entitySlot = new Map();
  entities.forEach((entity, i) => {
    const y = 1 - (i / Math.max(1, entities.length - 1)) * 2;
    const ringRadius = Math.sqrt(1 - y * y);
    const theta = i * 2.399963;
    sunPosition.set([Math.cos(theta) * ringRadius * SUN_RADIUS, y * SUN_RADIUS, Math.sin(theta) * ringRadius * SUN_RADIUS], i * 3);
    tint.set('#ffcf6b').lerp(new THREE.Color('#fff7dc'), Math.min(1, Math.log10(entity.mentionCount + 1) / 3.4));
    sunColor.set([tint.r, tint.g, tint.b], i * 3);
    sunSize[i] = 2.2 + Math.min(4.5, Math.log10(entity.mentionCount + 1) * 1.5);
    entitySlot.set(entity.id, i);
  });
  const sunGeometry = new THREE.BufferGeometry();
  sunGeometry.setAttribute('position', new THREE.BufferAttribute(sunPosition, 3));
  sunGeometry.setAttribute('aColor', new THREE.BufferAttribute(sunColor, 3));
  sunGeometry.setAttribute('aSize', new THREE.BufferAttribute(sunSize, 1));
  sunGeometry.setAttribute('aGlow', new THREE.BufferAttribute(sunGlow, 1));
  const sunPoints = new THREE.Points(sunGeometry, new THREE.ShaderMaterial({
    vertexShader: POINT_VERTEX, fragmentShader: POINT_FRAGMENT, uniforms: pointUniforms,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  sunPoints.frustumCulled = false;
  sunSpin.add(sunPoints);
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.85 }));
  halo.scale.set(SUN_RADIUS * 6, SUN_RADIUS * 6, 1);
  scene.add(halo);

  // A faint field of distant stars.
  const stars = new Float32Array(1800 * 3);
  const random = mulberry32(99);
  for (let i = 0; i < 1800; i += 1) {
    const radius = 1700 + random() * 700;
    const theta = random() * Math.PI * 2;
    const phi = Math.acos(2 * random() - 1);
    stars.set([radius * Math.sin(phi) * Math.cos(theta), radius * Math.cos(phi), radius * Math.sin(phi) * Math.sin(theta)], i * 3);
  }
  const starGeometry = new THREE.BufferGeometry();
  starGeometry.setAttribute('position', new THREE.BufferAttribute(stars, 3));
  scene.add(new THREE.Points(starGeometry, new THREE.PointsMaterial({ color: 0x8892b0, size: 1.4, sizeAttenuation: false, transparent: true, opacity: 0.55 })));

  // ---------- arcs ----------
  const transforms = [spins[0].matrixWorld, spins[1].matrixWorld, spins[2].matrixWorld, sunSpin.matrixWorld];
  const arcUniforms = { uTransforms: { value: transforms }, uOpacity: { value: 1 } };
  const arcMaterial = new THREE.ShaderMaterial({ vertexShader: ARC_VERTEX, fragmentShader: ARC_FRAGMENT, uniforms: arcUniforms,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });

  function arcMesh(items) {
    const vertices = items.length * SEGMENTS * 2;
    const t = new Float32Array(vertices);
    const start = new Float32Array(vertices * 3);
    const end = new Float32Array(vertices * 3);
    const owner = new Float32Array(vertices * 2);
    const color = new Float32Array(vertices * 3);
    const alpha = new Float32Array(vertices);
    let cursor = 0;
    for (const item of items) {
      for (let s = 0; s < SEGMENTS; s += 1) {
        for (const step of [s, s + 1]) {
          t[cursor] = step / SEGMENTS;
          start.set(item.a, cursor * 3);
          end.set(item.b, cursor * 3);
          owner[cursor * 2] = item.ringA;
          owner[cursor * 2 + 1] = item.ringB;
          color.set(item.color, cursor * 3);
          alpha[cursor] = item.alpha;
          cursor += 1;
        }
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(vertices * 3), 3));
    geometry.setAttribute('aT', new THREE.BufferAttribute(t, 1));
    geometry.setAttribute('aStart', new THREE.BufferAttribute(start, 3));
    geometry.setAttribute('aEnd', new THREE.BufferAttribute(end, 3));
    geometry.setAttribute('aOwner', new THREE.BufferAttribute(owner, 2));
    geometry.setAttribute('aColor', new THREE.BufferAttribute(color, 3));
    geometry.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
    const mesh = new THREE.LineSegments(geometry, arcMaterial);
    mesh.frustumCulled = false;
    return mesh;
  }

  let staticArcs = null;
  let focusArcs = null;
  function replace(current, next) {
    if (current) { scene.remove(current); current.geometry.dispose(); }
    if (next) scene.add(next);
    return next;
  }

  const groupToggles = [true, true, true, true, true];
  const state = { density: 1400, paused: false, selection: null, sun: true };

  // Mentions of names inside each book decide how brightly the sun reaches that book.
  const sunReach = new Float32Array(books.length);
  for (const entity of data.entities) {
    for (const world of ['ot', 'nt', 'q']) for (const id of entity.verses[world]) sunReach[bookOf(id).index] += 1;
  }

  function buildStatic() {
    const items = [];
    const rows = atlas.pairs.map((row) => {
      let score = 0;
      for (let g = 0; g < 5; g += 1) if (groupToggles[g]) score += row[2 + g];
      return { row, score };
    }).filter((entry) => entry.score > 0).sort((a, b) => b.score - a.score).slice(0, state.density);
    const top = rows.length ? rows[0].score : 1;
    for (const { row, score } of rows) {
      const first = books[bookIndex(row[0])];
      const second = books[bookIndex(row[1])];
      if (!first || !second) continue;
      const mix = [0, 0, 0];
      let weight = 0;
      for (let g = 0; g < 5; g += 1) {
        if (!groupToggles[g]) continue;
        const c = new THREE.Color(GROUP_COLORS[g]);
        mix[0] += c.r * row[2 + g]; mix[1] += c.g * row[2 + g]; mix[2] += c.b * row[2 + g];
        weight += row[2 + g];
      }
      items.push({ a: first.center.toArray(), b: second.center.toArray(), ringA: first.ring, ringB: second.ring,
        color: mix.map((value) => value / weight), alpha: 0.05 + 0.4 * Math.sqrt(score / top) });
    }
    if (state.sun) {
      const peak = Math.max(...sunReach, 1);
      books.forEach((book) => {
        const reach = sunReach[book.index];
        if (reach < 15) return;
        items.push({ a: [0, 0, 0], b: book.center.toArray(), ringA: SUN, ringB: book.ring, color: [1, 0.82, 0.42],
          alpha: 0.05 + 0.28 * Math.sqrt(reach / peak) });
      });
    }
    staticArcs = replace(staticArcs, arcMesh(items));
    stats.textContent = `${rows.length.toLocaleString()} book-to-book arcs · ${data.verses.length.toLocaleString()} verses · ${data.entities.length.toLocaleString()} names`;
  }

  // ---------- glow ----------
  let glowed = [];
  function clearGlow() {
    for (const { ring, slot } of glowed) pointBuffers[ring].glow[slot] = 0;
    glowed = [];
    sunGlow.fill(0);
    pointBuffers.forEach((buffer) => { buffer.geometry.attributes.aGlow.needsUpdate = true; });
    sunGeometry.attributes.aGlow.needsUpdate = true;
  }
  function glowVerse(id, value) {
    const ring = verseRing[id];
    pointBuffers[ring].glow[verseSlot[id]] = value;
    glowed.push({ ring, slot: verseSlot[id] });
  }
  function commitGlow() {
    pointBuffers.forEach((buffer) => { buffer.geometry.attributes.aGlow.needsUpdate = true; });
    sunGeometry.attributes.aGlow.needsUpdate = true;
  }

  function worldOfVerse(id, out = new THREE.Vector3()) {
    out.set(versePosition[id * 3], versePosition[id * 3 + 1], versePosition[id * 3 + 2]);
    return out.applyMatrix4(spins[verseRing[id]].matrixWorld);
  }
  function worldOfBook(book, out = new THREE.Vector3()) {
    return out.copy(book.center).applyMatrix4(spins[book.ring].matrixWorld);
  }

  // ---------- camera ----------
  let tween = null;
  function flyTo(target, distance) {
    const direction = camera.position.clone().sub(controls.target).normalize();
    tween = { time: 0, fromTarget: controls.target.clone(), toTarget: target.clone(),
      fromPosition: camera.position.clone(), toPosition: target.clone().addScaledVector(direction, distance) };
  }

  // ---------- selections ----------
  function select(selection) {
    state.selection = selection;
    arcUniforms.uOpacity.value = 1;
    pointUniforms.uBase.value = selection ? 0.3 : 1;
    if (staticArcs) staticArcs.visible = !selection;
    clearGlow();
    focusArcs = replace(focusArcs, null);
    scene.updateMatrixWorld(true);
  }

  function clear(force = false) {
    if (!force && !state.selection) { refreshPanel(); return; }
    select(null);
    tween = null;
    flyTo(new THREE.Vector3(0, 0, 0), home.length());
    state.paused = pauseBox.checked;
    refreshPanel();
  }

  function focusVerse(id, links) {
    select({ type: 'verse', id });
    glowVerse(id, 1);
    const items = [];
    const origin = Array.from(versePosition.subarray(id * 3, id * 3 + 3));
    for (const link of links.slice(0, ARC_CAP)) {
      glowVerse(link.id, 0.8);
      const group = KIND_GROUP[link.kind] ?? 4;
      const c = new THREE.Color(GROUP_COLORS[group]);
      items.push({ a: origin, b: Array.from(versePosition.subarray(link.id * 3, link.id * 3 + 3)), ringA: verseRing[id], ringB: verseRing[link.id],
        color: [c.r, c.g, c.b], alpha: group === 0 ? 0.95 : group === 1 ? 0.55 : 0.4 });
    }
    commitGlow();
    focusArcs = replace(focusArcs, arcMesh(items));
    flyTo(worldOfVerse(id), 120);
    refreshPanel(`${verseRef(id)} · ${links.length.toLocaleString()} connections`);
  }

  function focusBook(bookId) {
    const book = data.bookById.get(bookId);
    if (!book) return;
    select({ type: 'book', id: bookId });
    for (let i = 0; i < book.verseCount; i += 1) glowVerse(book.start + i, 0.35);
    commitGlow();
    const items = [];
    const rowsOf = atlas.pairs.filter((row) => row[0] === bookId || row[1] === bookId);
    const top = Math.max(1, ...rowsOf.map((row) => row.slice(2).reduce((sum, value, g) => sum + (groupToggles[g] ? value : 0), 0)));
    for (const row of rowsOf) {
      const other = books[bookIndex(row[0] === bookId ? row[1] : row[0])];
      let weight = 0;
      const mix = [0, 0, 0];
      for (let g = 0; g < 5; g += 1) {
        if (!groupToggles[g]) continue;
        const c = new THREE.Color(GROUP_COLORS[g]);
        mix[0] += c.r * row[2 + g]; mix[1] += c.g * row[2 + g]; mix[2] += c.b * row[2 + g];
        weight += row[2 + g];
      }
      if (!weight || !other) continue;
      items.push({ a: book.center.toArray(), b: other.center.toArray(), ringA: book.ring, ringB: other.ring,
        color: mix.map((value) => value / weight), alpha: 0.18 + 0.7 * Math.sqrt(weight / top) });
    }
    focusArcs = replace(focusArcs, arcMesh(items));
    flyTo(worldOfBook(book), 40 + book.radiusUnits * 3.2);
    refreshPanel(`${book.name} · ${rowsOf.length} connected books`);
  }

  function focusEntity(entityId) {
    const slot = entitySlot.get(entityId);
    const entity = data.entityById.get(entityId);
    if (slot === undefined || !entity) return;
    select({ type: 'entity', id: entityId });
    sunGlow[slot] = 1;
    const origin = Array.from(sunPosition.subarray(slot * 3, slot * 3 + 3));
    const items = [];
    const all = ['ot', 'nt', 'q'].flatMap((world) => entity.verses[world]);
    const stride = Math.max(1, Math.ceil(all.length / ARC_CAP));
    all.forEach((id, i) => {
      glowVerse(id, 0.9);
      if (i % stride) return;
      const c = new THREE.Color(WORLD_COLORS[bookOf(id).world]);
      items.push({ a: origin, b: Array.from(versePosition.subarray(id * 3, id * 3 + 3)), ringA: SUN, ringB: verseRing[id],
        color: [c.r, c.g, c.b], alpha: 0.5 });
    });
    commitGlow();
    focusArcs = replace(focusArcs, arcMesh(items));
    flyTo(new THREE.Vector3(0, 0, 0), 620);
    refreshPanel(`${entity.name} · ${all.length.toLocaleString()} verses`);
  }

  // Verses whose meaning is close to a search: each lights up, brighter the closer it is, with an arc from the sun.
  function focusMatches(hits, query) {
    select({ type: 'matches', query });
    const items = [];
    const best = Math.max(0.01, ...hits.map((hit) => hit.score));
    for (const hit of hits.slice(0, ARC_CAP)) {
      const strength = 0.45 + 0.55 * Math.max(0, hit.score / best);
      glowVerse(hit.id, strength);
      const c = new THREE.Color(WORLD_COLORS[bookOf(hit.id).world]);
      items.push({ a: [0, 0, 0], b: Array.from(versePosition.subarray(hit.id * 3, hit.id * 3 + 3)), ringA: SUN, ringB: verseRing[hit.id],
        color: [c.r, c.g, c.b], alpha: 0.25 + 0.65 * strength });
    }
    commitGlow();
    focusArcs = replace(focusArcs, arcMesh(items));
    flyTo(new THREE.Vector3(0, 0, 0), home.length());
    refreshPanel(`“${query}” · ${hits.length.toLocaleString()} verses close in meaning`);
  }

  // ---------- picking ----------
  const projected = new THREE.Vector3();
  const viewProjection = new THREE.Matrix4();
  const model = new THREE.Matrix4();
  function nearest(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    camera.updateMatrixWorld();
    viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const best = { distance: 7, kind: null, id: null };
    const test = (px, py, pz, matrix, kind, id, radius = 0) => {
      projected.set(px, py, pz).applyMatrix4(matrix);
      const w = camera.projectionMatrix.elements[11] * projected.z + camera.projectionMatrix.elements[15];
      projected.applyMatrix4(camera.projectionMatrix);
      if (w <= 0 || Math.abs(projected.x) > 1.2 || Math.abs(projected.y) > 1.2) return;
      const sx = (projected.x * 0.5 + 0.5) * rect.width;
      const sy = (-projected.y * 0.5 + 0.5) * rect.height;
      const gap = Math.hypot(sx - x, sy - y) - radius;
      if (gap < best.distance) { best.distance = gap; best.kind = kind; best.id = id; }
    };
    // Names in the sun first, then verses, then whole books.
    model.copy(camera.matrixWorldInverse).multiply(sunSpin.matrixWorld);
    for (let i = 0; i < entities.length; i += 1) test(sunPosition[i * 3], sunPosition[i * 3 + 1], sunPosition[i * 3 + 2], model, 'entity', entities[i].id);
    const scale = rect.height / (2 * Math.tan((camera.fov * Math.PI) / 360));
    pointBuffers.forEach((buffer, ring) => {
      model.copy(camera.matrixWorldInverse).multiply(spins[ring].matrixWorld);
      const ids = rings[ring].ids;
      for (let slot = 0; slot < ids.length; slot += 1) test(buffer.position[slot * 3], buffer.position[slot * 3 + 1], buffer.position[slot * 3 + 2], model, 'verse', ids[slot]);
    });
    if (!best.kind) {
      best.distance = 4;
      for (const book of books) {
        model.copy(camera.matrixWorldInverse).multiply(spins[book.ring].matrixWorld);
        projected.copy(book.center).applyMatrix4(model);
        const depth = -projected.z;
        if (depth <= 0) continue;
        const radius = (book.radiusUnits * scale) / depth;
        test(book.center.x, book.center.y, book.center.z, model, 'book', book.id, Math.max(radius, 5));
      }
    }
    return best.kind ? best : null;
  }

  let hover = null;
  let pending = null;
  canvas.addEventListener('pointermove', (event) => { if (!event.buttons) pending = event; });
  let downAt = null;
  canvas.addEventListener('pointerdown', (event) => { downAt = [event.clientX, event.clientY]; pending = null; tooltip.hidden = true; });
  canvas.addEventListener('pointerup', (event) => {
    if (!downAt || Math.hypot(event.clientX - downAt[0], event.clientY - downAt[1]) > 4) return;
    const hit = nearest(event.clientX, event.clientY);
    if (hit) onPick(hit);
  });
  canvas.addEventListener('pointerleave', () => { pending = null; tooltip.hidden = true; });
  function describe(hit) {
    if (hit.kind === 'verse') return `${verseRef(hit.id)} — ${snippet(verseText(hit.id), 110)}`;
    if (hit.kind === 'entity') {
      const entity = data.entityById.get(hit.id);
      return `${entity.name} · ${entity.type} · OT ${entity.counts.ot} · NT ${entity.counts.nt} · Qur’an ${entity.counts.q}`;
    }
    const book = data.bookById.get(hit.id);
    return `${book.name} · ${WORLD_NAMES[book.world]} · ${book.verseCount.toLocaleString()} verses`;
  }

  // ---------- panel ----------
  const minimum = el('input', { type: 'range', min: 200, max: 4000, step: 100, value: state.density, 'aria-label': 'Number of book arcs' });
  const minimumValue = el('output', { class: 'inline' }, state.density.toLocaleString());
  const pauseBox = el('input', { type: 'checkbox', id: 'pause-orbit' });
  const sunBox = el('input', { type: 'checkbox', id: 'sun-arcs', checked: true });
  const status = el('p', { class: 'graph-status' });
  const toggles = RINGS.map((ring, index) => {
    const box = el('input', { type: 'checkbox', checked: true, id: `group-${index}` });
    box.addEventListener('change', () => {
      groupToggles[index] = box.checked;
      buildStatic();
      if (state.selection?.type === 'book') focusBook(state.selection.id);
    });
    return el('label', { class: 'check', for: `group-${index}` }, box,
      el('i', { class: 'swatch', style: `background:${GROUP_COLORS[index]}` }), ring.label);
  });
  const collapse = el('button', { class: 'collapse', 'aria-label': 'Hide or show the controls',
    onClick: () => { const hidden = panel.classList.toggle('collapsed'); collapse.textContent = hidden ? '+' : '−'; } }, '−');
  const reset = el('button', { class: 'chip', onClick: () => clear(true) }, 'Reset view');
  const panel = el('div', { class: 'graph-panel' },
    el('div', { class: 'panel-head' }, el('h2', {}, 'The universe of verses'), collapse),
    el('p', { class: 'muted' }, 'Three orbits: Old Testament, New Testament, Qur’an. Each cluster is one book (one chapter for the Qur’an), each point one verse. The sun is made of every name. Drag to turn, scroll to zoom, click a verse, book or name.'),
    el('div', { class: 'legend' },
      ['ot', 'nt', 'q'].map((world) => el('span', {}, el('i', { style: `background:${WORLD_COLORS[world]}` }), WORLD_NAMES[world]))),
    el('h3', {}, 'Arcs show'),
    el('div', { class: 'toggles' }, toggles),
    el('label', { class: 'row' }, el('span', {}, 'Strongest ', minimumValue, ' arcs between books'), minimum),
    el('label', { class: 'check', for: 'sun-arcs' }, sunBox, 'Light from the sun to each book'),
    el('label', { class: 'check', for: 'pause-orbit' }, pauseBox, 'Pause the orbits'),
    status, stats, el('div', { class: 'panel-actions' }, reset));
  container.append(canvas, labels, tooltip, panel);
  function refreshPanel(text = '') {
    status.textContent = text;
  }
  minimum.addEventListener('input', () => { state.density = Number(minimum.value); minimumValue.textContent = state.density.toLocaleString(); buildStatic(); });
  sunBox.addEventListener('change', () => { state.sun = sunBox.checked; buildStatic(); });
  pauseBox.addEventListener('change', () => { state.paused = pauseBox.checked; });

  // ---------- labels ----------
  const labelled = [...books].sort((a, b) => b.verseCount - a.verseCount).slice(0, 26);
  const labelNodes = labelled.map((book) => ({ book, node: el('span', { class: 'graph-label' }, book.name) }));
  labelNodes.forEach(({ node }) => labels.append(node));
  const dynamic = el('span', { class: 'graph-label main' });
  labels.append(dynamic);

  // ---------- loop ----------
  buildStatic();
  const angles = rings.map(() => 0);
  const clock = new THREE.Clock();
  const scratch = new THREE.Vector3();
  function resize() {
    const { width, height } = container.getBoundingClientRect();
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    pointUniforms.uScale.value = height * 0.38;
  }
  new ResizeObserver(resize).observe(container);
  function projectLabel(node, vector, rect) {
    scratch.copy(vector).project(camera);
    node.style.transform = `translate(${(scratch.x * 0.5 + 0.5) * rect.width + 6}px, ${(-scratch.y * 0.5 + 0.5) * rect.height - 8}px)`;
    node.style.opacity = scratch.z > 1 || Math.abs(scratch.x) > 1.1 ? 0 : 1;
  }
  function frame() {
    requestAnimationFrame(frame);
    if (container.hidden || !container.clientWidth) return;
    const delta = Math.min(clock.getDelta(), 0.1);
    if (!state.paused && !state.selection) {
      rings.forEach((ring, i) => { angles[i] += ring.speed * delta; spins[i].rotation.y = angles[i]; });
      sunSpin.rotation.y += 0.03 * delta;
    }
    scene.updateMatrixWorld(true);
    if (tween) {
      tween.time = Math.min(1, tween.time + delta / 0.9);
      const k = 1 - Math.pow(1 - tween.time, 3);
      controls.target.lerpVectors(tween.fromTarget, tween.toTarget, k);
      camera.position.lerpVectors(tween.fromPosition, tween.toPosition, k);
      if (tween.time >= 1) tween = null;
    }
    controls.update();
    if (pending) {
      const hit = nearest(pending.clientX, pending.clientY);
      const rect = container.getBoundingClientRect();
      hover = hit;
      canvas.style.cursor = hit ? 'pointer' : 'grab';
      tooltip.hidden = !hit;
      if (hit) {
        tooltip.textContent = describe(hit);
        tooltip.style.left = `${Math.min(pending.clientX - rect.left + 14, rect.width - 360)}px`;
        tooltip.style.top = `${pending.clientY - rect.top + 14}px`;
      }
      pending = null;
    }
    renderer.render(scene, camera);
    const rect = canvas.getBoundingClientRect();
    for (const { book, node } of labelNodes) projectLabel(node, worldOfBook(book, scratch.clone()), rect);
    const subject = state.selection?.type === 'book' ? data.bookById.get(state.selection.id) : hover?.kind === 'book' ? data.bookById.get(hover.id) : null;
    dynamic.hidden = !subject;
    if (subject) { dynamic.textContent = subject.name; projectLabel(dynamic, worldOfBook(subject, scratch.clone()), rect); }
  }
  resize();
  frame();
  return { focusVerse, focusBook, focusEntity, focusMatches, clear, resize, nearest };
}
