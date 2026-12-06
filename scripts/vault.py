"""Write the Scripture Atlas as an Obsidian folder: hub, text, book, chapter, verse, name and topic notes.

Every note has YAML frontmatter and a unique file name, so wikilinks resolve by name wherever the folder sits
in a vault. Structure (each arrow is a link, and every verse also links to all of its connections):

    corpus -> book -> chapter -> verse          verse <-> verse (prev/next and every connection)
    name / topic -> verses that mention it      verse -> names, topics
"""

from collections import Counter, defaultdict
from datetime import date
import json
import re
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

# Rings of evidence, strongest first. The universe view and these notes group connections the same way.
GROUPS = ['Curated parallels', 'Cross-references', 'Shared names', 'Similar meaning', 'Shared words']
KIND_GROUP = {'quotation': 0, 'explicit_reference': 0, 'shared_event': 0, 'shared_teaching': 0, 'contrast': 0,
              'related_passage': 0, 'cross_reference': 1, 'shared_entity': 2, 'similar_meaning': 3,
              'shared_wording': 4, 'shared_vocabulary': 4}
CORPUS = {
    'ot': {'folder': 'Old Testament', 'note': 'Old Testament (KJV)', 'tag': 'scripture/old-testament', 'label': 'Old Testament'},
    'nt': {'folder': 'New Testament', 'note': 'New Testament (KJV)', 'tag': 'scripture/new-testament', 'label': 'New Testament'},
    'q': {'folder': 'Quran', 'note': 'Quran (Pickthall)', 'tag': 'scripture/quran', 'label': 'Qur’an'},
}
NAMES_INDEX = 'Scripture names — Index'
TOPICS_INDEX = 'Scripture topics — Index'
REVIEW_NOTE = 'Scripture review — Pending'
HUB = 'Scripture Atlas'
UNSAFE = re.compile(r'[\\/:*?"<>|#^\[\]]')
IGNORED_DIRS = ('node_modules', '.git', '.obsidian', '.claude', '.trash', 'dist', 'build', '.next')


def safe(name):
    return UNSAFE.sub('', name).strip()


def link(title, label=None):
    return f'[[{title}|{label}]]' if label and label != title else f'[[{title}]]'


def frontmatter(**fields):
    lines = ['---']
    for key, value in fields.items():
        if isinstance(value, (list, tuple)):
            lines.append(f'{key}: [' + ', '.join(json.dumps(item, ensure_ascii=False) for item in value) + ']')
        elif isinstance(value, bool):
            lines.append(f'{key}: {str(value).lower()}')
        elif isinstance(value, (int, float)):
            lines.append(f'{key}: {value}')
        else:
            lines.append(f'{key}: {json.dumps(value, ensure_ascii=False)}')
    lines.append('---')
    return '\n'.join(lines)


class Titles:
    """File names, unique across the whole vault, for every kind of note."""

    def verse(self, v):
        return f'Quran {v.chapter:03d}.{v.verse:03d}' if v.corpus == 'q' else f'{v.book} {v.chapter:03d}.{v.verse:03d}'

    def chapter(self, v):
        return f'Quran Surah {v.chapter:03d} {safe(v.book)}' if v.corpus == 'q' else f'{v.book} {v.chapter}'

    def book(self, v):
        return f'Quran Surah {v.chapter:03d} {safe(v.book)}' if v.corpus == 'q' else f'{v.book} (book)'

    def entity(self, name):
        return f'Scripture name — {safe(name)}'

    def topic(self, name):
        return f'Scripture topic — {safe(name)}'


def vault_root(folder):
    for parent in [folder, *folder.parents]:
        if (parent / '.obsidian').is_dir():
            return parent
    return None


def existing_names(root, folder):
    """File names already used elsewhere in the vault, to be sure none of ours shadows one of them."""
    found = set()
    if root is None:
        return found
    for path in root.rglob('*.md'):
        parts = path.relative_to(root).parts
        if any(part in IGNORED_DIRS for part in parts) or folder in path.parents:
            continue
        found.add(path.stem.lower())
    return found


