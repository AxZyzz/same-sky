import * as THREE from 'three';

const center = [0, 0, 0];
const layout = {
  'deuteronomy-15-7-11': [-225, 105, 13],
  'deuteronomy-14-28-29': [-210, -55, 29],
  'matthew-6-1-2': [144, 146, 17],
  'matthew-6-3-4': [228, 55, 40],
  '2-corinthians-9-5-7': [26, 176, 19],
  'quran-2-177': [140, -142, -3],
  'quran-2-264': [37, -156, 30],
  'quran-2-271': [239, -66, 11],
  'quran-9-60': [-90, -162, 17],
  'giving-to-those-in-need': [-102, 59, -12],
  'giving-for-show': [19, 73, -25],
  'public-and-private-giving': [109, 6, 7],
  'recipients-of-prescribed-giving': [-114, -52, 2],
  'willingness-and-obligation': [-3, -77, 10]
};
const regions = {
  'old-testament': { label: [-220, 155, -12], core: [-202, 42, -33], angle: -.7 },
  'new-testament': { label: [152, 193, -4], core: [150, 121, -30], angle: -.28 },
  quran: { label: [115, -179, 16], core: [134, -122, -13], angle: .46 }
};
const topicNames = {
  'giving-to-those-in-need': 'Giving to those in need',
  'giving-for-show': 'Giving for show',
  'public-and-private-giving': 'Giving in private',
  'recipients-of-prescribed-giving': 'Recipients',
  'willingness-and-obligation': 'Willingness and obligation'
};
const colorForKind = kind => kind === 'difference' ? '#e8b882' : '#64d7bb';
const vector = coordinates => new THREE.Vector3(...coordinates);

function fallbackPosition(index, radius, total) {
  const angle = index / Math.max(total, 1) * Math.PI * 2;
  return [Math.cos(angle) * radius, Math.sin(angle) * radius * .74, 18 * Math.cos(angle * 2)];
}

function model(graph) {
  const nodes = [{ id: graph.theme.slug, kind: 'theme', text: graph.theme.name, position: vector(center), color: '#d6ceff', size: 8 }];
  const edges = [];
  graph.comparisons.forEach((topic, index) => {
    const color = colorForKind(topic.comparisonKind);
    nodes.push({ id: topic.slug, kind: 'topic', text: topicNames[topic.slug] ?? topic.name, color,
      position: vector(layout[topic.slug] ?? fallbackPosition(index, 112, graph.comparisons.length)), size: 4.3 });
    edges.push({ from: graph.theme.slug, to: topic.slug, topic: topic.slug, trunk: true, color, kind: topic.comparisonKind });
    topic.sides.forEach(side => edges.push({ from: topic.slug, to: side.passage.slug, topic: topic.slug,
      color: side.passage.corpus.color, kind: topic.comparisonKind }));
  });
  graph.passages.forEach((passage, index) => nodes.push({
    id: passage.slug, kind: 'passage', text: passage.name, color: passage.corpus.color,
    position: vector(layout[passage.slug] ?? fallbackPosition(index, 210, graph.passages.length)), size: 3.25
  }));
  const byId = new Map(nodes.map(node => [node.id, node]));
  for (const edge of edges) {
    const start = byId.get(edge.from).position;
    const end = byId.get(edge.to).position;
    const middle = start.clone().lerp(end, .5);
    middle.z += 20;
    middle.y += edge.trunk ? 5 : 13;
    edge.curve = new THREE.QuadraticBezierCurve3(start, middle, end);
    edge.points = edge.curve.getPoints(18);
  }
  return { nodes, edges, byId, regions: graph.corpora.map(corpus => ({ ...regions[corpus.slug],
    id: corpus.slug, color: corpus.color, text: corpus.name })) };
}

function randomSequence(seed) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function field(regions) {
  const random = randomSequence(82539);
  const background = Array.from({ length: 530 }, (_, index) => ({
    position: vector([(random() - .5) * 1480, (random() - .5) * 930, -140 - random() * 410]),
    color: ['#879bdb', '#d3dcfa', '#6c79b3'][index % 3], size: .55 + random() * .8
  }));
  const clusters = regions.map(region => {
    const stars = Array.from({ length: 142 }, (_, index) => {
      const radius = Math.pow(random(), .76) * 102;
      const angle = radius * .047 + (index % 3) * 2.09 + (random() - .5) * .77;
      const x = Math.cos(angle) * radius;
      const y = Math.sin(angle) * radius * .42;
      return {
        position: vector([region.core[0] + x * Math.cos(region.angle) - y * Math.sin(region.angle),
          region.core[1] + x * Math.sin(region.angle) + y * Math.cos(region.angle),
          region.core[2] + (random() - .5) * 40]),
        color: region.color,
        size: .6 + random() * 1.22
      };
    });
    return { ...region, stars, position: vector(region.core) };
  });
  return { background, clusters };
}

function glowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const context = canvas.getContext('2d');
  const gradient = context.createRadialGradient(32, 32, 1, 32, 32, 32);
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(.22, 'rgba(255,255,255,.47)');
  gradient.addColorStop(.6, 'rgba(255,255,255,.09)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

function makeWebGL(canvas, camera, data, sky) {
  const context = canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'low-power' });
  if (!context) return null;
  const renderer = new THREE.WebGLRenderer({ canvas, context, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.setClearColor('#090e1b', 0);
  const scene = new THREE.Scene();
  const texture = glowTexture();

  const points = (stars, size, opacity) => {
    const geometry = new THREE.BufferGeometry().setFromPoints(stars.map(star => star.position));
    const colors = stars.flatMap(star => new THREE.Color(star.color).toArray());
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    return new THREE.Points(geometry, new THREE.PointsMaterial({ size, map: texture, opacity,
      vertexColors: true, depthWrite: false, transparent: true, blending: THREE.AdditiveBlending }));
  };
  const glow = (color, opacity, width, height) => {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ color, map: texture, opacity,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    sprite.scale.set(width, height, 1);
    return sprite;
  };
  scene.add(points(sky.background, 3.9, .72));
  for (const cluster of sky.clusters) {
    const nebula = glow(cluster.color, .31, 235, 97);
    nebula.material.rotation = cluster.angle;
    nebula.position.copy(cluster.position);
    const stars = points(cluster.stars, 4.2, .9);
    const group = new THREE.Group();
    group.add(nebula, stars);
    scene.add(group);
    cluster.group = group;
  }
  const sphere = new THREE.SphereGeometry(1, 18, 12);
  const ringPoints = new THREE.EllipseCurve(0, 0, 18, 7, 0, Math.PI * 2).getPoints(60);
  for (const node of data.nodes) {
    const group = new THREE.Group();
    const star = new THREE.Mesh(sphere, new THREE.MeshBasicMaterial({ color: node.color }));
    star.scale.setScalar(node.size);
    group.add(star, glow(node.color, node.kind === 'theme' ? .9 : .68, node.size * 8, node.size * 8));
    if (node.kind === 'theme') {
      const ring = new THREE.Line(new THREE.BufferGeometry().setFromPoints(ringPoints),
        new THREE.LineBasicMaterial({ color: node.color, transparent: true, opacity: .58 }));
      ring.rotation.set(.3, -.35, .36);
      group.add(ring);
    }
    group.position.copy(node.position);
    scene.add(group);
    node.group = group;
  }
  for (const edge of data.edges) {
    const settings = { transparent: true, opacity: .25, color: edge.color, depthWrite: false };
    const material = edge.kind === 'difference'
      ? new THREE.LineDashedMaterial({ ...settings, dashSize: 3.8, gapSize: 3.4 })
      : new THREE.LineBasicMaterial(settings);
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(edge.points), material);
    line.computeLineDistances();
    scene.add(line);
    edge.line = line;
  }

  return {
    resize: (width, height) => renderer.setSize(width, height, false),
    paint(visible) {
      for (const cluster of sky.clusters) cluster.group.visible = visible.regionIds.has(cluster.id);
      for (const node of data.nodes) {
        node.group.visible = visible.ids.has(node.id);
        node.group.scale.setScalar(visible.activeIds.has(node.id) ? 1.3 : 1);
      }
      for (const edge of data.edges) {
        edge.line.visible = visible.ids.has(edge.from) && visible.ids.has(edge.to);
        edge.line.material.opacity = visible.activeTopics.has(edge.topic) ? .82 : .24;
      }
      renderer.render(scene, camera);
    }
  };
}

