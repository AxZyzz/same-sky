import '@fontsource-variable/inter';
import '@fontsource-variable/space-grotesk';
import './styles.css';
import { matchesSearch, readGraph, visibleGraph } from './graph.js';
import { createScene } from './scene.js';

const icons = {
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4 4"/>',
  layers: '<path d="m12 4 8 4-8 4-8-4 8-4Z"/><path d="m4 12 8 4 8-4M4 16l8 4 8-4"/>',
  download: '<path d="M12 4v10m-4-4 4 4 4-4M5 15v4h14v-4"/>',
  globe: '<circle cx="12" cy="12" r="8"/><ellipse cx="12" cy="12" rx="3.7" ry="8"/><path d="M4.5 12h15"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1"/>',
  compass: '<circle cx="12" cy="12" r="8"/><path d="m14.5 9.5-1.4 3.6-3.6 1.4 1.4-3.6 3.6-1.4Z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  target: '<circle cx="12" cy="12" r="5.3"/><path d="M12 3v3m0 12v3m9-9h-3M6 12H3"/>',
  rotate: '<path d="M5 12a7 7 0 1 1 2 5M5 7v5h5"/>',
  check: '<path d="m5 12 4.3 4.2L19 7"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  disclose: '<path d="m9 6 6 6-6 6"/>',
  source: '<path d="M12 6h6v6M18 6l-8 8M9 6H6v12h12v-3"/>',
  compare: '<path d="M12 4v16M4 6h4v12H4zM16 6h4v12h-4z"/>'
};

const $ = selector => document.querySelector(selector);
const formatCount = value => value.toLocaleString('en');
const plural = (count, noun) => `${formatCount(count)} ${noun}${count === 1 ? '' : 's'}`;
const preferredEditions = { 'old-testament': 'engwebp', 'new-testament': 'engwebp', quran: 'itani-god' };
const kindLabel = kind => kind === 'difference' ? 'Difference in emphasis' : 'Shared emphasis';
const resource = name => new URL(`./data/${name}`, document.baseURI);

function element(tag, className, text) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (text !== undefined) result.textContent = text;
  return result;
}

