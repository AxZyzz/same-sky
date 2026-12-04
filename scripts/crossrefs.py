"""Load the OpenBible.info cross-reference set (CC-BY, https://www.openbible.info/labs/cross-references/).

Each line pairs a verse with another verse or verse range and carries a vote count from the site's users.
Only well-supported pairs are kept, and a range is represented by its first verse.
"""

from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'data' / 'external' / 'cross_references.txt'
MIN_VOTES = 10
ATTRIBUTION = 'Cross-references from OpenBible.info, licensed CC-BY.'

BOOKS = {
    'Gen': 'Genesis', 'Exod': 'Exodus', 'Lev': 'Leviticus', 'Num': 'Numbers', 'Deut': 'Deuteronomy', 'Josh': 'Joshua',
    'Judg': 'Judges', 'Ruth': 'Ruth', '1Sam': '1 Samuel', '2Sam': '2 Samuel', '1Kgs': '1 Kings', '2Kgs': '2 Kings',
    '1Chr': '1 Chronicles', '2Chr': '2 Chronicles', 'Ezra': 'Ezra', 'Neh': 'Nehemiah', 'Esth': 'Esther', 'Job': 'Job',
    'Ps': 'Psalms', 'Prov': 'Proverbs', 'Eccl': 'Ecclesiastes', 'Song': 'Song of Solomon', 'Isa': 'Isaiah',
    'Jer': 'Jeremiah', 'Lam': 'Lamentations', 'Ezek': 'Ezekiel', 'Dan': 'Daniel', 'Hos': 'Hosea', 'Joel': 'Joel',
    'Amos': 'Amos', 'Obad': 'Obadiah', 'Jonah': 'Jonah', 'Mic': 'Micah', 'Nah': 'Nahum', 'Hab': 'Habakkuk',
    'Zeph': 'Zephaniah', 'Hag': 'Haggai', 'Zech': 'Zechariah', 'Mal': 'Malachi', 'Matt': 'Matthew', 'Mark': 'Mark',
    'Luke': 'Luke', 'John': 'John', 'Acts': 'Acts', 'Rom': 'Romans', '1Cor': '1 Corinthians', '2Cor': '2 Corinthians',
    'Gal': 'Galatians', 'Eph': 'Ephesians', 'Phil': 'Philippians', 'Col': 'Colossians', '1Thess': '1 Thessalonians',
    '2Thess': '2 Thessalonians', '1Tim': '1 Timothy', '2Tim': '2 Timothy', 'Titus': 'Titus', 'Phlm': 'Philemon',
    'Heb': 'Hebrews', 'Jas': 'James', '1Pet': '1 Peter', '2Pet': '2 Peter', '1John': '1 John', '2John': '2 John',
    '3John': '3 John', 'Jude': 'Jude', 'Rev': 'Revelation',
}
REFERENCE = re.compile(r'([0-9A-Za-z]+)\.(\d+)\.(\d+)')


def load(records, minimum=MIN_VOTES):
    """Return (left, right, votes) verse-number pairs, strongest vote kept for each unordered pair."""
    lookup = {(row.corpus, row.book, row.chapter, row.verse): row.number for row in records if row.corpus != 'q'}
    testament = {row.book: row.corpus for row in records if row.corpus != 'q'}
    best = {}
    skipped = 0
    for line in SOURCE.read_text(encoding='utf-8').splitlines()[1:]:
        source, target, votes = line.split('\t')[:3]
        votes = int(votes)
        if votes < minimum:
            continue
        ends = []
        for text in (source, target.split('-')[0]):
            match = REFERENCE.fullmatch(text)
            book = BOOKS.get(match.group(1)) if match else None
            number = lookup.get((testament.get(book), book, int(match.group(2)), int(match.group(3)))) if book else None
            ends.append(number)
        if None in ends or ends[0] == ends[1]:
            skipped += 1
            continue
        key = tuple(sorted(ends))
        best[key] = max(best.get(key, 0), votes)
    return sorted((left, right, votes) for (left, right), votes in best.items()), skipped
