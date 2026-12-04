"""Fetch publisher records and build the cited charity pack and edition catalog."""

import csv
import hashlib
import io
import json
import re
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / 'data'
OUTPUT = ROOT / 'public' / 'data'
EBIBLE = 'https://ebible.org'
QURANENC = 'https://quranenc.com'
CLEARQURAN = 'https://clearquran.com'
TANZIL_TERMS = 'https://tanzil.net/docs/text_license'
CLEARQURAN_TERMS = f'{CLEARQURAN}/download/'
QURANENC_TERMS = f'{QURANENC}/en/home/api/'
READINGS_SOURCE = 'https://ibnaljazariinstitute.com/qiraat/'
EBIBLE_INDEX = f'{EBIBLE}/Scriptures/translations.csv'
QURANENC_INDEX = f'{QURANENC}/api/v1/translations/list'
QURANCOM_INDEX = 'https://api.quran.com/api/v4/resources/translations'
ARABIC_DOWNLOAD = 'https://tanzil.net/pub/download/index.php?quranType=uthmani&outType=txt-2&agree=true'
WARSH_DOWNLOAD = 'https://cdn.quran.ws/KFGQPC/resources/quran-dev/uthmanic-warsh/UthmanicWarsh_v2-1.zip'
WARSH_DIGEST = 'd847a7e7002dfbed5d28db6684fd1d9c3d50b8bb63ad64cb38a46b9dad788b47'
WARSH_TERMS = 'https://quran.ws/docs/reference/licensing/'
WARSH_MAP = 'https://raw.githubusercontent.com/quran-ws/quran-text/main/data/ayah-map.json'
WARSH_PILOT_ALIGNMENT = {(2, 177): 176, (2, 264): 263, (2, 271): 270, (9, 60): 60}
ROW_WAD = 'english_rwwad'

# Source IDs live separately from provider catalog identifiers.
EDITION_SPECS = [
    ('engwebp', 'bible', 'World English Bible (Protestant)', 'en', 'eBible', 'Public domain', 'World English Bible, eBible.org'),
    ('eng-web-c', 'bible', 'World English Bible (Catholic)', 'en', 'eBible', 'Public domain', 'World English Bible (Catholic), eBible.org'),
    ('eng-asv', 'bible', 'American Standard Version (1901)', 'en', 'eBible', 'Public domain', 'American Standard Version (1901), eBible.org'),
    ('hebwlc', 'bible', 'Westminster Leningrad Codex', 'he', 'eBible', 'Public domain', 'Westminster Leningrad Codex, eBible.org'),
    ('grcsbl', 'bible', 'SBL Greek New Testament', 'el', 'eBible', 'CC BY 4.0', 'The Greek New Testament: SBL Edition, Michael W. Holmes, Society of Biblical Literature and Logos Bible Software'),
    ('itani-god', 'quran', 'Talal Itani (God Edition)', 'en', 'ClearQuran', 'CC BY-ND 4.0 with publisher permissions', 'Translation by Talal Itani, ClearQuran.com'),
    ('itani-allah', 'quran', 'Talal Itani (Allah Edition)', 'en', 'ClearQuran', 'CC BY-ND 4.0 with publisher permissions', 'Translation by Talal Itani, ClearQuran.com'),
    ('rowwad', 'quran', 'Rowwad Translation Center', 'en', 'QuranEnc', 'QuranEnc reuse terms', 'English Translation by Rowwad Translation Center, QuranEnc.com'),
    ('hafs', 'quran', 'Ḥafṣ from ʿĀṣim (Tanzil Uthmani)', 'ar', 'Tanzil', 'Tanzil text terms', 'Tanzil Project, tanzil.net'),
    ('warsh', 'quran', 'Warsh from Nāfiʿ (Madinah)', 'ar', 'King Fahd Complex', 'King Fahd Complex usage rights', 'Muṣḥaf al-Madīnah, King Fahd Glorious Qur’an Printing Complex. Archive mirror and page viewer by Quran.ws.'),
]

