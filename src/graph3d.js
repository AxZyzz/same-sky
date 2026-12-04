import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { WORLD_COLORS, loadGraph } from './data.js';
import { el } from './util.js';

const COLORS = ['ot', 'nt', 'q'].map((id) => new THREE.Color(WORLD_COLORS[id]));

function mixColor(counts) {
  const parts = [counts.ot, counts.nt, counts.q].map((value) => Math.sqrt(value));
  const total = parts.reduce((sum, value) => sum + value, 0) || 1;
  const color = new THREE.Color(0, 0, 0);
  parts.forEach((value, index) => color.add(COLORS[index].clone().multiplyScalar(value / total)));
  return color;
}

// Fruchterman–Reingold in three dimensions. The layout is computed once for every name that has a link.
function layout(nodes, links) {
  const count = nodes.length;
  const position = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    const radius = 90 * Math.cbrt(Math.random());
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);
    position.set([radius * Math.sin(phi) * Math.cos(theta), radius * Math.sin(phi) * Math.sin(theta), radius * Math.cos(phi)], i * 3);
  }
  const spring = 30;
  const displacement = new Float32Array(count * 3);
  const rounds = 260;
  for (let round = 0; round < rounds; round += 1) {
    const heat = 7 * (1 - round / rounds) + 0.25;
    displacement.fill(0);
    for (let i = 0; i < count; i += 1) {
      for (let j = i + 1; j < count; j += 1) {
        const dx = position[i * 3] - position[j * 3];
        const dy = position[i * 3 + 1] - position[j * 3 + 1];
        const dz = position[i * 3 + 2] - position[j * 3 + 2];
        const distance2 = dx * dx + dy * dy + dz * dz + 0.01;
        const force = (spring * spring) / distance2; // repulsion, already divided by distance once
        displacement[i * 3] += dx * force;
        displacement[i * 3 + 1] += dy * force;
        displacement[i * 3 + 2] += dz * force;
        displacement[j * 3] -= dx * force;
        displacement[j * 3 + 1] -= dy * force;
        displacement[j * 3 + 2] -= dz * force;
      }
    }
    for (const link of links) {
      const a = link.a * 3;
      const b = link.b * 3;
      const dx = position[a] - position[b];
      const dy = position[a + 1] - position[b + 1];
      const dz = position[a + 2] - position[b + 2];
      const distance = Math.sqrt(dx * dx + dy * dy + dz * dz) + 0.01;
      const force = (distance / spring) * Math.min(1, Math.log(1 + link.weight) / 3);
      displacement[a] -= dx * force;
      displacement[a + 1] -= dy * force;
      displacement[a + 2] -= dz * force;
      displacement[b] += dx * force;
      displacement[b + 1] += dy * force;
      displacement[b + 2] += dz * force;
    }
    for (let i = 0; i < count; i += 1) {
      const x = displacement[i * 3] - position[i * 3] * 0.05;
      const y = displacement[i * 3 + 1] - position[i * 3 + 1] * 0.05;
      const z = displacement[i * 3 + 2] - position[i * 3 + 2] * 0.05;
      const length = Math.sqrt(x * x + y * y + z * z) || 1;
      const step = Math.min(length, heat) / length;
      position[i * 3] += x * step;
      position[i * 3 + 1] += y * step;
      position[i * 3 + 2] += z * step;
    }
  }
  return position;
}

const VERTEX = `
  uniform float uScale;
  attribute float size;
  attribute float alpha;
  attribute vec3 tint;
  varying vec3 vTint;
  varying float vAlpha;
  void main() {
    vTint = tint;
    vAlpha = alpha;
    vec4 view = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = size * (uScale / -view.z);
    gl_Position = projectionMatrix * view;
  }`;
const FRAGMENT = `
  varying vec3 vTint;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - vec2(0.5));
    if (d > 0.5) discard;
    float edge = smoothstep(0.5, 0.38, d);
    gl_FragColor = vec4(vTint, vAlpha * edge);
  }`;

