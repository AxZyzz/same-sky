import { WORLD_COLORS, WORLD_NAMES, WORLD_SHORT, verseRef } from './data.js';
import { el } from './util.js';

// Rings, from the strongest evidence (centre) to the weakest (rim).
export const RINGS = [
  { id: 'curated', label: 'Curated parallels', radius: 48,
    kinds: ['quotation', 'explicit_reference', 'shared_event', 'shared_teaching', 'contrast', 'related_passage'] },
  { id: 'reference', label: 'Cross-references', radius: 78, kinds: ['cross_reference'] },
  { id: 'name', label: 'Shared names', radius: 104, kinds: ['shared_entity'] },
  { id: 'meaning', label: 'Similar meaning', radius: 128, kinds: ['similar_meaning'] },
  { id: 'words', label: 'Shared words', radius: 150, kinds: ['shared_wording', 'shared_vocabulary'] },
];
const RING_OF = new Map(RINGS.flatMap((ring) => ring.kinds.map((kind) => [kind, ring])));
// Each text owns one third of the circle (angles in degrees, 0 = right, clockwise).
const SECTOR = { q: [-150, -30], nt: [-30, 90], ot: [90, 210] };
const SVG = 'http://www.w3.org/2000/svg';

function svg(tag, attributes = {}, ...children) {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  children.forEach((child) => node.append(child));
  return node;
}

export function ringOf(kind) {
  return RING_OF.get(kind);
}

// A table of how many connections the verse has, by ring and by text.
export function countMatrix(links) {
  const counts = new Map();
  for (const link of links) {
    const key = `${ringOf(link.kind).id}:${link.world}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const table = el('table', { class: 'matrix' },
    el('thead', {}, el('tr', {}, el('th', {}, 'Connection'),
      ['ot', 'nt', 'q'].map((world) => el('th', { style: `color:${WORLD_COLORS[world]}` }, WORLD_SHORT[world])))),
    el('tbody', {}, RINGS.map((ring) => {
      const row = ['ot', 'nt', 'q'].map((world) => counts.get(`${ring.id}:${world}`) || 0);
      if (!row.some(Boolean)) return null;
      return el('tr', {}, el('td', {}, ring.label), row.map((count) => el('td', { class: count ? '' : 'zero' }, count || '·')));
    })));
  return table;
}

export function connectionMap(row, links, onOpen) {
  const size = 340;
  const middle = size / 2;
  const root = svg('svg', { viewBox: `0 0 ${size} ${size}`, class: 'map', role: 'img',
    'aria-label': `Map of ${links.length} connections of ${row.ref}` });
  for (const ring of RINGS) root.append(svg('circle', { cx: middle, cy: middle, r: ring.radius, class: 'map-ring' }));
  for (const [world, [from, to]] of Object.entries(SECTOR)) {
    const angle = ((from + to) / 2) * (Math.PI / 180);
    const labelRadius = 163;
    const label = svg('text', { x: middle + Math.cos(angle) * labelRadius, y: middle + Math.sin(angle) * labelRadius + 3,
      class: 'map-label', 'text-anchor': 'middle', fill: WORLD_COLORS[world] });
    label.textContent = WORLD_SHORT[world];
    root.append(svg('line', { x1: middle, y1: middle, x2: middle + Math.cos(from * Math.PI / 180) * 156,
      y2: middle + Math.sin(from * Math.PI / 180) * 156, class: 'map-spoke' }), label);
  }
  const groups = new Map();
  for (const link of links) {
    const key = `${ringOf(link.kind).id}:${link.world}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(link);
  }
  for (const [key, group] of groups) {
    const [ringId, world] = key.split(':');
    const ring = RINGS.find((item) => item.id === ringId);
    const [from, to] = SECTOR[world];
    group.sort((a, b) => a.id - b.id);
    const bands = Math.max(1, Math.ceil(group.length / 38)); // Dense rings widen into several thin bands.
    group.forEach((link, index) => {
      const fraction = (index + 0.5) / group.length;
      const angle = (from + 6 + fraction * (to - from - 12)) * (Math.PI / 180);
      const radius = ring.radius - 5 + (index % bands) * (10 / bands);
      const strong = ring.id === 'curated';
      const dot = svg('circle', {
        cx: middle + Math.cos(angle) * radius, cy: middle + Math.sin(angle) * radius, r: strong ? 4.2 : 2.3,
        fill: WORLD_COLORS[world], class: 'map-dot', tabindex: 0, role: 'link', 'aria-label': `${verseRef(link.id)}, ${ring.label}`,
      }, svg('title', {}, `${verseRef(link.id)} · ${ring.label}`));
      dot.addEventListener('click', () => onOpen(link.id));
      dot.addEventListener('keydown', (event) => { if (event.key === 'Enter') onOpen(link.id); });
      root.append(dot);
    });
  }
  root.append(svg('circle', { cx: middle, cy: middle, r: 9, fill: WORLD_COLORS[row.world], class: 'map-centre' }));
  const legend = el('ul', { class: 'map-legend' }, RINGS.filter((ring) => links.some((link) => ringOf(link.kind) === ring))
    .map((ring) => el('li', {}, ring.label)));
  return el('figure', { class: 'map-figure' }, root, el('figcaption', {}, 'Rings run from curated parallels (inner) to shared words (outer). Each dot is a verse; click one to open it. Sectors: ',
    ['ot', 'nt', 'q'].map((world) => el('span', { style: `color:${WORLD_COLORS[world]}` }, `${WORLD_NAMES[world]} `))), legend);
}
