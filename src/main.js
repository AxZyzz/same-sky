import '@fontsource-variable/inter';
import '@fontsource-variable/space-grotesk';
import './styles.css';
import {
  KIND_ORDER, WORLD_COLORS, WORLD_NAMES, WORLD_SHORT, chapterIndex, data, findReference, loadAtlas, loadChapter, loadCore, loadGraph, loadVerse, locate,
  searchByMeaning, searchEntities, searchVerses, sourceLink, verseRef, verseText, verseWorld,
} from './data.js';
import { clear, debounce, el, highlight, highlightTerms, snippet } from './util.js';
import { connectionMap, countMatrix } from './map.js';
import { createAsk } from './ask.js';

const $ = (id) => document.getElementById(id);
const app = {
  view: 'read',
  chapter: null,
  rows: [],
  selected: null,
  graph: null,
  linkFilter: { world: 'all', kind: 'all', shown: 30 },
};

// ---------- routing ----------

const verseHash = (id) => (app.view === 'graph' ? `#/g/v/${id}` : `#/v/${id}`);
const entityHash = (id) => (app.view === 'graph' ? `#/g/e/${encodeURIComponent(id)}` : `#/e/${encodeURIComponent(id)}`);
const bookHash = (id) => `#/g/b/${id}`;

function go(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

async function route() {
  const [, kind, value, extra] = location.hash.split('/');
  if (kind === 'v' && value !== undefined) {
    setView('read');
    await showVerse(Number(value));
  } else if (kind === 'e' && value) {
    await showEntity(decodeURIComponent(value));
  } else if (kind === 'g') {
    setView('graph');
    await ensureGraph();
    if (value === 'v' && extra !== undefined) await showVerseInUniverse(Number(extra));
    else if (value === 'b' && extra) await showBook(extra);
    else if (value === 'e' && extra) await showEntity(decodeURIComponent(extra));
    else if (value === 'm' && extra) await showMatches(decodeURIComponent(extra));
    else if (value) await showEntity(decodeURIComponent(value));
    else { app.graph.clear(); renderWelcomeInspector(); }
  } else {
    setView('read');
    if (!app.chapter) await openChapter(data.chapters[0]);
    renderWelcomeInspector();
  }
}

function setView(view) {
  app.view = view;
  document.querySelectorAll('.tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.view === view));
  $('reader').hidden = view !== 'read';
  $('graph').hidden = view !== 'graph';
  document.body.dataset.view = view;
  if (view === 'graph') ensureGraph();
}

let graphLoading = null;
async function ensureGraph() {
  if (app.graph) { app.graph.resize(); return; }
  if (!graphLoading) {
    graphLoading = (async () => {
      const container = $('graph');
      const note = el('div', { class: 'graph-loading' }, 'Building the universe…');
      container.append(note);
      const { createCosmos } = await import('./cosmos.js');
      await new Promise((resolve) => setTimeout(resolve, 30));
      app.graph = await createCosmos(container, { onPick: handlePick });
      note.remove();
    })();
  }
  await graphLoading;
}

function handlePick(hit) {
  if (hit.kind === 'verse') go(`#/g/v/${hit.id}`);
  else if (hit.kind === 'book') go(bookHash(hit.id));
  else if (hit.kind === 'entity') go(`#/g/e/${encodeURIComponent(hit.id)}`);
  else go('#/g');
}

// ---------- library ----------

function renderLibrary() {
  const library = clear($('library'));
  library.append(el('h2', {}, 'Library'));
  for (const world of data.manifest.worlds) {
    const details = el('details', { class: 'world', style: `--accent:${WORLD_COLORS[world.id]}`, open: world.id === 'ot' },
      el('summary', {}, el('i'), el('span', {}, world.name), el('small', {}, `${world.verseCount.toLocaleString()} verses`)),
      el('p', { class: 'edition' }, world.edition));
    for (const book of world.books) {
      const chapters = el('div', { class: 'chapters', hidden: true },
        book.chapters.map((chapter) => el('button', {
          class: 'chapter-button', dataset: { path: chapter.path }, 'aria-label': `${book.name} ${chapter.number}`,
          onClick: () => go(`#/v/${chapter.start}`),
        }, chapter.number)));
      const row = el('button', {
        class: 'book', dataset: { book: book.id },
        onClick: () => {
          const opening = chapters.hidden;
          library.querySelectorAll('.chapters').forEach((node) => { node.hidden = true; });
          library.querySelectorAll('.book').forEach((node) => node.classList.remove('open'));
          chapters.hidden = !opening;
          row.classList.toggle('open', opening);
        },
      }, book.name);
      details.append(row, chapters);
    }
    library.append(details);
  }
}

function markLibrary() {
  document.querySelectorAll('.chapter-button.current').forEach((node) => node.classList.remove('current'));
  if (!app.chapter) return;
  const button = document.querySelector(`.chapter-button[data-path="${app.chapter.path}"]`);
  if (!button) return;
  button.classList.add('current');
  const chapters = button.parentElement;
  document.querySelectorAll('.chapters').forEach((node) => { node.hidden = node !== chapters; });
  document.querySelectorAll('.book').forEach((node) => node.classList.toggle('open', node.dataset.book === app.chapter.bookId));
  const world = chapters.closest('details');
  if (world) world.open = true;
}

// ---------- reader ----------

async function openChapter(chapter) {
  app.chapter = chapter;
  app.rows = await loadChapter(chapter);
  markLibrary();
  const reader = clear($('reader'));
  const index = chapterIndex(chapter);
  const previous = data.chapters[index - 1];
  const next = data.chapters[index + 1];
  const accent = WORLD_COLORS[chapter.world];
  reader.style.setProperty('--accent', accent);
  const chapterTitle = chapter.world === 'q' ? `Qur’an · ${chapter.book}` : `${chapter.book} ${chapter.number}`;
  reader.append(el('header', { class: 'reader-head' },
    el('div', {},
      el('p', { class: 'eyebrow' }, WORLD_NAMES[chapter.world]),
      el('h1', {}, chapterTitle),
      chapter.world === 'q' ? el('p', { class: 'muted' }, `Chapter ${chapter.number}`) : null,
      el('p', { class: 'muted chapter-links' }, chapterSummary(app.rows))),
    el('div', { class: 'pager' },
      el('button', { disabled: !previous, onClick: () => go(`#/v/${previous.start}`), 'aria-label': 'Previous chapter' }, '←'),
      el('button', { disabled: !next, onClick: () => go(`#/v/${next.start}`), 'aria-label': 'Next chapter' }, '→'))));
  const list = el('ol', { class: 'verses' });
  for (const row of app.rows) {
    const counts = {};
    for (const link of row.links) {
      const world = verseWorld(link[0]);
      if (world !== row.world) counts[world] = (counts[world] || 0) + 1;
    }
    const dots = Object.entries(counts).map(([world, count]) => el('span', {
      class: 'dot', style: `--c:${WORLD_COLORS[world]}`, title: `${count} links to the ${WORLD_NAMES[world]}`,
    }, count));
    list.append(el('li', {
      class: `verse${row.review ? ' review' : ''}`, id: `v${row.id}`, dataset: { id: row.id }, tabindex: 0,
      onClick: () => go(`#/v/${row.id}`),
      onKeydown: (event) => { if (event.key === 'Enter') go(`#/v/${row.id}`); },
    },
    el('span', { class: 'number' }, row.verse),
    el('span', { class: 'text' }, row.text),
    el('span', { class: 'dots' }, dots)));
  }
  reader.append(list);
  reader.scrollTop = 0;
}

function chapterSummary(rows) {
  const counts = { ot: 0, nt: 0, q: 0 };
  let total = 0;
  for (const row of rows) {
    for (const link of row.links) { counts[verseWorld(link[0])] += 1; total += 1; }
  }
  return `${total.toLocaleString()} connections · ${['ot', 'nt', 'q'].map((world) => `${WORLD_SHORT[world]} ${counts[world].toLocaleString()}`).join(' · ')}`;
}

async function showVerse(id) {
  if (Number.isNaN(id) || !data.verses[id]) return;
  const chapter = locate(id);
  if (chapter !== app.chapter) await openChapter(chapter);
  app.selected = id;
  app.entity = null;
  app.linkFilter = { world: 'all', kind: 'all', shown: 30 };
  document.querySelectorAll('.verse.selected').forEach((node) => node.classList.remove('selected'));
  const node = document.getElementById(`v${id}`);
  node?.classList.add('selected');
  node?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  renderVerseInspector(app.rows.find((row) => row.id === id));
}

// ---------- inspector: verse ----------

function worldTag(world) {
  return el('span', { class: 'world-tag', style: `--c:${WORLD_COLORS[world]}` }, WORLD_SHORT[world]);
}

function renderVerseInspector(row) {
  const inspector = clear($('inspector'));
  inspector.scrollTop = 0;
  inspector.append(
    el('p', { class: 'eyebrow', style: `color:${WORLD_COLORS[row.world]}` }, WORLD_NAMES[row.world]),
    el('h2', {}, row.ref),
    app.view === 'graph' ? el('button', { class: 'chip open-reader', onClick: () => go(`#/v/${row.id}`) }, 'Open in reader') : null,
    el('blockquote', { class: 'focus-text' }, row.text),
    row.world === 'q'
      ? el('p', { class: 'source' }, 'Source: Pickthall translation, text from Tanzil · ',
        el('a', { href: `https://quran.com/${row.chapter}/${row.verse}`, target: '_blank', rel: 'noopener' }, 'read on quran.com'))
      : el('p', { class: 'source' }, `Source: PDF page ${row.pages.join(', ')} · `,
        el('a', { href: sourceLink(row.world, row.pages[0]), target: '_blank', rel: 'noopener' }, 'open the page')));
  if (row.review) {
    inspector.append(el('p', { class: 'notice' }, 'This verse came from a scanned page and its text may contain reading errors. Check it against the PDF before quoting it.'));
  }
  if (row.entities.length) {
    inspector.append(el('h3', {}, 'Names in this verse'), el('div', { class: 'chips' },
      row.entities.map((id) => {
        const entity = data.entityById.get(id);
        return el('button', { class: 'chip', onClick: () => go(entityHash(id)) }, entity ? entity.name : id);
      })));
  }
  if (row.topics.length) {
    const topics = new Map(data.manifest.topics.map((topic) => [topic.id, topic]));
    inspector.append(el('h3', {}, 'Topics'), el('div', { class: 'chips' },
      row.topics.map(([id, proof]) => el('span', { class: 'chip static', title: `Matched “${proof}”` }, topics.get(id)?.name ?? id))));
  }
  const everything = parseLinks(row);
  if (everything.length) {
    inspector.append(el('h3', {}, 'Connection map'), connectionMap(row, everything, (id) => go(verseHash(id))),
      el('h3', {}, 'At a glance'), countMatrix(everything));
  }
  inspector.append(linksSection(row));
}

function parseLinks(row) {
  return row.links.map(([id, kind, reason, own, other]) => ({ id, kind, reason, own, other, world: verseWorld(id) }));
}

// Votes (cross-references) or similarity score (meaning) lets the strongest of one kind come first.
function strength(link) {
  const votes = /supported by (\d+) user votes/.exec(link.reason);
  if (votes) return Number(votes[1]);
  const score = /scores these passages ([\d.]+) similar/.exec(link.reason);
  return score ? Number(score[1]) : 0;
}

function linksSection(row) {
  const section = el('section', { class: 'links' });
  const filter = app.linkFilter;
  const all = parseLinks(row);
  section.append(el('h3', {}, `Connections · ${all.length.toLocaleString()}`));
  if (!all.length) {
    section.append(el('p', { class: 'muted' }, 'No connections found for this verse yet.'));
    return section;
  }
  const worldCounts = { all: all.length };
  const kindCounts = {};
  for (const link of all) {
    worldCounts[link.world] = (worldCounts[link.world] || 0) + 1;
    kindCounts[link.kind] = (kindCounts[link.kind] || 0) + 1;
  }
  const rerender = () => section.replaceWith(linksSection(row));
  section.append(el('div', { class: 'filters' },
    ['all', 'ot', 'nt', 'q'].filter((world) => worldCounts[world]).map((world) => el('button', {
      class: `filter${filter.world === world ? ' on' : ''}`, style: world === 'all' ? '' : `--c:${WORLD_COLORS[world]}`,
      onClick: () => { filter.world = world; filter.shown = 30; rerender(); },
    }, world === 'all' ? 'All' : WORLD_SHORT[world], el('small', {}, worldCounts[world])))));
  const select = el('select', { 'aria-label': 'Kind of connection', onChange: () => { filter.kind = select.value; filter.shown = 30; rerender(); } },
    el('option', { value: 'all' }, 'Every kind'),
    KIND_ORDER.filter((kind) => kindCounts[kind]).map((kind) => el('option', { value: kind, selected: filter.kind === kind },
      `${data.manifest.relations[kind]} (${kindCounts[kind]})`)));
  section.append(select);

  const shown = all
    .filter((link) => (filter.world === 'all' || link.world === filter.world) && (filter.kind === 'all' || link.kind === filter.kind))
    .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || strength(b) - strength(a) || (a.world === row.world) - (b.world === row.world) || a.id - b.id);
  const list = el('div', { class: 'link-list' });
  shown.slice(0, filter.shown).forEach((link) => list.append(linkCard(row, link)));
  section.append(list);
  if (shown.length > filter.shown) {
    section.append(el('div', { class: 'more-row' },
      el('button', { class: 'more', onClick: () => { filter.shown += 40; rerender(); } },
        `Show ${Math.min(40, shown.length - filter.shown)} more (${shown.length - filter.shown} left)`),
      el('button', { class: 'more', onClick: () => { filter.shown = shown.length; rerender(); } }, `Show all ${shown.length}`)));
  }
  if (!shown.length) list.append(el('p', { class: 'muted' }, 'Nothing matches this filter.'));
  return section;
}

function linkCard(row, link) {
  const kindLabel = data.manifest.relations[link.kind];
  const weak = link.kind === 'similar_meaning' || link.kind === 'shared_vocabulary';
  const card = el('article', { class: `link${weak ? ' weak' : ''}`, style: `--c:${WORLD_COLORS[link.world]}` },
    el('header', {},
      el('button', { class: 'ref', onClick: () => go(verseHash(link.id)) }, verseRef(link.id)),
      el('span', { class: 'badge' }, kindLabel)),
    el('p', { class: 'snippet' }, highlight(snippet(verseText(link.id), 220), link.other)),
    el('p', { class: 'reason' }, link.reason));
  const compare = el('details', {}, el('summary', {}, 'Compare the two verses'),
    el('div', { class: 'compare' },
      el('div', {}, el('b', {}, row.ref), el('p', {}, highlight(row.text, link.own))),
      el('div', {}, el('b', {}, verseRef(link.id)), el('p', {}, highlight(verseText(link.id), link.other)))));
  card.append(compare);
  return card;
}

// ---------- inspector: names ----------

async function showEntity(id) {
  const entity = data.entityById.get(id);
  if (!entity) return;
  app.entity = id;
  if (app.view === 'graph') app.graph?.focusEntity(id);
  renderEntityInspector(entity);
}

async function showVerseInUniverse(id) {
  if (Number.isNaN(id) || !data.verses[id]) return;
  const row = await loadVerse(id);
  app.selected = id;
  app.entity = null;
  app.linkFilter = { world: 'all', kind: 'all', shown: 30 };
  renderVerseInspector(row);
  app.graph.focusVerse(id, row.links.map((link) => ({ id: link[0], kind: link[1] })));
}

async function showMatches(query) {
  app.entity = null;
  const inspector = clear($('inspector'));
  inspector.append(el('p', { class: 'eyebrow' }, 'Search by meaning'), el('h2', {}, `“${query}”`), el('p', { class: 'muted' }, 'Asking the model…'));
  let hits;
  try {
    hits = (await searchByMeaning(query, 100)).filter((hit) => hit.score >= 0.38);
  } catch (error) {
    clear(inspector);
    inspector.append(el('p', { class: 'eyebrow' }, 'Search by meaning'), el('h2', {}, `“${query}”`),
      el('p', { class: 'notice' }, import.meta.env.DEV ? 'Meaning search is unavailable. Check the local search server or run npm run search.'
        : 'Meaning search is temporarily unavailable. Try again in a moment.'));
    app.graph.clear(true);
    return;
  }
  renderHits(query, hits);
}

// Light up a list of verses in the universe and list them in the side panel.
async function lightUp(hits, label) {
  setView('graph');
  await ensureGraph();
  app.entity = null;
  renderHits(label, hits);
}

function renderHits(query, hits) {
  const inspector = clear($('inspector'));
  app.graph.focusMatches(hits, query);
  const counts = { ot: 0, nt: 0, q: 0 };
  hits.forEach((hit) => { counts[verseWorld(hit.id)] += 1; });
  inspector.scrollTop = 0;
  inspector.append(
    el('p', { class: 'eyebrow' }, 'Verses lit up'),
    el('h2', {}, `“${query}”`),
    el('p', { class: 'muted' }, `${hits.length} verses lit up in the universe, brightest where the match is closest. Click one to see its own connections.`),
    el('div', { class: 'counts' }, ['ot', 'nt', 'q'].map((world) => el('span', { style: `--c:${WORLD_COLORS[world]}` },
      el('b', {}, counts[world].toLocaleString()), WORLD_NAMES[world]))),
    el('ul', { class: 'entity-verses' }, hits.map((hit) => el('li', {},
      el('button', { class: 'ref', style: `--c:${WORLD_COLORS[verseWorld(hit.id)]}`, onClick: () => go(`#/g/v/${hit.id}`) },
        `${verseRef(hit.id)} · ${hit.score.toFixed(2)}`),
      el('span', {}, snippet(verseText(hit.id), 150))))));
}

async function showBook(id) {
  const book = data.bookById.get(id);
  if (!book) return;
  app.entity = null;
  app.graph.focusBook(id);
  await renderBookInspector(book);
}

async function renderBookInspector(book) {
  const atlas = await loadAtlas();
  const totals = [0, 0, 0, 0, 0];
  const others = [];
  for (const row of atlas.pairs) {
    if (row[0] !== book.id && row[1] !== book.id) continue;
    row.slice(2).forEach((value, group) => { totals[group] += value; });
    others.push([row[0] === book.id ? row[1] : row[0], row.slice(2).reduce((sum, value) => sum + value, 0)]);
  }
  others.sort((a, b) => b[1] - a[1]);
  const inspector = clear($('inspector'));
  inspector.scrollTop = 0;
  inspector.append(
    el('p', { class: 'eyebrow', style: `color:${WORLD_COLORS[book.world]}` }, WORLD_NAMES[book.world]),
    el('h2', {}, book.world === 'q' ? `Qur’an · ${book.name}` : book.name),
    el('p', { class: 'muted' }, `${book.verseCount.toLocaleString()} verses · ${(atlas.within[book.id] || 0).toLocaleString()} connections inside the book`),
    el('button', { class: 'chip', onClick: () => go(`#/v/${book.start}`) }, 'Open in reader'),
    el('h3', {}, 'Connections to other books'),
    el('ul', { class: 'kinds' }, atlas.groups.map((label, group) => el('li', {}, el('b', {}, label), el('span', {}, totals[group].toLocaleString())))),
    el('h3', {}, 'Most connected books'),
    el('div', { class: 'chips' }, others.slice(0, 24).map(([id, count]) => {
      const other = data.bookById.get(id);
      return el('button', { class: 'chip', style: `border-color:${WORLD_COLORS[other.world]}55`, onClick: () => go(bookHash(id)) },
        other.world === 'q' ? `Qur’an · ${other.name}` : other.name, el('small', {}, count.toLocaleString()));
    })),
    el('h3', {}, book.world === 'q' ? 'Verses' : 'Chapters'),
    el('div', { class: 'chips' }, book.world === 'q'
      ? [el('button', { class: 'chip', onClick: () => go(`#/g/v/${book.start}`) }, 'First verse')]
      : book.chapters.map((chapter) => el('button', { class: 'chip', onClick: () => go(`#/g/v/${chapter.start}`) }, chapter.number))));
}

function renderEntityInspector(entity) {
  const inspector = clear($('inspector'));
  inspector.scrollTop = 0;
  inspector.append(
    el('p', { class: 'eyebrow' }, entity.type),
    el('h2', {}, entity.name),
    el('div', { class: 'counts' }, ['ot', 'nt', 'q'].map((world) => el('span', { style: `--c:${WORLD_COLORS[world]}` },
      el('b', {}, entity.counts[world].toLocaleString()), WORLD_NAMES[world]))));
  if (entity.aliases.length) inspector.append(el('p', { class: 'muted' }, `Also written: ${entity.aliases.join(', ')}`));
  if (entity.ambiguous) inspector.append(el('p', { class: 'notice' }, 'Several people share this name. Read each verse before treating two mentions as the same person.'));
  if (entity.type === 'Divine name') inspector.append(el('p', { class: 'muted' }, 'Divine names are listed but not used to link verses, because they appear almost everywhere.'));
  for (const world of ['ot', 'nt', 'q']) {
    const ids = entity.verses[world];
    if (!ids.length) continue;
    const block = el('details', { class: 'entity-block', open: ids.length <= 12 && world === ['ot', 'nt', 'q'].find((w) => entity.verses[w].length) },
      el('summary', { style: `--c:${WORLD_COLORS[world]}` }, `${WORLD_NAMES[world]} · ${ids.length}`));
    let shown = 0;
    const list = el('ul', { class: 'entity-verses' });
    const more = el('button', { class: 'more' }, '');
    const fill = () => {
      ids.slice(shown, shown + 25).forEach((id) => list.append(el('li', {},
        el('button', { class: 'ref', onClick: () => go(verseHash(id)) }, verseRef(id)),
        el('span', {}, highlight(snippet(verseText(id), 150), entity.name)))));
      shown = Math.min(ids.length, shown + 25);
      more.hidden = shown >= ids.length;
      more.textContent = `Show more (${ids.length - shown} left)`;
    };
    more.addEventListener('click', fill);
    block.addEventListener('toggle', () => { if (block.open && !shown) fill(); }, { once: false });
    block.append(list, more);
    inspector.append(block);
    if (block.open) fill();
  }
  loadRelated(entity).then((chips) => chips && inspector.append(chips));
}

async function loadRelated(entity) {
  const graph = await loadGraph();
  const related = graph.related[entity.id];
  if (!related?.length) return null;
  return el('section', {}, el('h3', {}, 'Often named alongside'), el('div', { class: 'chips' },
    related.map(([id, weight]) => {
      const other = data.entityById.get(id);
      return el('button', { class: 'chip', title: `${weight} verses`, onClick: () => go(entityHash(id)) },
        other ? other.name : id, el('small', {}, weight));
    })));
}

function renderWelcomeInspector() {
  const manifest = data.manifest;
  const kinds = manifest.linkKinds;
  const inspector = clear($('inspector'));
  inspector.append(
    el('p', { class: 'eyebrow' }, 'Same Sky'),
    el('h2', {}, 'Follow a verse across the texts'),
    el('p', { class: 'muted' }, 'Pick a verse to see everything linked to it: curated parallels, standard cross-references, shared names, shared wording and verses that mean something similar.'),
    el('dl', { class: 'stats' },
      stat(manifest.verseCount.toLocaleString(), 'verses'),
      stat(manifest.edgeCount.toLocaleString(), 'connections'),
      stat(manifest.crossCount.toLocaleString(), 'across texts'),
      stat(manifest.entityCount.toLocaleString(), 'names')),
    el('h3', {}, 'Kinds of connection'),
    el('ul', { class: 'kinds' }, KIND_ORDER.filter((kind) => kinds[kind]).map((kind) => el('li', {},
      el('b', {}, manifest.relations[kind]), el('span', {}, kinds[kind].toLocaleString())))),
    el('p', { class: 'muted small' }, 'Shared-name, shared-word and similar-meaning links are found automatically. Read both verses before relying on them.'),
    el('p', { class: 'muted small' }, manifest.attribution.join(' ')));
}

function stat(value, label) {
  return el('div', {}, el('dt', {}, value), el('dd', {}, label));
}

// ---------- search ----------

function setupSearch() {
  const input = $('search');
  const results = $('results');
  const close = () => { results.hidden = true; };
  let latest = 0;
  let controller = null;
  const heading = (text, note) => el('p', { class: 'result-heading' }, text, note ? el('small', {}, note) : null);
  const run = debounce(() => {
    const query = input.value.trim();
    if (query.length < 2) { close(); return; }
    const mine = ++latest;
    controller?.abort();
    clear(results);
    const reference = findReference(query);
    const terms = query.split(/\s+/);
    if (reference !== undefined) {
      results.append(resultRow(verseRef(reference), snippet(verseText(reference), 120), verseHash(reference), verseWorld(reference), []));
    }
    for (const entity of searchEntities(query)) {
      results.append(el('button', { class: 'result entity', onClick: () => { close(); go(entityHash(entity.id)); } },
        el('b', {}, entity.name), el('span', {}, `${entity.type} · ${entity.counts.ot + entity.counts.nt + entity.counts.q} verses`)));
    }
    // A sentence is looked up by meaning first; word matches follow. For several words only the exact phrase counts,
    // since "there", "is" and "God" alone match half the Bible.
    const phrase = query.toLowerCase();
    const wordHits = searchVerses(query, 40).filter((id) => terms.length < 3 || verseText(id).toLowerCase().includes(phrase)).slice(0, 10);
    const byMeaning = reference === undefined && query.length >= 3;
    // The same query, by meaning: "there is only one God" also finds "Hear, O Israel: The LORD our God is one LORD".
    const section = el('div', { class: 'meaning' }, heading('Similar in meaning', 'asking the model…'));
    if (byMeaning) results.append(section);
    if (wordHits.length) {
      results.append(heading(terms.length < 3 ? 'Contains your words' : 'Contains your exact words'));
      for (const id of wordHits) results.append(resultRow(verseRef(id), snippet(verseText(id), 130), verseHash(id), verseWorld(id), terms));
    }
    results.hidden = false;
    if (!byMeaning) return;
    controller = new AbortController();
    const shown = new Set(wordHits);
    searchByMeaning(query, 40, controller.signal).then((hits) => {
      if (mine !== latest) return;
      clear(section);
      const fresh = hits.filter((hit) => hit.score >= 0.38 && !shown.has(hit.id)).slice(0, 25);
      section.append(heading('Similar in meaning', 'closest first · score out of 1'),
        el('button', { class: 'chip light', onClick: () => { close(); go(`#/g/m/${encodeURIComponent(query)}`); } }, 'Light up all matches in the 3D universe'));
      for (const hit of fresh) {
        section.append(resultRow(verseRef(hit.id), snippet(verseText(hit.id), 130), verseHash(hit.id), verseWorld(hit.id), [], hit.score));
      }
      if (!fresh.length) section.append(el('p', { class: 'muted pad' }, 'Nothing close in meaning.'));
    }).catch((error) => {
      if (error.name === 'AbortError' || mine !== latest) return;
      clear(section);
      section.append(heading('Similar in meaning'),
        el('p', { class: 'muted pad' }, import.meta.env.DEV ? 'Meaning search is unavailable. Check the local search server or run npm run search.'
          : 'Meaning search is temporarily unavailable. Try again in a moment.'));
    });
  }, 220);
  const resultRow = (ref, text, hash, world, terms, score) => el('button', { class: 'result', onClick: () => { close(); go(hash); } },
    el('span', { class: 'result-ref', style: `--c:${WORLD_COLORS[world]}` }, ref, score === undefined ? null : el('small', { class: 'score' }, score.toFixed(2))),
    el('span', { class: 'result-text' }, terms.length ? highlightTerms(text, terms) : text));
  input.addEventListener('input', run);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { close(); input.blur(); }
    if (event.key === 'Enter') results.querySelector('.result')?.click();
  });
  document.addEventListener('click', (event) => { if (!event.target.closest('.search')) close(); });
  document.addEventListener('keydown', (event) => {
    if (event.key === '/' && document.activeElement !== input && !['INPUT', 'SELECT'].includes(document.activeElement.tagName)) {
      event.preventDefault();
      input.focus();
    }
  });
}

// ---------- start ----------

async function start() {
  try {
    await loadCore();
  } catch (error) {
    $('loading').textContent = `Could not load the data pack: ${error.message}. Run "npm run data:build" first.`;
    return;
  }
  renderLibrary();
  setupSearch();
  const ask = createAsk({
    openVerse: (id) => go(verseHash(id)),
    lightUp: (hits, label) => lightUp(hits, label),
  });
  document.body.append(ask.element);
  $('ask-open').addEventListener('click', () => ask.toggle());
  document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => {
    if (tab.dataset.view === 'graph') go('#/g');
    else go(app.selected !== null ? `#/v/${app.selected}` : '#/');
  }));
  window.addEventListener('hashchange', route);
  await route();
  $('loading').remove();
}

start();
