"""Find the people, places and groups named across the three texts and link verses through them.

Everything here is derived from the verse text and the editorial lexicon in data/entity-seeds.json.
A link records the exact words that justify it, so every connection can be checked in the verse.
"""

from collections import Counter, defaultdict
from itertools import combinations
import json
import math
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
SEEDS = ROOT / 'data' / 'entity-seeds.json'

CAPITALIZED = re.compile(r"(?<![A-Za-z])([A-Z][a-z]+(?:['’][a-z]+)?)")
LOWERCASE = re.compile(r"(?<![A-Za-z])([a-z]+)")
PLAIN_WORD = re.compile(r"[A-Za-z]+(?:['’][A-Za-z]+)?")
SENTENCE_START = re.compile(r"(?:^|[.!?:;]['’”\"]?\s+|[‘“'\"]\s*)$")
POSSESSIVE = re.compile(r"['’]s$")
GROUP_ENDING = re.compile(r'(?:ites?|ians?|eans?|ines|ans|ees|ims)$')

PLACE_BEFORE = re.compile(r'(?:city|cities|land|lands|mount|mountain|valley|river|wilderness|plain|plains|hill|country|coasts?|'
                          r'borders?|gate|inhabitants|kingdom)\s+(?:of\s+)?(?:the\s+)?$', re.I)
PERSON_BEFORE = re.compile(r'(?:son|sons|daughter|wife|brother|brethren|servant|prophet|messenger|father|mother|priest|'
                           r'named|called|unto|said|saith|spake|answered|and)\s+(?:of\s+)?$', re.I)
PERSON_AFTER = re.compile(r'^\s*(?:said|spake|answered|begat|saith|replied|called|took|arose|went|came|sent|died|was |and his|'
                          r'his |her |the son|the daughter|son of|had |then |also said)', re.I)

# Words too common across the corpus to say anything on their own.
EXTRA_STOP = set('''
 a about above after against all also am an and any are as at be because been before being between both but by
 came can come could did do does done down each every for from go had has hath have he her him himself his how
 i if in into is it its made make may me more most my neither nor not now of off on one only or other our out over
 own said say saith shall she should so some such than that the thee their them then there these they thine this
 those thou thus thy to too unto up upon us was we were what when where which while who whom whose why will with
 without would ye yea yet you your
 lord god allah people man men day days thing things according saying spake spoken word words
'''.split())


def load_seeds():
    return json.loads(SEEDS.read_text(encoding='utf-8'))


def stem(word):
    word = POSSESSIVE.sub('', word.lower().replace('’', "'"))
    for suffix in ('ings', 'ing', 'eth', 'ed', 'es', 's'):
        if word.endswith(suffix) and len(word) - len(suffix) >= 4:
            return word[:-len(suffix)]
    return word


def slugify(value):
    return re.sub(r'[^a-z0-9]+', '-', value.lower()).strip('-')


