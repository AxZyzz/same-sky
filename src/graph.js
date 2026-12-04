export function readGraph(pack) {
  const nodes = new Map(pack['@graph'].map(node => [node['@id'], node]));
  const resolve = ref => nodes.get(ref?.['@id']);
  const byType = type => [...nodes.values()].filter(node => node['@type'] === type);
  const corpora = byType('Corpus');
  const passages = byType('Passage').map(passage => ({
    ...passage,
    corpus: resolve(passage.corpus),
    receipts: passage.evidence.map(resolve).map(receipt => ({
      ...receipt,
      original: resolve(receipt.original),
      edition: resolve(receipt.edition)
    }))
  }));
  const passagesById = new Map(passages.map(passage => [passage['@id'], passage]));
  const comparisons = byType('Comparison').map(comparison => ({
    ...comparison,
    sides: comparison.observations.map(resolve).map(observation => ({
      ...observation,
      passage: passagesById.get(observation.subject['@id'])
    }))
  }));

  return { theme: byType('Theme')[0], corpora, passages, comparisons, editions: byType('Edition') };
}

export function visibleGraph(graph, corpusIds, kind) {
  const matching = graph.comparisons.filter(topic => kind === 'all' || topic.comparisonKind === kind);
  const eligiblePassages = new Set(matching.flatMap(topic => topic.sides.map(side => side.passage.slug)));

  return {
    passages: graph.passages.filter(passage => corpusIds.has(passage.corpus.slug) && eligiblePassages.has(passage.slug)),
    comparisons: matching.filter(topic => topic.sides.every(side => corpusIds.has(side.passage.corpus.slug)))
  };
}

export const searchKey = value => String(value ?? '').normalize('NFKD').toLowerCase()
  .replace(/\p{M}/gu, '').replace(/[ʻʿʾ’']/g, '').replace(/[–—]/g, '-');

export function matchesSearch(text, query) {
  const target = searchKey(text);
  return searchKey(query).trim().split(/\s+/).every(term => target.includes(term));
}
