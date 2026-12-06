// Loads the generated pack in public/data/worlds and answers lookups about verses, chapters and names.

const BASE = `${import.meta.env.BASE_URL}data/worlds/`;
const chapterCache = new Map();

export const WORLD_COLORS = { ot: '#ffba6b', nt: '#a2adff', q: '#63e6c9' };
export const WORLD_NAMES = { ot: 'Old Testament', nt: 'New Testament', q: 'Qur’an' };
export const WORLD_SHORT = { ot: 'OT', nt: 'NT', q: 'Qur’an' };

// Strongest evidence first.
export const KIND_ORDER = ['quotation', 'explicit_reference', 'shared_event', 'shared_teaching', 'contrast', 'related_passage',
  'cross_reference', 'shared_entity', 'similar_meaning', 'shared_wording', 'shared_vocabulary'];

export const data = {
  manifest: null,
  verses: [], // [ref, world, book, text] indexed by verse id
  chapters: [], // flat, sorted by first verse id
  books: [], // flat, sorted by first verse id
  bookById: new Map(),
  atlas: null,
  entities: [],
  entityById: new Map(),
  graph: null,
};

async function getJson(name) {
  const response = await fetch(BASE + name);
  if (!response.ok) throw new Error(`Could not load ${name} (${response.status})`);
  return response.json();
}

export async function loadCore() {
  const [manifest, verses, entities] = await Promise.all([getJson('index.json'), getJson('search.json'), getJson('entities.json')]);
  data.manifest = manifest;
  data.verses = verses;
  data.entities = entities;
  for (const entity of entities) data.entityById.set(entity.id, entity);
  for (const world of manifest.worlds) {
    for (const book of world.books) {
      for (const chapter of book.chapters) {
        data.chapters.push({ world: world.id, bookId: book.id, book: book.name, number: chapter.number,
          start: chapter.start, end: chapter.end, path: chapter.path });
      }
    }
  }
  data.chapters.sort((a, b) => a.start - b.start);
  for (const world of manifest.worlds) for (const book of world.books) data.books.push({ ...book, world: world.id });
  data.books.sort((a, b) => a.start - b.start);
  data.books.forEach((book, index) => { book.index = index; data.bookById.set(book.id, book); });
}

export async function loadGraph() {
  if (!data.graph) data.graph = await getJson('entity-graph.json');
  return data.graph;
}

export async function loadAtlas() {
  if (!data.atlas) data.atlas = await getJson('atlas.json');
  return data.atlas;
}

export function bookOf(id) {
  let low = 0;
  let high = data.books.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (data.books[middle].start <= id) low = middle; else high = middle - 1;
  }
  return data.books[low];
}

export function locate(id) {
  let low = 0;
  let high = data.chapters.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (data.chapters[middle].start <= id) low = middle; else high = middle - 1;
  }
  return data.chapters[low];
}

export function chapterIndex(chapter) {
  return data.chapters.indexOf(chapter);
}

export async function loadChapter(chapter) {
  if (!chapterCache.has(chapter.path)) chapterCache.set(chapter.path, getJson(chapter.path));
  return chapterCache.get(chapter.path);
}

export async function loadVerse(id) {
  const rows = await loadChapter(locate(id));
  return rows.find((row) => row.id === id);
}

export function verseText(id) {
  return data.verses[id][3];
}

export function verseRef(id) {
  return data.verses[id][0];
}

export function verseWorld(id) {
  return data.verses[id][1];
}

export function sourceLink(world, page) {
  const file = data.manifest.worlds.find((item) => item.id === world).file;
  return `${import.meta.env.BASE_URL}sources/${file}#page=${page}`;
}

let referenceMap;
export function findReference(query) {
  if (!referenceMap) {
    referenceMap = new Map();
    data.verses.forEach((row, id) => referenceMap.set(normalizeReference(row[0]), id));
  }
  return referenceMap.get(normalizeReference(query));
}

function normalizeReference(text) {
  return text.toLowerCase().replace(/[’']/g, '').replace(/^(quran|koran|q)\b\s*/, 'quran ').replace(/\s+/g, ' ').trim();
}

export function searchVerses(query, limit = 40) {
  const terms = query.toLowerCase().split(/\s+/).filter((term) => term.length > 1);
  if (!terms.length) return [];
  const phrase = query.toLowerCase().trim();
  const hits = [];
  for (let id = 0; id < data.verses.length; id += 1) {
    const text = data.verses[id][3].toLowerCase();
    if (!terms.every((term) => text.includes(term))) continue;
    hits.push([text.includes(phrase) ? 0 : 1, id]);
    if (hits.length > 4000) break;
  }
  hits.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return hits.slice(0, limit).map((hit) => hit[1]);
}

export function searchEntities(query, limit = 6) {
  const text = query.toLowerCase().trim();
  if (text.length < 2) return [];
  return data.entities
    .filter((entity) => entity.name.toLowerCase().startsWith(text) || entity.aliases.some((alias) => alias.toLowerCase().startsWith(text)))
    .sort((a, b) => b.mentionCount - a.mentionCount)
    .slice(0, limit);
}

// Meaning search: asks the local server (scripts/semantic_server.py) for the verses closest in meaning to a query.
export async function searchByMeaning(query, count = 40, signal) {
  const response = await fetch(`api/semantic?q=${encodeURIComponent(query)}&k=${count}`, { signal });
  if (!response.ok) throw new Error(`Meaning search answered ${response.status}`);
  const body = await response.json();
  return body.results.map(([id, score]) => ({ id, score }));
}

// Ask: a plain-language question answered with verses (scripts/semantic_server.py, /api/ask).
export async function askQuestion(question) {
  const response = await fetch(`api/ask?q=${encodeURIComponent(question)}`);
  if (!response.ok) throw new Error(`Ask answered ${response.status}`);
  return response.json();
}
