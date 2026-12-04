import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const readJson = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
const [pack, catalog, pinned, ontology, queue] = await Promise.all([
  readJson('../public/data/charity.jsonld'),
  readJson('../public/data/editions.json'),
  readJson('../data/pinned-verses.json'),
  readJson('../public/data/ontology.json'),
  readJson('../review/pending.json')
]);
const graph = new Map(pack['@graph'].map(node => [node['@id'], node]));
const proofs = new Map(pinned.map(row => [`${row.receipt}:${row.number}`, row]));
const ofType = type => [...graph.values()].filter(node => node['@type'] === type);
const deref = (ref, type) => {
  const node = graph.get(ref?.['@id']);
  assert.equal(node?.['@type'], type, `Expected ${type} at ${ref?.['@id']}`);
  return node;
};
const validateUrl = ref => assert.equal(new URL(ref['@id']).protocol, 'https:');

assert.equal(graph.size, pack['@graph'].length, 'Duplicate graph identifiers');
assert.equal(new Set(catalog.entries.map(entry => entry.id)).size, catalog.entries.length, 'Duplicate catalog identifiers');
for (const node of graph.values()) {
  assert.ok(Object.hasOwn(ontology.classes, node['@type']), `Unknown graph class ${node['@type']}`);
  assert.notEqual(node.status, ontology.publication.inferredQueueStatus, 'Pending claims must stay outside the published graph');
  assert.notEqual(node.basis, 'inferred', 'Inferred claims must stay outside the published graph');
  if (node['@type'] === 'Evidence') continue;
  assert.ok(node.evidence.length > 0, `Missing evidence at ${node['@id']}`);
  node.evidence.forEach(receipt => deref(receipt, 'Evidence'));
}

let receiptCount = 0;
for (const receipt of ofType('Evidence')) {
  const edition = deref(receipt.edition, 'Edition');
  const passage = deref(receipt.passage, 'Passage');
  const original = deref(receipt.original, 'Evidence');
  assert.equal(original.passage['@id'], passage['@id']);
  assert.notEqual(deref(original.edition, 'Edition').language, 'en');
  assert.ok(edition.evidence.some(item => item['@id'] === receipt['@id']));
  if (receipt.verses.some(verse => verse.alignedFrom)) {
    assert.ok(edition.numberingSystem);
    validateUrl(edition.alignmentSource);
    assert.equal(receipt.reference, receipt.verses[0].reference);
  } else assert.equal(receipt.reference, passage.name);
  validateUrl(receipt.source);
  validateUrl(edition.licenseSource);
  assert.equal(receipt.verses.length, passage.end - passage.start + 1);
  receipt.verses.forEach((verse, index) => {
    assert.equal(verse.alignedFrom ?? verse.number, passage.start + index);
    validateUrl(verse.source);
    const proof = proofs.get(`${receipt.slug}:${verse.number}`);
    assert.equal(verse.reference, proof?.reference, `Unpinned evidence at ${receipt.slug}`);
    assert.equal(verse.source['@id'], proof.source);
    assert.equal(createHash('sha256').update(verse.text).digest('hex'), proof.digest);
    receiptCount += 1;
  });
}
assert.equal(receiptCount, proofs.size, 'Pinned and published verses differ');

for (const observation of ofType('Observation')) {
  const passage = deref(observation.subject, 'Passage');
  const comparison = deref(observation.object, 'Comparison');
  const predicate = ontology.predicates[observation.predicate];
  assert.ok(predicate?.subject.includes(passage['@type']) && predicate.object.includes(comparison['@type']));
  assert.equal(observation.status, ontology.publication.status);
  assert.equal(observation.basis, ontology.publication.basis);
  assert.ok(observation.supportedVerses.length);
  assert.ok(comparison.observations.some(ref => ref['@id'] === observation['@id']));
  observation.evidence.forEach(ref => {
    const receipt = deref(ref, 'Evidence');
    assert.equal(receipt.passage['@id'], passage['@id']);
    assert.ok(observation.supportedVerses.every(number => receipt.verses.some(verse => (verse.alignedFrom ?? verse.number) === number)));
  });
}

for (const comparison of ofType('Comparison')) {
  assert.ok(ontology.comparisonKinds.includes(comparison.comparisonKind));
  const sides = comparison.observations.map(ref => deref(ref, 'Observation'));
  assert.equal(sides.length, 2);
  const sourceRegions = new Set(sides.map(side => deref(side.subject, 'Passage').corpus['@id']));
  assert.equal(sourceRegions.size, 2, `Comparison must cross two source regions: ${comparison.slug}`);
  assert.ok(sides.every(side => side.evidence.every(ref => comparison.evidence.some(item => item['@id'] === ref['@id']))));
}

for (const entry of catalog.entries) {
  validateUrl({ '@id': entry.url });
  if (entry.edition) deref({ '@id': `urn:scripture-atlas:edition:${entry.edition}` }, 'Edition');
}
assert.ok(ofType('Edition').every(edition => catalog.entries.some(entry => entry.edition === edition.slug)));
for (const candidate of queue) {
  assert.ok(Object.hasOwn(ontology.predicates, candidate.predicate));
  assert.equal(candidate.status, ontology.publication.inferredQueueStatus);
  assert.equal(candidate.basis, 'inferred');
  assert.ok(candidate.relatedPassages.length >= 2);
  candidate.relatedPassages.forEach(item => validateUrl({ '@id': item.url }));
  assert.ok(![...graph.values()].some(node => node.slug === candidate.id));
}

console.log(`Verified ${ofType('Comparison').length} comparisons, ${ofType('Observation').length} source claims, ${receiptCount} exact verse excerpts, and ${catalog.entries.length} catalog records.`);