# Each transmission is identified by reader as well as transmitter.
READINGS = [
    ('nafi', 'Nāfiʿ', [('qalun', 'Qālūn'), ('warsh', 'Warsh')]),
    ('ibn-kathir', 'Ibn Kathīr', [('bazzi', 'al-Bazzī'), ('qunbul', 'Qunbul')]),
    ('abu-amr', 'Abū ʿAmr', [('duri', 'al-Dūrī'), ('susi', 'al-Sūsī')]),
    ('ibn-amir', 'Ibn ʿĀmir', [('hisham', 'Hishām'), ('dhakwan', 'Ibn Dhakwān')]),
    ('asim', 'ʿĀṣim', [('shubah', 'Shuʿbah'), ('hafs', 'Ḥafṣ')]),
    ('hamzah', 'Ḥamzah', [('khalaf', 'Khalaf'), ('khallad', 'Khallād')]),
    ('kisai', 'al-Kisāʾī', [('abu-harith', 'Abū al-Ḥārith'), ('duri', 'al-Dūrī')]),
    ('abu-jafar', 'Abū Jaʿfar', [('wardan', 'Ibn Wardān'), ('jammaz', 'Ibn Jammāz')]),
    ('yaqub', 'Yaʿqūb', [('ruways', 'Ruways'), ('rawh', 'Rawḥ')]),
    ('khalaf', 'Khalaf al-ʿĀshir', [('ishaq', 'Isḥāq'), ('idris', 'Idrīs')]),
]

SOURCE_LANGUAGE = {'old-testament': 'hebwlc', 'new-testament': 'grcsbl', 'quran': 'hafs'}
LANGUAGES = {'en': 'English', 'he': 'Hebrew', 'el': 'Greek', 'ar': 'Arabic'}
GOD_LINK_TEXT = {(2, 177): 'Righteousness does not consist of turning your faces',
                 (2, 264): 'Do not nullify your charitable deeds',
                 (2, 271): 'If you give charity openly', (9, 60): 'Charities are for the poor'}
ALLAH_PAGES = {(2, 177): 46, (2, 264): 72, (2, 271): 73, (9, 60): 292}


def fetch(url):
    request = Request(url, headers={'User-Agent': 'Mozilla/5.0', 'Accept': '*/*'})
    for attempt in range(3):
        try:
            with urlopen(request, timeout=22) as response:
                return response.read()
        except (OSError, TimeoutError) as error:
            if attempt == 2:
                raise RuntimeError(f'Could not fetch {url}: {error}') from error


def hash_bytes(value):
    return hashlib.sha256(value).hexdigest()


def load_text(raw):
    return raw.decode('utf-8-sig')


def bible_url(edition):
    return f'{EBIBLE}/find/details.php?{urlencode({"id": edition})}'


def download_url(edition, provider):
    if provider == 'eBible':
        return f'{EBIBLE}/Scriptures/{edition}_vpl.zip'
    if provider == 'ClearQuran':
        variant = edition.removeprefix('itani-')
        return f'https://d.clearquran.com/text/clearquran-txt-{variant}-edition.zip'
    if provider == 'King Fahd Complex':
        return WARSH_DOWNLOAD
    return ARABIC_DOWNLOAD


def read_verses(raw, provider):
    if provider in ('eBible', 'ClearQuran'):
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            name = next(name for name in archive.namelist()
                        if name.endswith('_vpl.txt') or name.startswith('clearquran-') and name.endswith('-edition.txt'))
            raw = archive.read(name)
    content = load_text(raw)
    if provider == 'eBible':
        content = '\n'.join(content.splitlines())
        return {(book, int(chapter), int(verse)): text
                for book, chapter, verse, text in re.findall(r'^([A-Z0-9]{3}) (\d+):(\d+) (.+)$', content, re.M)}, None
    verses = {}
    for line in content.splitlines():
        parts = line.split('|', 2)
        if len(parts) == 3 and parts[0].isdigit() and parts[1].isdigit():
            verses[('QUR', int(parts[0]), int(parts[1]))] = parts[2]
    copyright_notice = '\n'.join(line for line in content.splitlines() if line.startswith('#')) if provider == 'Tanzil' else None
    return verses, copyright_notice


def rowwad_url(chapter, verse, mode='api'):
    if mode == 'browse':
        return f'{QURANENC}/en/browse/{ROW_WAD}/{chapter}/{verse}'
    return f'{QURANENC}/api/v1/translation/aya/{ROW_WAD}/{chapter}/{verse}'


def warsh_verses(raw):
    if hash_bytes(raw) != WARSH_DIGEST:
        raise ValueError('The Warsh archive no longer matches the pinned King Fahd source.')
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        name = next(name for name in archive.namelist() if name.endswith('warshData_v2-1.csv'))
        rows = csv.DictReader(io.StringIO(load_text(archive.read(name))))
        return {(int(row['sura_no']), int(row['aya_no'])):
                (row['aya_text'], int(re.split('[-–]', row['page'], maxsplit=1)[0])) for row in rows}


