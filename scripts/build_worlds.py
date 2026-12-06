"""Import the three supplied PDFs and build the Markdown and browser graphs."""

import argparse
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from hashlib import sha256
from itertools import combinations, product
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import unicodedata
from zipfile import ZIP_DEFLATED, ZipFile

import crossrefs
from connections import Entities
import meaning


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'public' / 'data' / 'worlds'
VAULT = ROOT / 'vault'
WORLDS = {
    'ot': {'name': 'Old Testament', 'edition': 'King James Version', 'file': 'KJVold.pdf', 'color': '#ffba6b'},
    'nt': {'name': 'New Testament', 'edition': 'King James Version', 'file': 'KJVnew.pdf', 'color': '#a2adff'},
    'q': {'name': 'Qur’an', 'edition': 'English translation by Marmaduke Pickthall (1930)', 'file': 'quran-pickthall.json',
          'color': '#63e6c9', 'text': True},
}
RELATIONS = {
    'quotation': 'Quotation', 'shared_event': 'Shared event', 'shared_teaching': 'Shared teaching',
    'contrast': 'Difference', 'explicit_reference': 'Explicit reference',
    'related_passage': 'Related passage', 'shared_wording': 'Shared wording',
    'shared_entity': 'Shared name', 'shared_vocabulary': 'Shared distinctive words',
    'cross_reference': 'Cross-reference', 'similar_meaning': 'Similar meaning',
}
# Bulk links: found by the program or imported from a reference set, not written by hand for this atlas.
AUTOMATIC = {'shared_wording', 'shared_entity', 'shared_vocabulary', 'cross_reference', 'similar_meaning'}
WORD = re.compile(r"[A-Za-z]+(?:[’'][A-Za-z]+)?|[0-9]+")
SENTENCE = re.compile(r'[^.!?]+(?:[.!?]+|$)')
WINDOW = 8
MAX_REPETITIONS = 16
STOP_WORDS = set('a an and are as at be been before but by can did do doth for from had has hath '
                 'have he her here him his how i if in into is it its me my no nor not of on or '
                 'our out shall she should so than that the thee their them then there these they '
                 'thine this those thou through thy till to unto up us upon was we were what when '
                 'where which who will with would ye you your said say saith lord god all one also '
                 'things any many other very even again concerning'.split())


def slug(value):
    ascii_value = unicodedata.normalize('NFKD', value).encode('ascii', 'ignore').decode('ascii')
    return re.sub(r'[^a-z0-9]+', '-', ascii_value.lower()).strip('-')


def key_text(value):
    return re.sub(r'\s+', ' ', value).strip()