function setIcon(target, name) {
  target.innerHTML = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${icons[name]}</svg>`;
}

function icon(name) {
  const result = element('span');
  result.dataset.icon = name;
  result.setAttribute('aria-hidden', 'true');
  setIcon(result, name);
  return result;
}

function button(label, className, onClick) {
  const result = element('button', className, label);
  result.type = 'button';
  result.addEventListener('click', onClick);
  return result;
}

function sourceLink(label, url, className) {
    const result = element('a', className, label ?? undefined);
  result.href = url;
  result.target = '_blank';
  result.rel = 'noopener noreferrer';
  return result;
}

async function loadJson(name) {
  const response = await fetch(resource(name));
  if (!response.ok) throw new Error(`Could not load ${name} (${response.status})`);
  return response.json();
}

document.querySelectorAll('[data-icon]').forEach(target => setIcon(target, target.dataset.icon));

function start(graph) {
  const workspace = $('#workspace');
  const comparePanel = $('#compare-panel');
  const topicList = $('#topic-list');
  const corpusFilters = $('#corpus-filters');
  const searchInput = $('#search-input');
  const searchResults = $('#search-results');
  const dialog = $('#edition-dialog');
  const editionSearch = $('#edition-search');
  const editionFamily = $('#edition-family');
  const editionStatus = $('#edition-status');
  const listView = $('#list-view');
  const topics = new Map(graph.comparisons.map(topic => [topic.slug, topic]));
  const passages = new Map(graph.passages.map(passage => [passage.slug, passage]));
  const params = new URLSearchParams(location.search);
  const initialTopic = topics.get(params.get('topic')) ?? topics.get('public-and-private-giving') ?? graph.comparisons[0];
  const initialPassage = passages.get(params.get('passage'));
  const state = {
    corpora: new Set(graph.corpora.map(corpus => corpus.slug)),
    kind: 'all',
    view: 'map',
    selection: initialPassage ? { type: 'passage', id: initialPassage.slug } : { type: 'comparison', id: initialTopic.slug },
    editions: { ...preferredEditions }
  };
  const corpusButtons = new Map();
  let catalog;
  let catalogRequest;
  let catalogLimit = 36;

  function choose(type, id, options = {}) {
    const item = type === 'comparison' ? topics.get(id) : passages.get(id);
    if (type !== 'overview' && !item) return;
    if (options.reveal && type === 'comparison') {
      item.sides.forEach(side => state.corpora.add(side.passage.corpus.slug));
      if (state.kind !== item.comparisonKind) state.kind = 'all';
    }
    if (options.reveal && type === 'passage') {
      state.corpora.add(item.corpus.slug);
      state.kind = 'all';
    }
    state.selection = { type, id };
    render({ focus: options.focus ?? true });
    if (options.inspect && window.matchMedia('(max-width: 1000px)').matches) {
      comparePanel.scrollIntoView({ block: 'start', behavior: 'auto' });
    }
  }

  const sceneContainer = $('#scene');
  let scene = null;
  try {
    scene = createScene(sceneContainer, graph, (type, id) => {
      if (type === 'theme') choose('overview', id);
      else choose(type === 'topic' ? 'comparison' : 'passage', id, { inspect: true });
    });
  } catch (error) {
    console.warn('The 3D renderer is unavailable. The passage list is ready.', error);
    state.view = 'list';
    $('#map-view-button').disabled = true;
  }

  function selected(type, id) {
    return state.selection.type === type && state.selection.id === id;
  }

  function updateSelection(visible) {
    if (state.selection.type === 'overview') return;
    const activeSet = state.selection.type === 'comparison' ? visible.comparisons : visible.passages;
    if (activeSet.some(item => item.slug === state.selection.id)) return;
    if (visible.comparisons.length) state.selection = { type: 'comparison', id: visible.comparisons[0].slug };
    else if (visible.passages.length) state.selection = { type: 'passage', id: visible.passages[0].slug };
    else state.selection = { type: 'overview', id: graph.theme.slug };
  }

  function editionReceipt(passage) {
    const edition = state.editions[passage.corpus.slug];
    return passage.receipts.find(receipt => receipt.edition.slug === edition) ?? passage.receipts[0];
  }

  function showEdition(edition, passage = null) {
    if (passage) state.editions[passage.corpus.slug] = edition;
    else {
      graph.corpora.forEach(corpus => {
        const supports = graph.passages.some(item => item.corpus.slug === corpus.slug &&
          item.receipts.some(receipt => receipt.edition.slug === edition));
        if (supports) state.editions[corpus.slug] = edition;
      });
      const available = candidate => candidate.receipts.some(receipt => receipt.edition.slug === edition);
      const currentTopic = topics.get(state.selection.id);
      if (!currentTopic?.sides.some(side => available(side.passage)) && !graph.passages.some(item => item.slug === state.selection.id && available(item))) {
        const next = graph.comparisons.find(topic => topic.sides.some(side => available(side.passage)));
        if (next) choose('comparison', next.slug, { reveal: true, focus: false });
      }
    }
    renderCompare();
  }

  function renderCard(passage, observation) {
    const receipt = editionReceipt(passage);
    const edition = receipt.edition;
    const article = element('article', 'verse-card');
    article.style.setProperty('--corpus-color', passage.corpus.color);
    article.append(element('div', 'verse-corpus', passage.corpus.name), element('h3', null, receipt.reference));
    if (receipt.reference !== passage.name) article.append(element('p', 'editor-note numbering-note', `Ḥafṣ reference · ${passage.name}`));
    if (observation) article.append(element('p', 'claim', observation.claim));

    const select = element('select', 'edition-select');
    select.id = `edition-${passage.slug}`;
    select.setAttribute('aria-label', `Edition for ${passage.name}`);
    passage.receipts.forEach(option => {
      const choice = element('option', null, option.edition.name);
      choice.value = option.edition.slug;
      select.append(choice);
    });
    select.value = edition.slug;
    select.addEventListener('change', () => {
      showEdition(select.value, passage);
      document.getElementById(select.id)?.focus({ preventScroll: true });
    });
    article.append(select);

    const quote = element('blockquote', 'excerpt');
    quote.lang = edition.language;
    if (['ar', 'he'].includes(edition.language)) quote.dir = 'rtl';
    receipt.verses.forEach(verse => {
      const line = element('div', 'verse-line');
      const number = sourceLink(String(verse.number), verse.source['@id'], 'verse-number');
      number.setAttribute('aria-label', `Open ${verse.reference} at source`);
      line.append(number, document.createTextNode(verse.text));
      quote.append(line);
    });
    article.append(quote);

    const links = element('div', 'sources');
    const read = sourceLink('Read at source', receipt.source['@id']);
    read.append(icon('source'));
    links.append(read);
    if (receipt.original['@id'] !== receipt['@id']) {
      const label = { 'old-testament': 'Hebrew text', 'new-testament': 'Greek text', quran: 'Arabic text' }[passage.corpus.slug];
      links.append(sourceLink(label, receipt.original.source['@id']));
    }
    article.append(links);

    const details = element('details', 'source-details');
    details.append(element('summary', null, 'Edition and attribution'));
    details.append(element('p', null, `${edition.credit}${edition.version ? ` · ${edition.version}` : ''}`));
    details.append(sourceLink(edition.license, edition.licenseSource['@id']));
    const notes = receipt.verses.filter(verse => verse.publishedFootnote);
    notes.forEach(verse => details.append(element('p', null, `${verse.reference} · ${verse.publishedFootnote}`)));
    if (edition.copyrightNotice) {
      const notice = element('p');
      notice.append(sourceLink('Tanzil copyright notice', resource('tanzil-notice.txt').href));
      details.append(notice);
    }
    if (edition.alignmentSource) {
      const alignment = element('p');
      alignment.append(sourceLink('Verse numbering alignment', edition.alignmentSource['@id']));
      details.append(alignment);
    }
    article.append(details);
    return article;
  }

  function renderCompare() {
    const heading = element('header', 'comparison-header');
    const label = element('p', 'eyebrow');
    const cards = element('div', 'passage-cards');
    label.append(icon('compare'), document.createTextNode('Passage comparison'));
    heading.append(label);
    const topic = state.selection.type === 'comparison' ? topics.get(state.selection.id) : null;
    const passage = state.selection.type === 'passage' ? passages.get(state.selection.id) : null;

    if (topic) {
      label.lastChild.textContent = kindLabel(topic.comparisonKind);
      heading.append(element('h2', null, topic.name), element('p', null, topic.description));
      topic.sides.forEach(side => cards.append(renderCard(side.passage, side)));
      comparePanel.replaceChildren(heading, cards);
      return;
    }
    if (passage) {
      label.lastChild.textContent = 'Passage';
      heading.append(element('h2', null, passage.name));
      cards.append(renderCard(passage));
      const connected = graph.comparisons.filter(topic => topic.sides.some(side => side.passage.slug === passage.slug));
      const related = element('div', 'editor-note');
      connected.forEach(topic => {
        const row = element('p');
        row.append(button(`Compare ${topic.name.toLowerCase()}`, 'text-action', () => choose('comparison', topic.slug, { reveal: true })));
        related.append(row);
      });
      comparePanel.replaceChildren(heading, cards, related);
      return;
    }
    heading.append(element('h2', null, 'Explore the passages'), element('p', null, 'Select a topic circle or a verse on the map to read the evidence.'));
    comparePanel.replaceChildren(heading);
  }

  function itemButton(item, type, className, onSelect) {
    const isTopic = type === 'comparison';
    const result = button(null, className, onSelect);
    const mark = element('span', `topic-mark${isTopic && item.comparisonKind === 'difference' ? ' difference' : ''}`);
    if (!isTopic) mark.style.background = item.corpus.color;
    mark.setAttribute('aria-hidden', 'true');
    const copy = element('span', 'item-copy');
    const subtitle = isTopic ? item.sides.map(side => side.passage.name).join(' · ') : item.corpus.name;
    copy.append(element('span', 'item-title', item.name), element('span', 'item-subtitle', subtitle));
    result.append(mark, copy, icon('disclose'));
    return result;
  }

  function render({ focus = false } = {}) {
    const visible = visibleGraph(graph, state.corpora, state.kind);
    updateSelection(visible);
    const active = document.activeElement;
    const selectedTopicHadFocus = active?.classList.contains('topic-button');
    const selectedRowHadFocus = active?.classList.contains('list-item');
    const url = new URL(location.href);
    url.searchParams.delete('topic');
    url.searchParams.delete('passage');
    if (state.selection.type !== 'overview') {
      url.searchParams.set(state.selection.type === 'comparison' ? 'topic' : 'passage', state.selection.id);
    }
    if (url.href !== location.href) history.replaceState(null, '', url);
    corpusButtons.forEach((control, id) => control.setAttribute('aria-pressed', String(state.corpora.has(id))));
    $('#graph-counts').textContent = `${plural(visible.passages.length, 'passage')} · ${plural(visible.comparisons.length, 'comparison')}`;
    document.querySelectorAll('#comparison-filters button').forEach(control => {
      control.setAttribute('aria-pressed', String(state.kind === control.dataset.filter));
    });

    const leftTopics = visible.comparisons.map(topic => {
      const control = button(null, 'topic-button', () => choose('comparison', topic.slug));
      control.setAttribute('aria-pressed', String(selected('comparison', topic.slug)));
      control.append(element('span', `topic-mark ${topic.comparisonKind}`), element('span', null, topic.name));
      return control;
    });
    topicList.replaceChildren(...leftTopics);
    if (!leftTopics.length) topicList.append(element('p', 'empty-state', 'No comparisons in this view.'));
    if (selectedTopicHadFocus) topicList.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });

    const activeTopics = new Set();
    const activeIds = new Set();
    if (state.selection.type === 'comparison') {
      const topic = topics.get(state.selection.id);
      activeTopics.add(topic.slug);
      activeIds.add(topic.slug);
      topic.sides.forEach(side => activeIds.add(side.passage.slug));
    } else if (state.selection.type === 'passage') {
      activeIds.add(state.selection.id);
      visible.comparisons.filter(topic => topic.sides.some(side => side.passage.slug === state.selection.id))
        .forEach(topic => activeTopics.add(topic.slug));
    }
    scene?.render({ comparisonIds: visible.comparisons.map(topic => topic.slug),
      passageIds: visible.passages.map(passage => passage.slug), activeTopics, activeIds, regionIds: state.corpora }, focus);

    $('#map-frame').hidden = state.view !== 'map';
    listView.hidden = state.view !== 'list';
    $('#map-view-button').setAttribute('aria-pressed', String(state.view === 'map'));
    $('#list-view-button').setAttribute('aria-pressed', String(state.view === 'list'));
    if (state.view === 'list') {
      const type = visible.comparisons.length ? 'comparison' : 'passage';
      const items = type === 'comparison' ? visible.comparisons : visible.passages;
      const rows = items.map(item => {
        const row = itemButton(item, type, 'list-item', () => choose(type, item.slug, { inspect: true }));
        row.setAttribute('aria-pressed', String(selected(type, item.slug)));
        return row;
      });
      listView.replaceChildren(...rows);
      if (!rows.length) listView.append(element('p', 'empty-state', 'Choose a scripture to see its passages.'));
      if (selectedRowHadFocus) listView.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
    }
    renderCompare();
  }

  function renderSearch() {
    const query = searchInput.value.trim();
    searchResults.hidden = !query;
    if (!query) return;
    const results = [
      ...graph.comparisons.filter(topic => matchesSearch(`${topic.name} ${topic.description} ${graph.theme.name} ${topic.sides.map(side => side.claim).join(' ')}`, query))
        .map(item => ({ item, type: 'comparison' })),
      ...graph.passages.filter(passage => matchesSearch(`${passage.name} ${passage.book} ${passage.corpus.name} ${passage.receipts[0].verses.map(verse => verse.text).join(' ')}`, query))
        .map(item => ({ item, type: 'passage' }))
    ];
    searchResults.replaceChildren(...results.slice(0, 9).map(({ item, type }) => itemButton(item, type, 'search-option', () => {
      searchInput.value = '';
      searchResults.hidden = true;
      choose(type, item.slug, { reveal: true, inspect: true });
    })));
    if (!results.length) searchResults.append(element('p', 'empty-state', 'No matching topics or passages.'));
  }

  function catalogRow(entry) {
    const row = element('article', 'catalog-row');
    const copy = element('div');
    copy.append(element('h3', null, entry.title));
    const parts = [entry.language, entry.kind, entry.provider, entry.detail].filter(Boolean);
    copy.append(element('p', null, parts.join(' · ')));
    row.append(copy);
    const actions = element('div', 'catalog-actions');
    if (entry.edition) {
      const use = button('View verses', 'button', () => {
        dialog.close();
        showEdition(entry.edition);
        if (window.matchMedia('(max-width: 1000px)').matches) comparePanel.scrollIntoView({ block: 'start' });
      });
      use.setAttribute('aria-label', `View verses in ${entry.title}`);
      actions.append(use);
    }
    const open = sourceLink(null, entry.url, 'icon-button');
    open.setAttribute('aria-label', `Open source listing for ${entry.title}`);
    open.title = 'Open source listing';
    open.append(icon('source'));
    actions.append(open);
    row.append(actions);
    return row;
  }

  function renderCatalog() {
    if (!catalog) return;
    const results = catalog.entries.filter(entry => {
      if (editionFamily.value !== 'all' && editionFamily.value !== entry.family) return false;
      if (editionStatus.value === 'graph' && !entry.edition) return false;
      if (editionStatus.value === 'catalog' && entry.edition) return false;
      return matchesSearch([entry.title, entry.language, entry.provider, entry.detail, entry.id].join(' '), editionSearch.value);
    });
    const resultsPanel = $('#catalog-results');
    $('#catalog-status').textContent = `${plural(results.length, 'source record')} · ${results.filter(entry => entry.edition).length} with charity verses`;
    resultsPanel.replaceChildren(...results.slice(0, catalogLimit).map(catalogRow));
    if (!results.length) resultsPanel.append(element('p', 'empty-state', 'No editions match this search.'));
    if (catalogLimit < results.length) resultsPanel.append(button('Show more', 'button catalog-more', () => {
      const scrollTop = resultsPanel.scrollTop;
      catalogLimit += 36;
      renderCatalog();
      resultsPanel.scrollTop = scrollTop;
    }));
  }

  function renderCatalogSources() {
    const footer = $('#catalog-footer');
    const list = element('ul');
    catalog.providers.forEach(provider => {
      const item = element('li');
      item.append(sourceLink(`${provider.name} (${formatCount(provider.count)})`, provider.url));
      list.append(item);
    });
    const more = element('li');
    more.append(sourceLink('YouVersion catalog', 'https://www.bible.com/languages'));
    list.append(more);
    const gateway = element('li');
    gateway.append(sourceLink('Bible Gateway catalog', 'https://www.biblegateway.com/Versions/'));
    list.append(gateway);
    footer.replaceChildren(element('p', null, 'Provider listings can overlap. Follow their links to browse coverage and edition terms.'), list);
  }

  async function openCatalog() {
    dialog.showModal();
    $('#catalog-description').textContent = 'View verified charity passages in available editions. Other records link to their source catalogs.';
    editionSearch.focus();
    if (catalog) return;
    $('#catalog-status').textContent = 'Loading source records…';
    try {
      catalogRequest ??= loadJson('editions.json');
      catalog = await catalogRequest;
      renderCatalogSources();
      renderCatalog();
    } catch (error) {
      catalogRequest = null;
      $('#catalog-status').textContent = 'The edition catalog could not load. Close and reopen it to retry.';
      console.error(error);
    }
  }

  for (const corpus of graph.corpora) {
    const control = button(null, 'corpus-button', () => {
      if (state.corpora.has(corpus.slug)) state.corpora.delete(corpus.slug);
      else state.corpora.add(corpus.slug);
      render();
    });
    control.style.setProperty('--corpus-color', corpus.color);
    const check = element('span', 'check');
    check.append(icon('check'));
    const count = graph.passages.filter(passage => passage.corpus.slug === corpus.slug).length;
    control.append(check, element('span', null, corpus.name), element('span', 'count', String(count)));
    control.setAttribute('aria-label', corpus.name);
    corpusButtons.set(corpus.slug, control);
    corpusFilters.append(control);
  }

  $('#comparison-filters').addEventListener('click', event => {
    const control = event.target.closest('button[data-filter]');
    if (!control) return;
    state.kind = control.dataset.filter;
    render();
  });
  $('#map-view-button').addEventListener('click', () => { state.view = 'map'; render(); });
  $('#list-view-button').addEventListener('click', () => { state.view = 'list'; render(); });
  $('#zoom-in').addEventListener('click', () => scene?.zoom(1.2));
  $('#zoom-out').addEventListener('click', () => scene?.zoom(1 / 1.2));
  $('#rotate-map').addEventListener('click', () => scene?.rotate());
  $('#reset-map').addEventListener('click', () => scene?.reset());
  $('#open-editions').addEventListener('click', openCatalog);

  searchInput.addEventListener('input', renderSearch);
  searchInput.addEventListener('focus', renderSearch);
  searchInput.addEventListener('keydown', event => {
    if (event.key === 'Escape') searchResults.hidden = true;
    if (event.key === 'Enter' && !searchResults.hidden) searchResults.querySelector('button')?.click();
    if (event.key === 'ArrowDown' && !searchResults.hidden) {
      event.preventDefault();
      searchResults.querySelector('button')?.focus();
    }
  });
  document.addEventListener('pointerdown', event => {
    if (!event.target.closest('.search')) searchResults.hidden = true;
  });
  document.addEventListener('keydown', event => {
    if (event.key === '/' && !dialog.open && !event.target.closest('input, textarea, select, [contenteditable]')) {
      event.preventDefault();
      searchInput.focus();
    }
  });
  searchResults.addEventListener('keydown', event => {
    if (event.key === 'Escape') { searchInput.focus(); searchResults.hidden = true; }
  });
  [editionSearch, editionFamily, editionStatus].forEach(control => {
    control.addEventListener(control === editionSearch ? 'input' : 'change', () => {
      catalogLimit = 36;
      renderCatalog();
      $('#catalog-results').scrollTop = 0;
    });
  });

  workspace.setAttribute('aria-busy', 'false');
  render();
}

loadJson('charity.jsonld').then(pack => start(readGraph(pack))).catch(error => {
  $('#workspace').setAttribute('aria-busy', 'false');
  $('#graph-counts').textContent = 'Passages unavailable';
  const message = $('#load-error');
  message.textContent = 'The passage graph could not load. Refresh the page to try again.';
  message.hidden = false;
  console.error(error);
});