def passage_link(edition, passage, verse):
    chapter = passage['chapter']
    code = passage.get('code')
    if code:
        return f'{EBIBLE}/{edition}/{code}{chapter:02d}.htm#V{verse}'
    if edition == 'itani-god':
        return f'{CLEARQURAN}/{chapter:03d}.html#:~:text={quote(GOD_LINK_TEXT[chapter, verse])}'
    if edition == 'itani-allah':
        page = ALLAH_PAGES[chapter, verse]
        return f'https://d.clearquran.com/text/clearquran-allah-edition.pdf#page={page}'
    if edition == 'rowwad':
        return rowwad_url(chapter, verse, 'browse')
    return f'https://tanzil.net/#{chapter}:{verse}'


def ref(passage, verse=None):
    book = 'Qur’an' if passage['corpus'] == 'quran' else passage['book']
    if verse is None and passage['start'] != passage['end']:
        number = f"{passage['start']}–{passage['end']}"
    else:
        number = verse or passage['start']
    return f"{book} {passage['chapter']}:{number}"


def urn(kind, value):
    return f'urn:scripture-atlas:{kind}:{value}'


def link(kind, value):
    return {'@id': urn(kind, value)}


def external(url):
    return {'@id': url}


def node(kind, value, **fields):
    return {'@id': urn(kind.lower(), value), '@type': kind, 'slug': value, **fields}


def write_json(path, value, compact=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + '.tmp')
    options = {'separators': (',', ':')} if compact else {'indent': 2}
    temporary.write_text(json.dumps(value, ensure_ascii=False, **options) + '\n', encoding='utf-8')
    temporary.replace(path)


def make_catalog(bible_rows, quranenc_rows, qurancom_rows, editions):
    def record(key, family, title, language, provider, url, edition=None, detail=None, kind=None):
        return dict(id=key, family=family, title=title, language=language, provider=provider,
                    url=url, edition=edition, detail=detail, kind=kind or 'Edition')

    local = {edition['slug']: edition for edition in editions}
    entries = []
    for row in bible_rows:
        key = row['translationId']
        if not key or not row['title']:
            continue
        edition = local.get(key)
        title = edition['name'] if edition else row['title']
        catalog_detail = ' · '.join(value for value in (row['dialect'], row['UpdateDate'], row['Copyright']) if value)
        entries.append(record(f'ebible:{key}', 'bible', title, row['languageNameInEnglish'] or row['languageCode'],
                              'eBible', bible_url(key), key if edition else None, catalog_detail))

    for row in quranenc_rows:
        key = row['key']
        name = local['rowwad']['name'] if key == ROW_WAD else row['title']
        code = row['language_iso_code']
        entries.append(record(f'quranenc:{key}', 'quran', name, LANGUAGES.get(code, code), 'QuranEnc',
                              f'{QURANENC}/en/browse/{quote(key)}/1/1', 'rowwad' if key == ROW_WAD else None,
                              f"Version {row['version']}", 'Translation'))

    for row in qurancom_rows:
        identifier = str(row['id'])
        entries.append(record(f'qurancom:{identifier}', 'quran', row['name'], row['language_name'], 'Quran.com',
                              f'https://quran.com/en/al-fatihah/1?translations={identifier}', None,
                              row.get('author_name'), 'Translation resource'))

    for key in ('itani-god', 'itani-allah'):
        edition = local[key]
        entries.append(record(f'clearquran:{key}', 'quran', edition['name'], 'English', 'ClearQuran',
                              CLEARQURAN_TERMS, key, edition['license'], 'Translation'))

    for reader_id, reader, transmissions in READINGS:
        for transmitter_id, transmitter in transmissions:
            hafs = reader_id == 'asim' and transmitter_id == 'hafs'
            warsh = reader_id == 'nafi' and transmitter_id == 'warsh'
            provider = 'Tanzil' if hafs else 'King Fahd Complex' if warsh else 'Ibn al-Jazari Institute'
            source = 'https://tanzil.net/#2:271' if hafs else 'https://pdf.quran.ws/warsh/' if warsh else READINGS_SOURCE
            edition = 'hafs' if hafs else 'warsh' if warsh else None
            entries.append(record(f'qiraat:{reader_id}:{transmitter_id}', 'quran', f'{transmitter} from {reader}',
                                  'Arabic', provider, source, edition, f'Reading of {reader}', 'Transmission'))

    entries.sort(key=lambda entry: (entry['edition'] is None, entry['family'], entry['title'].casefold(), entry['id']))
    return {'entries': entries, 'providers': [
        {'name': 'eBible', 'count': len(bible_rows), 'url': EBIBLE_INDEX},
        {'name': 'QuranEnc', 'count': len(quranenc_rows), 'url': QURANENC_INDEX},
        {'name': 'Quran.com', 'count': len(qurancom_rows), 'url': QURANCOM_INDEX},
        {'name': 'Arabic transmissions', 'count': sum(len(row[2]) for row in READINGS), 'url': READINGS_SOURCE},
    ]}