function makeCanvas(canvas, data, sky, project) {
  const context = canvas.getContext('2d');
  let width, height;
  return {
    resize(w, h) {
      width = w;
      height = h;
      const ratio = Math.min(window.devicePixelRatio || 1, 1.7);
      canvas.width = w * ratio;
      canvas.height = h * ratio;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
    },
    paint(visible) {
      context.clearRect(0, 0, width, height);
      function star(item, opacity) {
        const point = project(item.position);
        if (!point.visible) return;
        context.globalAlpha = opacity;
        context.fillStyle = item.color;
        context.beginPath();
        context.arc(point.x, point.y, item.size * point.scale, 0, Math.PI * 2);
        context.fill();
      }
      sky.background.forEach(item => star(item, .66));
      for (const cluster of sky.clusters.filter(item => visible.regionIds.has(item.id))) {
        const point = project(cluster.position);
        if (!point.visible) continue;
        const radius = 112 * point.scale;
        const gradient = context.createRadialGradient(point.x, point.y, 0, point.x, point.y, radius);
        gradient.addColorStop(0, `${cluster.color}39`);
        gradient.addColorStop(.45, `${cluster.color}15`);
        gradient.addColorStop(1, `${cluster.color}00`);
        context.globalAlpha = 1;
        context.fillStyle = gradient;
        context.fillRect(point.x - radius, point.y - radius, radius * 2, radius * 2);
        cluster.stars.forEach(item => star(item, .52));
      }
      for (const edge of data.edges) {
        if (!visible.ids.has(edge.from) || !visible.ids.has(edge.to)) continue;
        const active = visible.activeTopics.has(edge.topic);
        context.globalAlpha = active ? .92 : .34;
        context.strokeStyle = edge.color;
        context.lineWidth = active ? 1.65 : .9;
        context.setLineDash(edge.kind === 'difference' ? [3.5, 3.5] : []);
        context.beginPath();
        edge.points.forEach((point, index) => {
          const pos = project(point);
          if (index) context.lineTo(pos.x, pos.y);
          else context.moveTo(pos.x, pos.y);
        });
        context.stroke();
      }
      for (const item of data.nodes) {
        if (!visible.ids.has(item.id)) continue;
        const point = project(item.position);
        const size = item.size * (visible.activeIds.has(item.id) ? 1.25 : 1) * point.scale;
        context.shadowColor = item.color;
        context.shadowBlur = size * 2.8;
        star({ ...item, size: size / point.scale }, 1);
        context.shadowBlur = 0;
        if (item.kind === 'theme') {
          context.globalAlpha = .63;
          context.strokeStyle = item.color;
          context.lineWidth = 1;
          context.setLineDash([]);
          context.beginPath();
          context.ellipse(point.x, point.y, size * 2.2, size, -.3, 0, Math.PI * 2);
          context.stroke();
        }
      }
      context.globalAlpha = 1;
    }
  };
}

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function createScene(container, graph, onSelect) {
  const data = model(graph);
  const sky = field(data.regions);
  const camera = new THREE.PerspectiveCamera(44, 1, 3, 3100);
  const projected = new THREE.Vector3();
  const cameraSpace = new THREE.Vector3();
  let width = 1;
  let height = 1;
  let scaleDistance = 575;
  let canvas = document.createElement('canvas');
  let surface;
  let frame = null;
  let visible = { ids: new Set(), activeIds: new Set(), activeTopics: new Set(), regionIds: new Set() };
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const current = { yaw: -.065, pitch: .045, zoom: 1, x: 0, y: -28 };
  const target = { ...current };

  function project(position) {
    projected.copy(position).project(camera);
    cameraSpace.copy(position).applyMatrix4(camera.matrixWorldInverse);
    return { x: (projected.x + 1) * width / 2, y: (1 - projected.y) * height / 2,
      scale: Math.max(.2, height / Math.max(10, -.81 * cameraSpace.z)),
      visible: projected.z > -1 && projected.z < 1 };
  }

  try {
    surface = makeWebGL(canvas, camera, data, sky);
  } catch {
    surface = null;
  }
  if (!surface) {
    canvas = document.createElement('canvas');
    surface = makeCanvas(canvas, data, sky, project);
  }
  canvas.setAttribute('aria-hidden', 'true');
  container.append(canvas);

  const labels = document.createElement('div');
  labels.className = 'scene-labels';
  container.append(labels);
  for (const node of data.nodes) {
    const anchor = document.createElement('div');
    anchor.className = 'scene-anchor';
    const button = document.createElement('button');
    button.className = `scene-node ${node.kind}`;
    button.type = 'button';
    button.textContent = node.text;
    button.style.setProperty('--node-color', node.color);
    button.setAttribute('aria-label', node.text);
    button.title = node.text;
    button.addEventListener('click', () => onSelect(node.kind, node.id));
    anchor.append(button);
    labels.append(anchor);
    node.anchor = anchor;
    node.button = button;
  }
  for (const cluster of data.regions) {
    const label = document.createElement('div');
    label.className = 'scene-region';
    label.textContent = cluster.text;
    label.style.setProperty('--node-color', cluster.color);
    label.setAttribute('aria-hidden', 'true');
    labels.append(label);
    cluster.labelElement = label;
    cluster.labelPosition = vector(cluster.label);
  }

  function draw() {
    frame = null;
    let settling = false;
    for (const name of Object.keys(current)) {
      const delta = target[name] - current[name];
      if (Math.abs(delta) < .007 || reducedMotion) current[name] = target[name];
      else {
        current[name] += delta * .19;
        settling = true;
      }
    }
    const distance = scaleDistance / current.zoom;
    const pitchCos = Math.cos(current.pitch);
    camera.position.set(current.x + Math.sin(current.yaw) * pitchCos * distance,
      current.y + Math.sin(current.pitch) * distance, Math.cos(current.yaw) * pitchCos * distance);
    camera.lookAt(current.x, current.y, 0);
    camera.updateMatrixWorld();
    surface.paint(visible);
    for (const node of data.nodes) {
      const pos = project(node.position);
      node.anchor.hidden = !visible.ids.has(node.id) || !pos.visible || pos.x < 6 || pos.x > width - 6 || pos.y < 2 || pos.y > height - 20;
      node.anchor.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
      node.button.classList.toggle('compact', width < 560 && node.kind === 'topic');
      node.button.setAttribute('aria-pressed', String(visible.activeIds.has(node.id)));
    }
    for (const cluster of data.regions) {
      const pos = project(cluster.labelPosition);
      cluster.labelElement.hidden = !visible.regionIds.has(cluster.id) || !pos.visible;
      cluster.labelElement.style.left = `${pos.x}px`;
      cluster.labelElement.style.top = `${pos.y}px`;
    }
    if (settling) schedule();
  }

  function schedule() {
    if (frame === null) frame = requestAnimationFrame(draw);
  }

  new ResizeObserver(() => {
    if (!container.clientWidth || !container.clientHeight) return;
    width = container.clientWidth;
    height = container.clientHeight;
    camera.aspect = width / height;
    scaleDistance = Math.max(640, (width < 650 ? 805 : 735) / camera.aspect);
    camera.updateProjectionMatrix();
    surface.resize(width, height);
    schedule();
  }).observe(container);

  const controls = {
    zoom(factor) { target.zoom = clamp(target.zoom * factor, .57, 2.12); schedule(); },
    rotate() { target.yaw += .42; schedule(); },
    reset() { Object.assign(target, { yaw: -.065, pitch: .045, zoom: 1, x: 0, y: -28 }); schedule(); },
    render({ comparisonIds, passageIds, activeTopics, activeIds, regionIds }, focus) {
      visible = { ids: new Set([graph.theme.slug, ...comparisonIds, ...passageIds]), activeTopics, activeIds, regionIds };
      if (focus && activeIds.size && width >= 620) {
        const points = [...activeIds].map(id => data.byId.get(id)?.position).filter(Boolean);
        if (points.length) {
          const centroid = points.reduce((sum, point) => sum.add(point), new THREE.Vector3()).divideScalar(points.length);
          target.x = centroid.x * .23;
          target.y = -28 + centroid.y * .24;
          target.zoom = 1.05;
        }
      }
      schedule();
    }
  };

  const pointers = new Map();
  let wasDrag = false;
  const gap = ([first, second]) => Math.hypot(first.x - second.x, first.y - second.y);
  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    if (!pointers.size) wasDrag = false;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', event => {
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    const before = [...pointers.values()];
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (before.length === 2) {
      wasDrag = true;
      controls.zoom(gap([...pointers.values()]) / Math.max(1, gap(before)));
      return;
    }
    const x = event.clientX - previous.x;
    const y = event.clientY - previous.y;
    if (Math.abs(x) + Math.abs(y) > 1) wasDrag = true;
    target.yaw -= x * .009;
    target.pitch = clamp(target.pitch + y * .008, -1.08, 1.08);
    schedule();
  });
  canvas.addEventListener('pointercancel', event => pointers.delete(event.pointerId));
  canvas.addEventListener('pointerup', event => {
    if (!pointers.delete(event.pointerId) || wasDrag) return;
    const bounds = canvas.getBoundingClientRect();
    let match;
    let nearest = 13;
    for (const node of data.nodes.filter(item => visible.ids.has(item.id))) {
      const point = project(node.position);
      const distance = Math.hypot(point.x - (event.clientX - bounds.left), point.y - (event.clientY - bounds.top));
      if (point.visible && distance < nearest) {
        match = node;
        nearest = distance;
      }
    }
    if (match) onSelect(match.kind, match.id);
  });
  canvas.addEventListener('wheel', event => {
    if (window.matchMedia('(max-width: 1000px)').matches && !event.ctrlKey) return;
    event.preventDefault();
    controls.zoom(Math.exp(-clamp(event.deltaY, -120, 120) * .003));
  }, { passive: false });
  return controls;
}