class Entities:
    """Entity table plus, for every verse, which entities it mentions and the words that show it."""

    def __init__(self, records, seeds=None):
        self.seeds = seeds or load_seeds()
        self.records = records
        self.entities = {}
        self.mentions = defaultdict(dict)  # verse number -> {entity id: (surface, start, end)}
        self._detect()

    def canonical(self, surface):
        return self.seeds['aliases'].get(surface, surface)

    def _candidate_names(self):
        deny = set(self.seeds['deny'])
        include = set(self.seeds['include'])
        capital, middle, lower = Counter(), Counter(), Counter()
        worlds = defaultdict(Counter)
        for row in self.records:
            if row.needs_review:
                continue
            for match in LOWERCASE.finditer(row.text):
                lower[match.group(1)] += 1
            for match in CAPITALIZED.finditer(row.text):
                word = POSSESSIVE.sub('', match.group(1))
                capital[word] += 1
                if not SENTENCE_START.search(row.text[:match.start()]):
                    middle[word] += 1
                    worlds[word][row.corpus] += 1
        names = set()
        for word, count in middle.items():
            if word in deny or len(word) < 3 and word not in include:
                continue
            lowered = lower.get(word.lower(), 0)
            only_quran = set(worlds[word]) == {'q'}
            if (count >= (3 if only_quran else 2) and lowered <= 0.12 * (capital[word] + lowered)) or word in include:
                names.add(word)
        names.update(word for word in include if capital.get(word))
        names.update(word for word in self.seeds['aliases'] if capital.get(word) and word not in deny)
        return names

    def _detect(self):
        names = self._candidate_names()
        pattern = re.compile(r"(?<![A-Za-z-])(" + '|'.join(re.escape(n) for n in sorted(names, key=len, reverse=True)) +
                             r")(?:['’]s)?(?![A-Za-z]|-[A-Za-z])")
        place_votes, person_votes = Counter(), Counter()
        surfaces = defaultdict(Counter)
        for row in self.records:
            if row.needs_review:
                continue
            for match in pattern.finditer(row.text):
                surface = match.group(1)
                identifier = self.canonical(surface)
                before = row.text[max(0, match.start() - 40):match.start()]
                after = row.text[match.end():match.end() + 30]
                if PLACE_BEFORE.search(before):
                    place_votes[identifier] += 3
                if PERSON_BEFORE.search(before):
                    person_votes[identifier] += 1
                if PERSON_AFTER.search(after):
                    person_votes[identifier] += 1
                self.mentions[row.number].setdefault(identifier, (match.group(1), match.start(1), match.end(1)))
                surfaces[identifier][surface] += 1

        total = Counter()
        by_world = defaultdict(lambda: defaultdict(list))
        for number, found in self.mentions.items():
            world = self.records[number].corpus
            for identifier in found:
                by_world[identifier][world].append(number)
                total[identifier] += 1
        places, divine = set(self.seeds['places']), set(self.seeds['divine'])
        tribes = set(self.seeds['tribes'])
        concepts, titles = set(self.seeds['concepts']), set(self.seeds['titles'])
        ambiguous = set(self.seeds['ambiguous'])
        for identifier, count in total.items():
            if identifier in divine:
                kind, basis = 'Divine name', 'lexicon'
            elif identifier in titles:
                kind, basis = 'Title', 'lexicon'
            elif identifier in concepts:
                kind, basis = 'Concept', 'lexicon'
            elif identifier in tribes:
                kind, basis = 'Tribe or person', 'lexicon'
            elif identifier in places:
                kind, basis = 'Place', 'lexicon'
            elif GROUP_ENDING.search(identifier) and identifier not in ('Satan', 'Jordan', 'Canaan', 'Sheban', 'Nazarite', 'Bethlehemjudah'):
                kind, basis = 'Group', 'spelling'
            elif identifier in ('Jews', 'Gentiles', 'Pharisees', 'Sadducees', 'Greeks', 'Arabs', 'Hebrews', 'Levites', 'Muslims'):
                kind, basis = 'Group', 'lexicon'
            elif place_votes[identifier] >= 6 and place_votes[identifier] > person_votes[identifier]:
                kind, basis = 'Place', 'context'
            elif person_votes[identifier] >= 3 and person_votes[identifier] >= 2 * place_votes[identifier]:
                kind, basis = 'Person', 'context'
            else:
                kind, basis = 'Name', 'unclassified'
            ids = {world: sorted(by_world[identifier][world]) for world in ('ot', 'nt', 'q')}
            aliases = sorted(surface for surface in surfaces[identifier] if surface != identifier)
            self.entities[identifier] = {
                'id': slugify(identifier), 'name': identifier, 'type': kind, 'typeBasis': basis,
                'aliases': aliases, 'ambiguous': identifier in ambiguous,
                'counts': {world: len(numbers) for world, numbers in ids.items()}, 'verses': ids,
                'mentionCount': count}

    # ---- graph -------------------------------------------------------------------------------

    def cooccurrence(self, minimum=3):
        """Entities named in the same verse. Divine names are left out of the pairs."""
        pairs = Counter()
        pair_worlds = defaultdict(set)
        skip = {name for name, entity in self.entities.items() if entity['type'] == 'Divine name'}
        for number, found in self.mentions.items():
            names = sorted(name for name in found if name not in skip)
            if len(names) > 12:
                continue  # Genealogies and census lists would link everyone to everyone.
            for left, right in combinations(names, 2):
                pairs[(left, right)] += 1
                pair_worlds[(left, right)].add(self.records[number].corpus)
        return [{'source': self.entities[left]['id'], 'target': self.entities[right]['id'],
                 'weight': count, 'worlds': sorted(pair_worlds[(left, right)])}
                for (left, right), count in pairs.most_common() if count >= minimum]

    def related(self, graph, limit=12):
        by_id = {entity['id']: name for name, entity in self.entities.items()}
        related = defaultdict(list)
        for link in graph:
            related[link['source']].append([link['target'], link['weight']])
            related[link['target']].append([link['source'], link['weight']])
        return {identifier: sorted(items, key=lambda item: -item[1])[:limit] for identifier, items in related.items()
                if identifier in by_id}

    # ---- verse pairs ---------------------------------------------------------------------------

    def vocabulary(self):
        """Stemmed content words per verse, with their position so the exact words can be quoted."""
        names = {stem(name) for name in self.entities} | {stem(alias) for entity in self.entities.values() for alias in entity['aliases']}
        words = {}
        frequency = Counter()
        for row in self.records:
            if row.needs_review:
                continue
            found = {}
            for match in PLAIN_WORD.finditer(row.text):
                token = match.group().lower().replace('’', "'")
                if token in EXTRA_STOP or len(token) < 4 or stem(token) in names:
                    continue
                found.setdefault(stem(token), (match.start(), match.end()))
            words[row.number] = found
            frequency.update(found.keys())
        return words, frequency

    def cross_links(self, per_verse=25, rare_limit=120, entity_limit=1500, vocabulary_floor=13.0):
        """Link verses of different texts that share names or distinctive vocabulary."""
        count = sum(1 for row in self.records if not row.needs_review)
        words, frequency = self.vocabulary()
        world_of = {row.number: row.corpus for row in self.records}

        entity_posting = {}
        for name, entity in self.entities.items():
            if entity['type'] == 'Divine name' or entity['mentionCount'] > entity_limit:
                continue
            entity_posting[name] = {world: numbers for world, numbers in entity['verses'].items() if numbers}
        word_posting = defaultdict(lambda: defaultdict(list))
        for number, found in words.items():
            for token in found:
                if 2 <= frequency[token] <= rare_limit:
                    word_posting[token][world_of[number]].append(number)

        score = defaultdict(float)
        shared_names = defaultdict(list)
        shared_words = defaultdict(list)
        for name, posting in entity_posting.items():
            weight = 2 * math.log(count / sum(len(v) for v in posting.values()))
            if self.entities[name]['ambiguous']:
                weight *= 0.5
            for first, second in combinations(sorted(posting), 2):
                for left in posting[first]:
                    for right in posting[second]:
                        pair = (left, right)
                        score[pair] += weight
                        shared_names[pair].append(name)
        for token, posting in word_posting.items():
            weight = math.log(count / frequency[token])
            for first, second in combinations(sorted(posting), 2):
                for left in posting[first]:
                    for right in posting[second]:
                        pair = (left, right)
                        score[pair] += weight
                        shared_words[pair].append(token)

        def acceptable(pair):
            names, tokens = shared_names.get(pair, []), shared_words.get(pair, [])
            return (len(names) >= 2 or (len(names) == 1 and len(tokens) >= 1) or len(tokens) >= 3 or
                    (len(tokens) == 2 and score[pair] >= vocabulary_floor))

        ranked = defaultdict(list)
        for pair, value in score.items():
            if acceptable(pair):
                ranked[pair[0]].append((value, pair))
                ranked[pair[1]].append((value, pair))
        chosen = set()
        for number, items in ranked.items():
            for _, pair in sorted(items, reverse=True)[:per_verse]:
                chosen.add(pair)

        links = []
        for left, right in sorted(chosen):
            names, tokens = shared_names.get((left, right), []), shared_words.get((left, right), [])
            left_row, right_row = self.records[left], self.records[right]
            if names:
                best = max(names, key=lambda name: -len(self.entities[name]['verses']['ot']) -
                           len(self.entities[name]['verses']['nt']) - len(self.entities[name]['verses']['q']))
                left_quote = left_row.text[self.mentions[left][best][1]:self.mentions[left][best][2]]
                right_quote = right_row.text[self.mentions[right][best][1]:self.mentions[right][best][2]]
                extra = ''
                if tokens:
                    spans = sorted((words[left][token][0], words[left][token][1]) for token in set(tokens))[:4]
                    extra = ' They also share the words ' + ', '.join(left_row.text[a:b] for a, b in spans) + '.'
                reason = f'Both passages name {self._join(sorted(set(names)))}.{extra}'
                kind = 'shared_entity'
            else:
                best = max(tokens, key=lambda token: -frequency[token])
                start_left, end_left = words[left][best]
                start_right, end_right = words[right][best]
                left_quote, right_quote = left_row.text[start_left:end_left], right_row.text[start_right:end_right]
                spans = sorted((words[left][token][0], words[left][token][1]) for token in set(tokens))[:5]
                reason = 'Both passages use the distinctive words ' + ', '.join(left_row.text[a:b] for a, b in spans) + '.'
                kind = 'shared_vocabulary'
            links.append((left, right, kind, reason, left_quote, right_quote, round(score[(left, right)], 2)))
        return links

    @staticmethod
    def _join(items):
        return items[0] if len(items) == 1 else ', '.join(items[:-1]) + ' and ' + items[-1]