def build():
    definition = json.loads((DATA / 'charity.json').read_text(encoding='utf-8'))
    quran_passages = [p for p in definition['passages'] if p['corpus'] == 'quran']
    urls = {key: download_url(key, provider) for key, _, _, _, provider, _, _ in EDITION_SPECS if key != 'rowwad'}
    downloads = {**urls, 'bible_index': EBIBLE_INDEX, 'quranenc_index': QURANENC_INDEX, 'qurancom_index': QURANCOM_INDEX}
    for passage in quran_passages:
        key = passage['chapter'], passage['start']
        downloads[key] = rowwad_url(*key)
    with ThreadPoolExecutor(max_workers=8) as executor:
        futures = {key: executor.submit(fetch, url) for key, url in downloads.items()}
        raw = {key: future.result() for key, future in futures.items()}

    bible_rows = list(csv.DictReader(io.StringIO(load_text(raw['bible_index']))))
    bible_metadata = {row['translationId']: row for row in bible_rows}
    quranenc_rows = json.loads(raw['quranenc_index'])['translations']
    qurancom_rows = json.loads(raw['qurancom_index'])['translations']
    rowwad = next(row for row in quranenc_rows if row['key'] == ROW_WAD)

    records = []
    editions = []
    pinned_verses = []
    for key, family, name, language, provider, license_name, credit in EDITION_SPECS:
        terms_url = {'eBible': bible_url(key), 'QuranEnc': QURANENC_TERMS,
                     'ClearQuran': CLEARQURAN_TERMS, 'Tanzil': TANZIL_TERMS, 'King Fahd Complex': WARSH_TERMS}[provider]
        version = {'eBible': bible_metadata.get(key, {}).get('UpdateDate'), 'QuranEnc': rowwad['version'],
                   'ClearQuran': name.split('(')[-1].removesuffix(')'), 'Tanzil': '1.1', 'King Fahd Complex': '2.1 (2022)'}[provider]
        edition = node('Edition', key, name=name, family=family, language=language, provider=provider,
                       license=license_name, licenseSource=external(terms_url), credit=credit, version=version)
        notes = {}
        if key == 'rowwad':
            verses = {}
            for passage in quran_passages:
                chapter, verse = passage['chapter'], passage['start']
                verse_key = ('QUR', chapter, verse)
                result = json.loads(raw[chapter, verse])['result']
                assert int(result['sura']) == chapter and int(result['aya']) == verse
                verses[verse_key] = result['translation']
                notes[verse_key] = result.get('footnotes') or None
            edition['download'] = external(rowwad['csv_url'])
        elif key == 'warsh':
            warsh = warsh_verses(raw[key])
            edition['download'] = external(WARSH_DOWNLOAD)
            edition['sourceDigest'] = WARSH_DIGEST
            edition['numberingSystem'] = 'Last Madinan'
            edition['alignmentSource'] = external(WARSH_MAP)
        else:
            verses, notice = read_verses(raw[key], provider)
            edition['download'] = external(urls[key])
            edition['sourceDigest'] = hash_bytes(raw[key])
            if notice:
                edition['copyrightNotice'] = notice
                (OUTPUT / 'tanzil-notice.txt').write_text(notice + '\n', encoding='utf-8')

        receipt_refs = []
        for passage in definition['passages']:
            is_quran = passage['corpus'] == 'quran'
            if is_quran != (family == 'quran'):
                continue
            if language != 'en' and key not in (SOURCE_LANGUAGE[passage['corpus']], 'warsh'):
                continue
            chapter, start, end = passage['chapter'], passage['start'], passage['end']
            receipt_id = f"{key}:{passage['id']}"
            verse_items = []
            for number in range(start, end + 1):
                verse_key = (passage.get('code', 'QUR'), chapter, number)
                if key == 'warsh':
                    display_number = WARSH_PILOT_ALIGNMENT[chapter, number]
                    text, page = warsh[chapter, display_number]
                    source = f'https://pdf.quran.ws/pdfs/warsh/page/quran-warsh-page-{page}.pdf'
                else:
                    display_number = number
                    text = verses[verse_key]
                    source = passage_link(key, passage, number)
                assert text.strip(), f'Empty {key} verse {verse_key}'
                normalized = dict(number=display_number, reference=ref(passage, display_number), text=text,
                                  source=external(source))
                if display_number != number:
                    normalized['alignedFrom'] = number
                if notes.get(verse_key):
                    normalized['publishedFootnote'] = notes[verse_key]
                verse_items.append(normalized)
                pinned_verses.append(dict(receipt=receipt_id, number=display_number, reference=normalized['reference'],
                                          digest=hash_bytes(text.encode('utf-8')), source=normalized['source']['@id']))

            records.append(node('Evidence', receipt_id, edition=link('edition', key),
                                passage=link('passage', passage['id']), reference=verse_items[0]['reference'] if key == 'warsh' else ref(passage),
                                source=verse_items[0]['source'], verses=verse_items,
                                original=link('evidence', f"{key if key == 'warsh' else SOURCE_LANGUAGE[passage['corpus']]}:{passage['id']}")))
            receipt_refs.append(link('evidence', receipt_id))
        edition['evidence'] = receipt_refs
        editions.append(edition)

    receipts_by_passage = {}
    for passage in definition['passages']:
        passage_id = passage['id']
        receipts = [external(record['@id']) for record in records if record.get('passage') == link('passage', passage_id)]
        receipts_by_passage[passage_id] = receipts
        records.append(node('Passage', passage_id, corpus=link('corpus', passage['corpus']),
                            name=ref(passage), book=passage['book'], chapter=passage['chapter'],
                            start=passage['start'], end=passage['end'], evidence=receipts))

    topic_nodes = []
    for comparison in definition['comparisons']:
        topic_id = comparison['id']
        claims = []
        evidence = []
        for index, side in enumerate(comparison['sides']):
            claim_id = f'{topic_id}:{index + 1}'
            receipts = receipts_by_passage[side['passage']]
            claims.append(link('observation', claim_id))
            evidence.extend(receipts)
            records.append(node('Observation', claim_id, subject=link('passage', side['passage']),
                                predicate=side['predicate'], object=link('comparison', topic_id),
                                claim=side['claim'], evidence=receipts, supportedVerses=side['verses'],
                                basis='explicit', status='verified'))
        topic = node('Comparison', topic_id, name=comparison['title'], comparisonKind=comparison['kind'],
                     description=comparison['description'], theme=link('theme', definition['id']),
                     observations=claims, evidence=evidence, status='verified')
        topic_nodes.append(topic)

    all_passage_evidence = [receipt for receipts in receipts_by_passage.values() for receipt in receipts]
    theme = node('Theme', definition['id'], name=definition['title'],
                 comparisons=[external(topic['@id']) for topic in topic_nodes], evidence=all_passage_evidence)
    corpora = [node('Corpus', corpus['id'], name=corpus['label'], color=corpus['color'],
                    evidence=[receipt for passage in definition['passages'] if passage['corpus'] == corpus['id']
                              for receipt in receipts_by_passage[passage['id']]]) for corpus in definition['corpora']]
    write_json(OUTPUT / 'charity.jsonld', {'@context': {'@vocab': 'urn:scripture-atlas:vocabulary:'},
                                           '@graph': [theme, *corpora, *editions, *topic_nodes, *records]})
    write_json(OUTPUT / 'editions.json', make_catalog(bible_rows, quranenc_rows, qurancom_rows, editions), compact=True)
    write_json(DATA / 'pinned-verses.json', pinned_verses)
    print(f'Built {len(topic_nodes)} comparisons, {len(pinned_verses)} verse excerpts and '
          f'{len(bible_rows)} eBible, {len(quranenc_rows)} QuranEnc and {len(qurancom_rows)} Quran.com source records.')


if __name__ == '__main__':
    OUTPUT.mkdir(parents=True, exist_ok=True)
    build()