def dump_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + '.tmp')
    temp.write_text(json.dumps(value, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
    temp.replace(path)


@dataclass
class Verse:
    number: int
    corpus: str
    book: str
    chapter: int
    verse: int
    text: str
    pages: list
    needs_review: bool = False
    flags: list = field(default_factory=list)
    aliases: list = field(default_factory=list)
    matches: list = field(default_factory=list)
    words: list = field(default_factory=list)
    offsets: list = field(default_factory=list)
    edges: list = field(default_factory=list)
    entities: list = field(default_factory=list)
    before: int | None = None
    after: int | None = None

    @property
    def ref(self):
        return f'{self.book if self.corpus != "q" else "Qur’an"} {self.chapter}:{self.verse}'

    @property
    def book_id(self):
        return f'{self.corpus}-{self.chapter if self.corpus == "q" else slug(self.book)}'

    @property
    def note(self):
        folder = {'ot': 'Old Testament', 'nt': 'New Testament', 'q': 'Quran'}[self.corpus]
        title = f'Quran {self.chapter:03d}.{self.verse:03d}' if self.corpus == 'q' else f'{self.book} {self.chapter:03d}.{self.verse:03d}'
        return f'{folder}/{self.book_id}/{title}'

    @property
    def stable_id(self):
        return f'{self.book_id}:{self.chapter}:{self.verse}'

    def source(self):
        return WORLDS[self.corpus]['file']

    def citation(self):
        if self.corpus == 'q':
            return 'Pickthall translation, text from Tanzil'
        return f'{self.source()}, PDF page {", ".join(map(str, self.pages))}'

    @property
    def has_pages(self):
        return bool(self.pages)


@dataclass
class Edge:
    left: Verse
    right: Verse
    kind: str
    reason: str
    left_quote: str
    right_quote: str

    @property
    def scope(self):
        return 'within' if self.left.corpus == self.right.corpus else 'cross'

    def oriented(self, verse):
        if verse is self.left:
            return self.right, self.left_quote, self.right_quote
        return self.left, self.right_quote, self.left_quote

    def payload(self, verse):
        other, current_quote, other_quote = self.oriented(verse)
        return [other.number, self.kind, self.reason, current_quote, other_quote]


def tokenize(verse):
    spans = list(WORD.finditer(verse.text))
    verse.words = [match.group().lower().replace('’', "'") for match in spans]
    verse.offsets = [match.span() for match in spans]


def source_path(directory, spec):
    return ROOT / 'data' / 'external' / spec['file'] if spec.get('text') else directory / spec['file']


def source_digest(path):
    digest = sha256()
    with path.open('rb') as file:
        for part in iter(lambda: file.read(1024 * 1024), b''):
            digest.update(part)
    return digest.hexdigest()


def import_books(directory):
    combined = []
    audits = []
    for script in ('ingest_kjv.py', 'ingest_quran.py'):
        command = [sys.executable, str(ROOT / 'scripts' / script), str(directory)]
        result = subprocess.run(command, check=True, capture_output=True, encoding='utf-8')
        data = json.loads(result.stdout)
        combined.extend(data['verses'])
        audit = data.get('audits', [])
        audits.extend(audit if isinstance(audit, list) else [audit])
    seen = set()
    records = []
    last_book = {}
    for number, row in enumerate(combined):
        raw_flags = row.get('flags') or []
        flags = [str(value) for value in (raw_flags if isinstance(raw_flags, list) else [raw_flags])]
        record = Verse(number, row['corpus'], row['book'], int(row['chapter']), int(row['verse']),
                       key_text(row['text']), sorted({int(n) for n in row.get('pages', [])}),
                       bool(row.get('needs_review') or row.get('review_required') or flags), flags)
        assert record.text and (record.pages or record.corpus == 'q') and record.corpus in WORLDS, f'Incomplete verse at {number}'
        assert record.stable_id not in seen, f'Duplicate verse {record.stable_id}'
        seen.add(record.stable_id)
        previous = last_book.get(record.book_id)
        if previous is not None:
            record.before = previous.number
            previous.after = record.number
        last_book[record.book_id] = record
        tokenize(record)
        records.append(record)
    return records, audits


def add_topics(records, definitions):
    patterns = []
    for topic in definitions:
        flags = 0 if topic.get('caseSensitive') else re.IGNORECASE
        choices = sorted(topic['terms'], key=len, reverse=True)
        pattern = re.compile(r'(?<![A-Za-z])(?:' + '|'.join(re.escape(term) for term in choices) + r')(?![A-Za-z])', flags)
        patterns.append((topic, pattern))
    for verse in records:
        if verse.needs_review:
            continue
        for topic, pattern in patterns:
            match = pattern.search(verse.text)
            if match and not any(exclusion.casefold() in verse.text.casefold() for exclusion in topic.get('exclude', [])):
                verse.matches.append([topic['id'], match.group()])


def phrase_index(records):
    index = {}
    for row in records:
        if row.needs_review or len(row.words) < WINDOW:
            continue
        for start in range(len(row.words) - WINDOW + 1):
            words = row.words[start:start + WINDOW]
            if len(set(words).difference(STOP_WORDS)) < 4:
                continue
            fingerprint = hash(tuple(words))
            entry = index.get(fingerprint)
            if entry is None:
                index[fingerprint] = [(row.number, start)]
            elif 0 < len(entry) < MAX_REPETITIONS:
                if entry[-1][0] != row.number:
                    entry.append((row.number, start))
            elif len(entry) == MAX_REPETITIONS:
                index[fingerprint] = []
    return index


def match_phrase(left, right, lpos, rpos):
    if left.words[lpos:lpos + WINDOW] != right.words[rpos:rpos + WINDOW]:
        return None
    end_left, end_right = lpos + WINDOW, rpos + WINDOW
    while lpos and rpos and end_left - lpos < 17 and left.words[lpos - 1] == right.words[rpos - 1]:
        lpos -= 1
        rpos -= 1
    while end_left < len(left.words) and end_right < len(right.words) and end_left - lpos < 17:
        if left.words[end_left] != right.words[end_right]:
            break
        end_left += 1
        end_right += 1
    left_quote = left.text[left.offsets[lpos][0]:left.offsets[end_left - 1][1]]
    right_quote = right.text[right.offsets[rpos][0]:right.offsets[end_right - 1][1]]
    return end_left - lpos, left_quote, right_quote


def collect_wording_matches(records, pairs, best):
    for (left_id, left_offset), (right_id, right_offset) in pairs:
        if left_id == right_id:
            continue
        if left_id > right_id:
            left_id, right_id, left_offset, right_offset = right_id, left_id, right_offset, left_offset
        matched = match_phrase(records[left_id], records[right_id], left_offset, right_offset)
        pair = left_id, right_id
        if matched and (pair not in best or matched[0] > best[pair][0]):
            best[pair] = matched


def lookup_citation(cite, lookup):
    corpus, chapter, number = cite['corpus'], int(cite['chapter']), int(cite['verse'])
    book = '' if corpus == 'q' else slug(cite['book'])
    return lookup.get((corpus, book, chapter, number))


def curated_edges(records):
    definitions = json.loads((ROOT / 'data' / 'curated-links.json').read_text(encoding='utf-8'))
    lookup = {(r.corpus, '' if r.corpus == 'q' else slug(r.book), r.chapter, r.verse): r for r in records}
    verified, pending = [], []
    for item in definitions:
        try:
            left = lookup_citation(item['from'], lookup)
            right = lookup_citation(item['to'], lookup)
        except KeyError:
            left = right = None
        left_quote, right_quote = key_text(item['fromQuote']), key_text(item['toQuote'])
        valid = left and right and left is not right and left_quote and right_quote and item['kind'] in RELATIONS
        valid = valid and left_quote in left.text and right_quote in right.text
        for side, row in (('from', left), ('to', right)):
            if valid and row.corpus != 'q':
                valid = item.get(f'{side}Page') in row.pages
        if not valid:
            pending.append({'status': 'pending', 'basis': 'requires exact source match', **item})
            continue
        verified.append(Edge(left, right, item['kind'], item['reason'], left_quote, right_quote))
    return verified, pending


def connect(records, curated):
    by_world = {world: [row for row in records if row.corpus == world] for world in WORLDS}
    best = {}
    indexes = {}
    for world, world_records in by_world.items():
        index = phrase_index(world_records)
        inside = (pair for items in index.values() if len(items) >= 2 for pair in combinations(items, 2))
        collect_wording_matches(records, inside, best)
        indexes[world] = index
        print(f'{WORLDS[world]["name"]}: scanned {len(world_records):,} verses for internal links.', flush=True)
    for first, second in combinations(WORLDS, 2):
        left_index, right_index = indexes[first], indexes[second]
        between = (pair for key, items in right_index.items() if items and key in left_index
                   for pair in product(left_index[key], items))
        collect_wording_matches(records, between, best)

    by_pair = {tuple(sorted((edge.left.number, edge.right.number))): edge for edge in curated}
    for (left, right), (count, left_quote, right_quote) in sorted(best.items()):
        by_pair.setdefault((left, right), Edge(records[left], records[right], 'shared_wording',
                            f'These verses contain the same sequence of {count} English words. Open the two passages to compare their context.',
                            left_quote, right_quote))
    for edge in by_pair.values():
        assert edge.left_quote in edge.left.text and edge.right_quote in edge.right.text
        edge.left.edges.append(edge)
        edge.right.edges.append(edge)
    return list(by_pair.values())


def entity_edges(records, entities, edges):
    """Add cross-text links that rest on a shared name or on distinctive shared vocabulary."""
    known = {tuple(sorted((edge.left.number, edge.right.number))) for edge in edges}
    added = []
    for left, right, kind, reason, left_quote, right_quote, _ in entities.cross_links():
        if (left, right) in known:
            continue
        edge = Edge(records[left], records[right], kind, reason, left_quote, right_quote)
        assert left_quote in edge.left.text and right_quote in edge.right.text
        edge.left.edges.append(edge)
        edge.right.edges.append(edge)
        added.append(edge)
    return added


def attach(records, edges, pairs, kind, reason):
    """Add one edge per (left, right, score) pair unless the two verses are already linked."""
    known = {tuple(sorted((edge.left.number, edge.right.number))) for edge in edges}
    added = []
    for left, right, score in pairs:
        if (left, right) in known:
            continue
        edge = Edge(records[left], records[right], kind, reason(score), '', '')
        edge.left.edges.append(edge)
        edge.right.edges.append(edge)
        added.append(edge)
    return added


def reference_edges(records, edges):
    pairs, skipped = crossrefs.load(records)
    print(f'OpenBible.info: {len(pairs):,} cross-references kept ({skipped} could not be matched).', flush=True)
    return attach(records, edges, pairs, 'cross_reference',
                  lambda votes: f'Listed as a cross-reference by OpenBible.info, supported by {votes} user votes.')


def meaning_edges(records, edges):
    vectors = meaning.embeddings(records)
    pairs = meaning.meaning_links(records, vectors)
    print(f'Meaning model: {len(pairs):,} close pairs.', flush=True)
    return attach(records, edges, pairs, 'similar_meaning',
                  lambda value: f'An automatic sentence-meaning model scores these passages {value:.2f} similar (1.00 is identical). '
                                'Read both passages before relying on the link.')


def wikilink(verse):
    return f'[[{verse.note}|{verse.ref}]]'


def verse_markdown(verse, records, topics, entities):
    metadata = {'id': verse.stable_id, 'aliases': [verse.ref], 'world': WORLDS[verse.corpus]['name'],
                'source': verse.citation(), 'pages': verse.pages, 'needs_review': verse.needs_review}
    lines = ['---', json.dumps(metadata, ensure_ascii=False), '---', '', f'# {verse.ref}', '', verse.text,
             '', f'Source · {verse.citation()}.']
    if verse.needs_review:
        lines.extend(['', '> Verify this OCR text against the PDF before citing it.'])
    if verse.matches:
        lines.extend(['', '## Topics', ''])
        lines.extend(f'- [[Topics/{identifier}|{topics[identifier]["name"]}]] · “{proof}”' for identifier, proof in verse.matches)
    if verse.entities:
        lines.extend(['', '## People, places and groups', ''])
        lines.extend(f'- [[Entities/{entities[name]["id"]}|{name}]] · {entities[name]["type"]}' for name in verse.entities)
    lines.extend(['', '## In the same text', ''])
    if verse.before is not None:
        lines.append(f'- Previous verse · {wikilink(records[verse.before])}')
    if verse.after is not None:
        lines.append(f'- Next verse · {wikilink(records[verse.after])}')
    for scope, title in (('within', 'Internal connections'), ('cross', 'Connections across texts')):
        edges = [edge for edge in verse.edges if edge.scope == scope]
        if not edges:
            continue
        lines.extend(['', f'## {title}', ''])
        for edge in edges:
            other, from_quote, to_quote = edge.oriented(verse)
            quotes = f' “{from_quote}” ↔ “{to_quote}”' if from_quote else ''
            lines.append(f'- {wikilink(other)} · **{RELATIONS[edge.kind]}**. {edge.reason}{quotes} '
                         f'({other.citation()}).')
    return '\n'.join(lines) + '\n'


def write_vault(records, topics, manifest, pending, entities, related):
    archive_path = OUTPUT / 'scripture-worlds.zip'
    archive_path.parent.mkdir(parents=True, exist_ok=True)
    temp = archive_path.with_suffix('.tmp')

    with ZipFile(temp, 'w', ZIP_DEFLATED, compresslevel=5) as archive:
        def note(path, text):
            local_path = VAULT / path
            local_path.parent.mkdir(parents=True, exist_ok=True)
            local_path.write_text(text, encoding='utf-8')
            archive.writestr(path, text)

        note('Start here.md', '# Scripture Atlas\n\n' + '\n'.join(
            f'- [[{world["folder"]}/Index|{world["name"]}]] · {world["verseCount"]:,} verses'
            for world in manifest['worlds']) + '\n- [[Topics/Index|Connection center]]\n- [[Entities/Index|People, places and groups]]\n')
        for world in manifest['worlds']:
            note(f'{world["folder"]}/Index.md', f'# {world["name"]}\n\n' + '\n'.join(
                f'- [[{world["folder"]}/{book["id"]}/Index|{book["name"]}]]' for book in world['books']) + '\n')
        entity_lines = ['# People, places and groups', '',
                        'Names found in the texts, grouped by spelling variants. Open one to read every verse that names it.', '']
        for name, entity in sorted(entities.entities.items(), key=lambda item: -item[1]['mentionCount']):
            counts = entity['counts']
            entity_lines.append(f'- [[Entities/{entity["id"]}|{name}]] · {entity["type"]} · OT {counts["ot"]} · NT {counts["nt"]} · Qur’an {counts["q"]}')
            page = [f'# {name}', '', f'{entity["type"]} · found by {entity["typeBasis"]}.']
            if entity['aliases']:
                page.append('Also written: ' + ', '.join(entity['aliases']) + '.')
            if entity['ambiguous']:
                page.append('> Several people share this name. Read each verse before treating two mentions as the same person.')
            page.append('')
            for world in manifest['worlds']:
                numbers = entity['verses'][world['id']]
                if numbers:
                    page.extend([f'## {world["name"]} · {len(numbers)} verses', ''])
                    page.extend(f'- {wikilink(records[number])}' for number in numbers)
                    page.append('')
            if entity['id'] in related:
                names = {item['id']: key for key, item in entities.entities.items()}
                page.extend(['## Often named alongside', ''])
                page.extend(f'- [[Entities/{other}|{names[other]}]] · {weight} verses' for other, weight in related[entity['id']])
            note(f'Entities/{entity["id"]}.md', '\n'.join(page) + '\n')
        note('Entities/Index.md', '\n'.join(entity_lines) + '\n')
        topic_index = ['# Connection center', '']
        for topic in topics.values():
            topic_index.append(f'- [[Topics/{topic["id"]}|{topic["name"]}]]')
            passages = [records[number] for ids in topic['verses'].values() for number in ids]
            note(f'Topics/{topic["id"]}.md', f'# {topic["name"]}\n\n{topic["description"]}\n\n' + '\n'.join(
                f'- {wikilink(verse)} · “{next(proof for key, proof in verse.matches if key == topic["id"])}”'
                for verse in passages) + '\n')
        note('Topics/Index.md', '\n'.join(topic_index) + '\n')

        first_chapters = defaultdict(list)
        for verse in records:
            note(f'{verse.note}.md', verse_markdown(verse, records, topics, entities.entities))
            if not first_chapters[verse.book_id] or first_chapters[verse.book_id][-1].chapter != verse.chapter:
                first_chapters[verse.book_id].append(verse)
        for world in manifest['worlds']:
            for book in world['books']:
                note(f'{world["folder"]}/{book["id"]}/Index.md', f'# {book["name"]}\n\n' + '\n'.join(
                    f'- Chapter {verse.chapter} · {wikilink(verse)}' for verse in first_chapters[book['id']]) + '\n')

        review_lines = ['# Pending review', '', 'These proposed links need a verified match to both source pages.', '']
        for item in pending:
            endpoints = [item.get('from', {}), item.get('to', {})]
            references = [f'{p.get("book") or "Qur’an"} {p.get("chapter", "?")}:{p.get("verse", "?")}' for p in endpoints]
            review_lines.append(f'- {references[0]} ↔ {references[1]} · {item.get("reason", "Check source evidence.")}')
        review_lines.extend(['', '## Proposed identities', '',
                             'Later traditions equate these names. The texts do not, so they are not merged in the graph.', ''])
        review_lines.extend(f'- {" ↔ ".join(item["names"])} · {item["reason"]}' for item in entities.seeds['proposedIdentities'])
        note('Review/Pending.md', '\n'.join(review_lines) + '\n')

    temp.replace(archive_path)


# Rings of the universe view, strongest evidence first: curated, cross-reference, shared name, meaning, shared words.
KIND_GROUP = {'quotation': 0, 'explicit_reference': 0, 'shared_event': 0, 'shared_teaching': 0, 'contrast': 0,
              'related_passage': 0, 'cross_reference': 1, 'shared_entity': 2, 'similar_meaning': 3,
              'shared_wording': 4, 'shared_vocabulary': 4}


def atlas_pairs(edges):
    """How many connections run between every two books, by evidence group, for the 3D universe view."""
    pairs = defaultdict(lambda: [0] * 5)
    within = Counter()
    for edge in edges:
        left, right = edge.left.book_id, edge.right.book_id
        if left == right:
            within[left] += 1
            continue
        pairs[tuple(sorted((left, right)))][KIND_GROUP[edge.kind]] += 1
    rows = [[a, b, *counts] for (a, b), counts in sorted(pairs.items()) if sum(counts) >= 2]
    return {'groups': ['Curated parallels', 'Cross-references', 'Shared names', 'Similar meaning', 'Shared words'],
            'pairs': rows, 'within': dict(within)}


def browser_pack(records, edges, definitions, audits, directory, entities):
    books = defaultdict(list)
    for verse in records:
        books[verse.book_id].append(verse)
    topics = {topic['id']: {**{key: topic[key] for key in ('id', 'name', 'type', 'description')},
                           'verses': {world: [] for world in WORLDS}} for topic in definitions}
    for verse in records:
        for identifier, _ in verse.matches:
            topics[identifier]['verses'][verse.corpus].append(verse.number)

    exemplars = [edge for edge in edges if edge.kind not in AUTOMATIC]
    worlds = []
    for world, spec in WORLDS.items():
        world_verses = [verse for verse in records if verse.corpus == world]
        entries = []
        for book_id, verses in books.items():
            if verses[0].corpus != world:
                continue
            chapter_groups = defaultdict(list)
            for verse in verses:
                chapter_groups[verse.chapter].append(verse)
            chapters = []
            for chapter, group in chapter_groups.items():
                asset = f'books/{book_id}-{chapter}.json'
                dump_json(OUTPUT / asset, [
                    {'id': row.number, 'bookId': row.book_id, 'world': row.corpus, 'ref': row.ref, 'chapter': row.chapter,
                     'verse': row.verse, 'text': row.text, 'pages': row.pages, 'review': row.needs_review, 'flags': row.flags,
                     'topics': row.matches, 'entities': [entities.entities[name]['id'] for name in row.entities],
                     'links': [edge.payload(row) for edge in row.edges],
                     'before': row.before, 'after': row.after} for row in group])
                chapters.append({'number': chapter, 'start': group[0].number, 'end': group[-1].number, 'path': asset})
            entries.append({'id': book_id, 'name': verses[0].book, 'start': verses[0].number,
                            'end': verses[-1].number, 'chapters': chapters, 'verseCount': len(verses)})

        samples = [
            {'from': e.left.number, 'to': e.right.number, 'kind': e.kind, 'reason': e.reason,
             'refs': [e.left.ref, e.right.ref]}
            for e in exemplars if e.scope == 'within' and e.left.corpus == world]
        folder = {'ot': 'Old Testament', 'nt': 'New Testament', 'q': 'Quran'}[world]
        worlds.append({**spec, 'id': world, 'folder': folder, 'books': entries, 'verseCount': len(world_verses),
                       'wordCount': sum(len(row.words) for row in world_verses),
                       'sentenceCount': sum(sum(1 for match in SENTENCE.finditer(row.text) if WORD.search(match.group())) for row in world_verses),
                       'internalCount': sum(1 for edge in edges if edge.scope == 'within' and edge.left.corpus == world),
                       'reviewCount': sum(row.needs_review for row in world_verses), 'examples': samples[:12],
                       'digest': source_digest(source_path(directory, spec))})

    cross = [
        {'from': e.left.number, 'to': e.right.number, 'kind': e.kind, 'reason': e.reason,
         'refs': [e.left.ref, e.right.ref], 'worlds': [e.left.corpus, e.right.corpus]}
        for e in exemplars if e.scope == 'cross']
    kinds = Counter(edge.kind for edge in edges)
    graph = entities.cooccurrence()
    related = entities.related(graph)
    dump_json(OUTPUT / 'entities.json', [{key: value for key, value in entity.items()} for entity in entities.entities.values()])
    dump_json(OUTPUT / 'entity-graph.json', {
        'nodes': [{'id': e['id'], 'name': name, 'type': e['type'], 'counts': e['counts'], 'ambiguous': e['ambiguous']}
                  for name, e in entities.entities.items()],
        'links': graph, 'related': related})
    manifest = {'name': 'Scripture Atlas', 'worlds': worlds, 'topics': list(topics.values()), 'relations': RELATIONS,
                'attribution': [crossrefs.ATTRIBUTION],
                'entityCount': len(entities.entities), 'entityLinkCount': len(graph), 'linkKinds': dict(kinds),
                'verseCount': len(records), 'crossCount': sum(1 for e in edges if e.scope == 'cross'),
                'edgeCount': len(edges), 'quoteCount': len(exemplars), 'crossExamples': cross}
    dump_json(OUTPUT / 'index.json', manifest)
    dump_json(OUTPUT / 'atlas.json', atlas_pairs(edges))
    dump_json(OUTPUT / 'search.json', [[row.ref, row.corpus, row.book, row.text] for row in records])
    dump_json(ROOT / 'data' / 'import-audit.json', {'inputs': audits, 'coverage': [
        {key: world[key] for key in ('id', 'verseCount', 'wordCount', 'sentenceCount', 'reviewCount', 'internalCount', 'digest')}
        for world in worlds], 'crossConnections': manifest['crossCount'], 'verifiedCuratedLinks': len(exemplars)})
    return manifest, topics, related


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source_directory', nargs='?', default=ROOT.parent, type=Path)
    args = parser.parse_args()
    directory = args.source_directory.resolve()
    definitions = json.loads((ROOT / 'data' / 'topics.json').read_text(encoding='utf-8'))
    records, audits = import_books(directory)
    add_topics(records, definitions)
    curated, pending = curated_edges(records)
    edges = connect(records, curated)
    entities = Entities(records)
    for number, found in entities.mentions.items():
        records[number].entities = sorted(found, key=lambda name: -entities.entities[name]['mentionCount'])
    edges += entity_edges(records, entities, edges)
    edges += reference_edges(records, edges)
    edges += meaning_edges(records, edges)
    manifest, topics, related = browser_pack(records, edges, definitions, audits, directory, entities)
    write_vault(records, topics, manifest, pending, entities, related)
    sources = ROOT / 'public' / 'sources'
    sources.mkdir(parents=True, exist_ok=True)
    for spec in WORLDS.values():
        if not spec.get('text'):  # The KJV PDFs are public domain; the Qur'an text is already in the data pack.
            shutil.copyfile(source_path(directory, spec), sources / spec['file'])
    print(f'Wrote {len(records):,} verses, {len(edges):,} evidence-linked pairs, '
          f'{manifest["crossCount"]:,} cross-text pairs and {len(pending):,} proposed links for review.')


if __name__ == '__main__':
    main()