def write_vault(folder, records, topics, manifest, pending, entities, related, archive_path=None):
    folder = Path(folder)
    today = date.today().isoformat()
    titles = Titles()
    files = {}  # relative path -> text

    def put(path, text):
        key = path.as_posix()
        assert key not in files, f'Duplicate note path {key}'
        files[key] = text

    base_tags = ['domain/personal', 'area/learning', 'topic/scripture']
    entity_by_name = entities.entities
    topic_by_id = topics
    by_world = {world: [row for row in records if row.corpus == world] for world in CORPUS}

    # ---- group verses into books and chapters ----
    books = defaultdict(lambda: defaultdict(list))  # book_id -> chapter -> verses
    book_order = []
    for row in records:
        if row.book_id not in books:
            book_order.append(row.book_id)
        books[row.book_id][row.chapter].append(row)
    first_of = {book_id: books[book_id][min(books[book_id])][0] for book_id in book_order}

    def verse_folder(row):
        root = Path(CORPUS[row.corpus]['folder'])
        if row.corpus == 'q':
            return root / titles.chapter(row)
        return root / row.book / f'Chapter {row.chapter:03d}'

    # ---- connections between books (for the book notes) ----
    pair_counts = defaultdict(Counter)
    for row in records:
        for edge in row.edges:
            other = edge.right if edge.left is row else edge.left
            if other.book_id != row.book_id:
                pair_counts[row.book_id][other.book_id] += 1

    # ---- verse notes ----
    def label(row):
        return row.ref

    def verse_note(row):
        world = CORPUS[row.corpus]
        topic_tags = [f'topic/{topic_id}' for topic_id, _ in row.matches]
        parts = [frontmatter(
            type='source', domain='personal', title=row.ref, aliases=[row.ref], corpus=world['label'], book=row.book,
            chapter=row.chapter, verse=row.verse, tags=base_tags + [world['tag']] + topic_tags,
            source=row.citation(), needs_review=row.needs_review, created=today, updated=today),
            f'# {row.ref}', '', f'> {row.text}', '']
        parts.append(f'**Where:** {link(titles.chapter(row), titles.chapter(row))} · '
                     f'{link(titles.book(row), row.book if row.corpus != "q" else None)} · {link(world["note"])}')
        nav = []
        if row.before is not None:
            nav.append('Previous · ' + link(titles.verse(records[row.before]), label(records[row.before])))
        if row.after is not None:
            nav.append('Next · ' + link(titles.verse(records[row.after]), label(records[row.after])))
        if nav:
            parts.append('**Nearby:** ' + ' · '.join(nav))
        parts.append(f'**Source:** {row.citation()}.')
        if row.needs_review:
            parts.append('\n> Check this text against the source before quoting it.')
        if row.entities:
            parts.extend(['', '## People, places and groups', ''])
            parts.extend(f'- {link(titles.entity(name), name)} · {entity_by_name[name]["type"]}' for name in row.entities)
        if row.matches:
            parts.extend(['', '## Topics', ''])
            parts.extend(f'- {link(titles.topic(topic_by_id[topic_id]["name"]), topic_by_id[topic_id]["name"])} · “{proof}”'
                         for topic_id, proof in row.matches)
        grouped = defaultdict(list)
        for edge in row.edges:
            other, own_quote, other_quote = edge.oriented(row)
            grouped[KIND_GROUP[edge.kind]].append((edge, other, own_quote, other_quote))
        if grouped:
            total = sum(len(items) for items in grouped.values())
            parts.extend(['', f'## Connections · {total:,}'])
        for group in sorted(grouped):
            items = grouped[group]

            def strength(item):
                match = re.search(r'supported by (\d+) user votes|scores these passages ([\d.]+) similar', item[0].reason)
                return -float(match.group(1) or match.group(2)) if match else 0

            items.sort(key=lambda item: (strength(item), item[1].number))
            parts.extend(['', f'### {GROUPS[group]} · {len(items):,}', ''])
            for edge, other, own_quote, other_quote in items:
                line = f'- {link(titles.verse(other), label(other))}'
                if edge.kind == 'cross_reference':
                    votes = re.search(r'supported by (\d+) user votes', edge.reason)
                    line += f' · {votes.group(1)} votes' if votes else ''
                elif edge.kind == 'similar_meaning':
                    score = re.search(r'scores these passages ([\d.]+) similar', edge.reason)
                    line += f' · similarity {score.group(1)}' if score else ''
                elif edge.kind == 'shared_entity':
                    line += ' · ' + edge.reason.split('.')[0].replace('Both passages name ', 'both name ')
                elif edge.kind == 'shared_vocabulary':
                    line += ' · ' + edge.reason.replace('Both passages use the distinctive words ', 'words: ').rstrip('.')
                elif edge.kind == 'shared_wording':
                    line += f' · same words: “{own_quote}”'
                else:
                    line += f' · **{manifest["relations"][edge.kind]}**. {edge.reason} “{own_quote}” ↔ “{other_quote}”'
                parts.append(line)
        parts.extend(['', '## Related', '', f'- {link(titles.chapter(row))} · {link(HUB)}'])
        return '\n'.join(parts) + '\n'

    for row in records:
        put(verse_folder(row) / f'{titles.verse(row)}.md', verse_note(row))

    # ---- chapter notes (and one note per surah) ----
    for book_id in book_order:
        chapters = books[book_id]
        first = first_of[book_id]
        world = CORPUS[first.corpus]
        numbers = sorted(chapters)
        for number in numbers:
            verses = chapters[number]
            head = verses[0]
            title = titles.chapter(head)
            parts = [frontmatter(type='index', domain='personal', title=title, aliases=[head.book if head.corpus == 'q' else f'{head.book} {number}'],
                                 corpus=world['label'], book=head.book, chapter=number, verses=len(verses),
                                 tags=base_tags + [world['tag'], 'type/index'], created=today, updated=today),
                     f'# {head.book} {number}' if head.corpus != 'q' else f'# Qur’an · Surah {number} · {head.book}', '']
            if head.corpus == 'q':
                nav = [link(world['note']), f'{len(verses)} verses', 'Pickthall translation, text from Tanzil']
                if number > 1:
                    nav.insert(0, '← ' + link(titles.chapter(books[f'q-{number - 1}'][number - 1][0])))
                if number < 114:
                    nav.insert(1 if number > 1 else 0, link(titles.chapter(books[f'q-{number + 1}'][number + 1][0])) + ' →')
                parts.append(' · '.join(nav))
            else:
                position = numbers.index(number)
                nav = [link(titles.book(head), f'{head.book} (all chapters)')]
                if position:
                    nav.append('← ' + link(titles.chapter(chapters[numbers[position - 1]][0])))
                if position + 1 < len(numbers):
                    nav.append(link(titles.chapter(chapters[numbers[position + 1]][0])) + ' →')
                parts.append(' · '.join(nav) + f' · {link(world["note"])} · {len(verses)} verses')
            parts.extend(['', '## Verses', ''])
            parts.extend(f'- {link(titles.verse(v), str(v.verse))} {v.text}' for v in verses)
            parts.extend(['', '## Related', '', f'- {link(HUB)}'])
            put(verse_folder(head) / f'{title}.md', '\n'.join(parts) + '\n')

        if first.corpus != 'q':
            title = titles.book(first)
            connected = pair_counts[book_id].most_common(12)
            parts = [frontmatter(type='index', domain='personal', title=first.book, aliases=[first.book], corpus=world['label'],
                                 book=first.book, chapters=len(numbers), verses=sum(len(chapters[n]) for n in numbers),
                                 tags=base_tags + [world['tag'], 'type/index'], created=today, updated=today),
                     f'# {first.book}', '',
                     f'{link(world["note"])} · {len(numbers)} chapters · {sum(len(chapters[n]) for n in numbers):,} verses', '',
                     '## Chapters', '']
            parts.extend(f'- {link(titles.chapter(chapters[n][0]), f"Chapter {n}")} · {len(chapters[n])} verses' for n in numbers)
            if connected:
                parts.extend(['', '## Most connected books', ''])
                for other_id, count in connected:
                    other = first_of[other_id]
                    parts.append(f'- {link(titles.book(other), other.book if other.corpus != "q" else f"Qur’an · {other.book}")} · {count:,} connections')
            parts.extend(['', '## Related', '', f'- {link(HUB)}'])
            put(Path(world['folder']) / first.book / f'{title}.md', '\n'.join(parts) + '\n')

    # ---- text notes (Old Testament, New Testament, Qur'an) ----
    for world_id, world in CORPUS.items():
        listed = [book_id for book_id in book_order if first_of[book_id].corpus == world_id]
        spec = next(item for item in manifest['worlds'] if item['id'] == world_id)
        parts = [frontmatter(type='index', domain='personal', title=world['note'], aliases=[world['label']], corpus=world['label'],
                             verses=len(by_world[world_id]), tags=base_tags + [world['tag'], 'type/index'], created=today, updated=today),
                 f'# {world["note"]}', '', f'{spec["edition"]} · {len(by_world[world_id]):,} verses · {len(listed)} '
                 f'{"surahs" if world_id == "q" else "books"}', '', '## ' + ('Surahs' if world_id == 'q' else 'Books'), '']
        for book_id in listed:
            first = first_of[book_id]
            count = sum(len(v) for v in books[book_id].values())
            parts.append(f'- {link(titles.book(first), first.book if world_id != "q" else f"{first.chapter}. {first.book}")} · {count:,} verses')
        parts.extend(['', '## Related', '', f'- {link(HUB)}'])
        put(Path(world['folder']) / f'{world["note"]}.md', '\n'.join(parts) + '\n')

    # ---- names ----
    entity_lines = []
    for name, entity in sorted(entity_by_name.items(), key=lambda item: -item[1]['mentionCount']):
        counts = entity['counts']
        title = titles.entity(name)
        entity_lines.append(f'- {link(title, name)} · {entity["type"]} · OT {counts["ot"]} · NT {counts["nt"]} · Qur’an {counts["q"]}')
        parts = [frontmatter(type='concept', domain='personal', title=name, aliases=[name, *entity['aliases']], kind=entity['type'],
                             ambiguous=entity['ambiguous'], mentions=entity['mentionCount'],
                             tags=base_tags + ['type/concept', 'scripture/name'], created=today, updated=today),
                 f'# {name}', '', f'{entity["type"]} · found by {entity["typeBasis"]}.']
        if entity['aliases']:
            parts.append('Also written: ' + ', '.join(entity['aliases']) + '.')
        if entity['ambiguous']:
            parts.append('\n> Several people share this name. Read each verse before treating two mentions as the same person.')
        for world_id, world in CORPUS.items():
            numbers = entity['verses'][world_id]
            if numbers:
                parts.extend(['', f'## {world["label"]} · {len(numbers):,} verses', ''])
                parts.extend(f'- {link(titles.verse(records[n]), label(records[n]))}' for n in numbers)
        others = related.get(entity['id'], [])
        if others:
            by_id = {item['id']: key for key, item in entity_by_name.items()}
            parts.extend(['', '## Often named alongside', ''])
            parts.extend(f'- {link(titles.entity(by_id[other]), by_id[other])} · {weight} verses' for other, weight in others if other in by_id)
        parts.extend(['', '## Related', '', f'- {link(NAMES_INDEX)} · {link(HUB)}'])
        put(Path('Names') / f'{title}.md', '\n'.join(parts) + '\n')
    put(Path('Names') / f'{NAMES_INDEX}.md', '\n'.join([
        frontmatter(type='index', domain='personal', title=NAMES_INDEX, tags=base_tags + ['type/index', 'scripture/name'], created=today, updated=today),
        '# Scripture names — Index', '',
        'People, places and groups named in the three texts, spelling variants merged. Open one to read every verse that names it.', '',
        *entity_lines, '', '## Related', '', f'- {link(HUB)}']) + '\n')

    # ---- topics ----
    topic_lines = []
    for topic in topic_by_id.values():
        title = titles.topic(topic['name'])
        topic_lines.append(f'- {link(title, topic["name"])} · {topic["type"]} · ' + ' · '.join(
            f'{CORPUS[w]["label"]} {len(topic["verses"][w])}' for w in CORPUS))
        parts = [frontmatter(type='concept', domain='personal', title=topic['name'], aliases=[topic['name']], kind=topic['type'],
                             tags=base_tags + ['type/concept', 'scripture/topic', f'topic/{topic["id"]}'], created=today, updated=today),
                 f'# {topic["name"]}', '', topic['description']]
        for world_id, world in CORPUS.items():
            numbers = topic['verses'][world_id]
            if numbers:
                parts.extend(['', f'## {world["label"]} · {len(numbers):,} verses', ''])
                for n in numbers:
                    proof = next(p for t, p in records[n].matches if t == topic['id'])
                    parts.append(f'- {link(titles.verse(records[n]), label(records[n]))} · “{proof}”')
        parts.extend(['', '## Related', '', f'- {link(TOPICS_INDEX)} · {link(HUB)}'])
        put(Path('Topics') / f'{title}.md', '\n'.join(parts) + '\n')
    put(Path('Topics') / f'{TOPICS_INDEX}.md', '\n'.join([
        frontmatter(type='index', domain='personal', title=TOPICS_INDEX, tags=base_tags + ['type/index'], created=today, updated=today),
        '# Scripture topics — Index', '', 'Themes found by exact phrases, with the matching words shown on each verse.', '',
        *topic_lines, '', '## Related', '', f'- {link(HUB)}']) + '\n')

    # ---- review ----
    review = ['# Scripture review — Pending', '', 'Curated links that failed an exact-text check, and identifications that rest on later tradition.', '']
    for item in pending:
        endpoints = [item.get('from', {}), item.get('to', {})]
        names = [f'{p.get("book") or "Qur’an"} {p.get("chapter", "?")}:{p.get("verse", "?")}' for p in endpoints]
        review.append(f'- {names[0]} ↔ {names[1]} · {item.get("reason", "Check the source text.")}')
    review.extend(['', '## Proposed identities', '', 'Later traditions equate these names. The texts do not, so the graph does not merge them.', ''])
    review.extend(f'- {" ↔ ".join(item["names"])} · {item["reason"]}' for item in entities.seeds['proposedIdentities'])
    review.extend(['', '## Related', '', f'- {link(HUB)}'])
    put(Path(f'{REVIEW_NOTE}.md'), frontmatter(type='note', domain='personal', title=REVIEW_NOTE, tags=base_tags + ['status/open'],
                                               created=today, updated=today) + '\n' + '\n'.join(review) + '\n')

    # ---- no file name may repeat, or shadow a note elsewhere in the vault ----
    stems = Counter(Path(path).stem.lower() for path in files)
    repeated = [stem for stem, count in stems.items() if count > 1]
    assert not repeated, f'File names must be unique across the vault: {repeated[:5]}'
    clash = set(stems) & existing_names(vault_root(folder), folder)
    assert not clash, f'These names already exist elsewhere in the vault: {sorted(clash)[:5]}'

    # ---- write ----
    folder.mkdir(parents=True, exist_ok=True)
    for path in files:
        target = folder / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(files[path], encoding='utf-8')
    if archive_path:
        temp = Path(archive_path).with_suffix('.tmp')
        with ZipFile(temp, 'w', ZIP_DEFLATED, compresslevel=5) as archive:
            for path, text in files.items():
                archive.writestr(f'{HUB}/{path}', text)
        temp.replace(archive_path)
    return files
