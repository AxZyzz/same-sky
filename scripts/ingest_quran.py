"""Load the Qur'an text: Marmaduke Pickthall's English translation (1930), in standard Hafs verse numbering.

Pickthall (died 1936) is in the public domain in the US, UK and EU. The file is the Tanzil edition served by the
open quran-api project, kept in data/external/quran-pickthall.json (download URL in the README). Chapter names
are in data/quran-chapters.json.
"""

import argparse
from hashlib import sha256
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'data' / 'external' / 'quran-pickthall.json'
NAMES = ROOT / 'data' / 'quran-chapters.json'
EXPECTED_CHAPTERS = 114
EXPECTED_VERSES = 6236


def load():
    names = json.loads(NAMES.read_text(encoding='utf-8'))
    rows = json.loads(SOURCE.read_text(encoding='utf-8'))['quran']
    verses = []
    seen = set()
    for row in rows:
        chapter, verse, text = int(row['chapter']), int(row['verse']), ' '.join(row['text'].split())
        assert text, f'Empty verse {chapter}:{verse}'
        assert (chapter, verse) not in seen, f'Duplicate verse {chapter}:{verse}'
        seen.add((chapter, verse))
        verses.append(dict(corpus='q', book=names[chapter - 1], chapter=chapter, verse=verse, text=text, pages=[]))
    verses.sort(key=lambda item: (item['chapter'], item['verse']))
    assert len(verses) == EXPECTED_VERSES, f'Expected {EXPECTED_VERSES} verses, found {len(verses)}'
    assert len({item['chapter'] for item in verses}) == EXPECTED_CHAPTERS
    audit = {'corpus': 'q', 'source': SOURCE.name, 'edition': 'Marmaduke Pickthall, The Meaning of the Glorious Koran (1930)',
             'text': 'Tanzil edition via quran-api', 'numbering': 'Hafs, as printed by Tanzil', 'chapters': EXPECTED_CHAPTERS,
             'verses': len(verses), 'sha256': sha256(SOURCE.read_bytes()).hexdigest()}
    return {'verses': verses, 'audits': [audit]}


def main():
    argparse.ArgumentParser(description=__doc__).add_argument('directory', nargs='?', help='Unused; kept for the build script.')
    sys.stdout.reconfigure(encoding='utf8')
    json.dump(load(), sys.stdout, ensure_ascii=False, separators=(',', ':'))


if __name__ == '__main__':
    main()