export async function createGraph(container, { onSelect }) {
  const graph = await loadGraph();
  const linked = new Set();
  graph.links.forEach((link) => { linked.add(link.source); linked.add(link.target); });
  const nodes = graph.nodes.filter((node) => linked.has(node.id));
  const index = new Map(nodes.map((node, position) => [node.id, position]));
  const links = graph.links.map((link) => ({ ...link, a: index.get(link.source), b: index.get(link.target) }));
  const coordinates = layout(nodes, links);
  // Spread the dense core: radial distances are compressed so hubs do not sit on top of each other.
  const radii = Array.from({ length: nodes.length }, (_, i) => Math.hypot(coordinates[i * 3], coordinates[i * 3 + 1], coordinates[i * 3 + 2]));
  const sorted = [...radii].sort((a, b) => a - b);
  const edge = sorted[Math.floor(sorted.length * 0.93)] || 1;
  for (let i = 0; i < nodes.length; i += 1) {
    const stretched = edge * Math.pow(Math.min(radii[i], edge * 2.5) / edge, 0.55);
    const factor = radii[i] ? stretched / radii[i] : 1;
    coordinates[i * 3] *= factor;
    coordinates[i * 3 + 1] *= factor;
    coordinates[i * 3 + 2] *= factor;
  }
  const distance = edge * 2.3;

  const state = { minimum: 3, shared: false, selected: -1, hovered: -1, neighbours: new Set(), cross: false };
  const total = (node) => node.counts.ot + node.counts.nt + node.counts.q;
  const spread = (node) => ['ot', 'nt', 'q'].filter((id) => node.counts[id] > 0).length;
  const base = nodes.map((node) => mixColor(node.counts));

  const canvas = el('canvas', { class: 'graph-canvas' });
  const tooltip = el('div', { class: 'graph-tip', hidden: true });
  const labels = el('div', { class: 'graph-labels' });
  const stats = el('span', { class: 'graph-stats' });
  const minimum = el('input', { type: 'range', min: 3, max: 30, value: 3, 'aria-label': 'Minimum shared verses' });
  const minimumValue = el('output', { class: 'inline' }, '3');
  const shared = el('input', { type: 'checkbox', id: 'shared-only' });
  const cross = el('input', { type: 'checkbox', id: 'cross-only' });
  const panel = el('div', { class: 'graph-panel' },
    el('h2', {}, 'Names across the texts'),
    el('p', { class: 'muted' }, 'Each point is a person, place or group. Names that appear in the same verse are joined. Drag to turn, scroll to zoom, click a name to read its verses.'),
    el('div', { class: 'legend' },
      el('span', {}, el('i', { style: `background:${WORLD_COLORS.ot}` }), 'Old Testament'),
      el('span', {}, el('i', { style: `background:${WORLD_COLORS.nt}` }), 'New Testament'),
      el('span', {}, el('i', { style: `background:${WORLD_COLORS.q}` }), 'Qur’an')),
    el('label', { class: 'row' }, el('span', {}, 'Joined in at least ', minimumValue, ' verses'), minimum),
    el('label', { class: 'check', for: 'shared-only' }, shared, 'Only names that appear in more than one text'),
    el('label', { class: 'check', for: 'cross-only' }, cross, 'Only joins that appear in more than one text'),
    stats);
  container.append(canvas, labels, tooltip, panel);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(55, 1, 1, distance * 8);
  camera.position.set(0, 0, distance);
  const controls = new OrbitControls(camera, canvas);
  controls.maxDistance = distance * 3;
  controls.enableDamping = true;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 0.35;
  controls.addEventListener('start', () => { controls.autoRotate = false; });

  const size = new Float32Array(nodes.length);
  const alpha = new Float32Array(nodes.length);
  const tint = new Float32Array(nodes.length * 3);
  nodes.forEach((node, i) => { size[i] = 2.2 + Math.min(6.5, Math.sqrt(total(node)) * 0.32); });
  const pointGeometry = new THREE.BufferGeometry();
  pointGeometry.setAttribute('position', new THREE.BufferAttribute(coordinates, 3));
  pointGeometry.setAttribute('size', new THREE.BufferAttribute(size, 1));
  pointGeometry.setAttribute('alpha', new THREE.BufferAttribute(alpha, 1));
  pointGeometry.setAttribute('tint', new THREE.BufferAttribute(tint, 3));
  const points = new THREE.Points(pointGeometry, new THREE.ShaderMaterial({
    vertexShader: VERTEX, fragmentShader: FRAGMENT, transparent: true, depthWrite: false,
    uniforms: { uScale: { value: distance * 1.5 } } }));
  scene.add(points);

  const lineMaterial = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false });
  let lines = null;

  const visible = (i) => (!state.shared || spread(nodes[i]) > 1);
  const linkVisible = (link) => link.weight >= state.minimum && visible(link.a) && visible(link.b) && (!state.cross || link.worlds.length > 1);

  function refresh() {
    const focus = state.selected;
    const visibleLinks = links.filter(linkVisible);
    const connected = new Set();
    visibleLinks.forEach((link) => { connected.add(link.a); connected.add(link.b); });
    state.neighbours = new Set();
    if (focus >= 0) visibleLinks.forEach((link) => {
      if (link.a === focus) state.neighbours.add(link.b);
      if (link.b === focus) state.neighbours.add(link.a);
    });
    nodes.forEach((node, i) => {
      const shown = visible(i) && connected.has(i);
      const bright = focus < 0 || i === focus || state.neighbours.has(i);
      alpha[i] = !shown ? 0 : bright ? 1 : 0.12;
      const color = i === focus ? new THREE.Color('#ffffff') : base[i];
      tint.set([color.r, color.g, color.b], i * 3);
    });
    pointGeometry.attributes.alpha.needsUpdate = true;
    pointGeometry.attributes.tint.needsUpdate = true;

    const positions = new Float32Array(visibleLinks.length * 6);
    const colors = new Float32Array(visibleLinks.length * 6);
    visibleLinks.forEach((link, k) => {
      const touches = focus >= 0 && (link.a === focus || link.b === focus);
      const strength = focus < 0 ? 0.16 : touches ? 1 : 0.03;
      const colorA = base[link.a].clone().multiplyScalar(strength);
      const colorB = base[link.b].clone().multiplyScalar(strength);
      positions.set(coordinates.subarray(link.a * 3, link.a * 3 + 3), k * 6);
      positions.set(coordinates.subarray(link.b * 3, link.b * 3 + 3), k * 6 + 3);
      colors.set([colorA.r, colorA.g, colorA.b, colorB.r, colorB.g, colorB.b], k * 6);
    });
    if (lines) { scene.remove(lines); lines.geometry.dispose(); }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    lines = new THREE.LineSegments(geometry, lineMaterial);
    scene.add(lines);
    stats.textContent = `${connected.size.toLocaleString()} names · ${visibleLinks.length.toLocaleString()} joins`;
    labelPool(focus);
  }

  const labelNodes = [];
  function labelPool(focus) {
    labels.replaceChildren();
    labelNodes.length = 0;
    if (focus < 0) return;
    const ids = [focus, ...[...state.neighbours].sort((a, b) => total(nodes[b]) - total(nodes[a])).slice(0, 16)];
    ids.forEach((i) => {
      const node = el('span', { class: i === focus ? 'graph-label main' : 'graph-label' }, nodes[i].name);
      labels.append(node);
      labelNodes.push({ i, node });
    });
  }

  minimum.addEventListener('input', () => { state.minimum = Number(minimum.value); minimumValue.textContent = minimum.value; refresh(); });
  shared.addEventListener('change', () => { state.shared = shared.checked; refresh(); });
  cross.addEventListener('change', () => { state.cross = cross.checked; refresh(); });

  const vector = new THREE.Vector3();
  function project(i, rect) {
    vector.set(coordinates[i * 3], coordinates[i * 3 + 1], coordinates[i * 3 + 2]).project(camera);
    return { x: (vector.x * 0.5 + 0.5) * rect.width, y: (-vector.y * 0.5 + 0.5) * rect.height, z: vector.z };
  }

  function pick(event) {
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    let best = -1;
    let distance = 14;
    for (let i = 0; i < nodes.length; i += 1) {
      if (alpha[i] < 0.5) continue;
      const screen = project(i, rect);
      if (screen.z > 1) continue;
      const gap = Math.hypot(screen.x - x, screen.y - y) - size[i] * 0.4;
      if (gap < distance) { distance = gap; best = i; }
    }
    return best;
  }

  canvas.addEventListener('pointermove', (event) => {
    const hit = pick(event);
    state.hovered = hit;
    canvas.style.cursor = hit >= 0 ? 'pointer' : 'grab';
    tooltip.hidden = hit < 0;
    if (hit >= 0) {
      const node = nodes[hit];
      const rect = container.getBoundingClientRect();
      tooltip.textContent = `${node.name} · ${node.type} · OT ${node.counts.ot} · NT ${node.counts.nt} · Qur’an ${node.counts.q}`;
      tooltip.style.left = `${event.clientX - rect.left + 14}px`;
      tooltip.style.top = `${event.clientY - rect.top + 14}px`;
    }
  });
  let downAt = null;
  canvas.addEventListener('pointerdown', (event) => { downAt = [event.clientX, event.clientY]; });
  canvas.addEventListener('pointerup', (event) => {
    if (!downAt || Math.hypot(event.clientX - downAt[0], event.clientY - downAt[1]) > 4) return;
    const hit = pick(event);
    if (hit >= 0) onSelect(nodes[hit].id);
    else focus(null);
  });

  const target = new THREE.Vector3();
  let travelling = false;
  function focus(entityId, { fly = false } = {}) {
    state.selected = entityId ? (index.get(entityId) ?? -1) : -1;
    refresh();
    if (state.selected >= 0 && fly) {
      target.set(coordinates[state.selected * 3], coordinates[state.selected * 3 + 1], coordinates[state.selected * 3 + 2]);
      controls.autoRotate = false;
      travelling = true;
    }
  }

  function resize() {
    const { width, height } = container.getBoundingClientRect();
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(container);

  function frame() {
    requestAnimationFrame(frame);
    if (container.hidden || !container.clientWidth) return;
    if (travelling) {
      controls.target.lerp(target, 0.12);
      if (controls.target.distanceTo(target) < 0.5) travelling = false;
    }
    controls.update();
    renderer.render(scene, camera);
    const rect = canvas.getBoundingClientRect();
    for (const { i, node } of labelNodes) {
      const screen = project(i, rect);
      node.style.transform = `translate(${screen.x + 8}px, ${screen.y - 8}px)`;
      node.style.opacity = screen.z > 1 ? 0 : 1;
    }
  }
  resize();
  refresh();
  frame();
  return { focus, resize, hasNode: (id) => index.has(id) };
}
