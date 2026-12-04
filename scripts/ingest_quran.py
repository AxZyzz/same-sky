"""Extract Sher Ali's English translation from the supplied scanned PDF."""

import argparse
from collections import defaultdict
from dataclasses import dataclass
import json
from pathlib import Path
import re
import sys

import pymupdf


SOURCE = 'Holy-Quran-English.pdf'
TITLE = re.compile(r'(?P<number>\d+)\.\s+(?P<name>.+)')
BOOKMARK = re.compile(r'(\d+):(\d+)(?:[-–](\d+))?')
NUMBER = re.compile(r'^[^A-Za-z0-9]*(?:[Ss]\s*)?([0-9IlLOSZoqQ](?:\s*[0-9IlLOSZoqQ]){0,2})\s*[.,_\-:;]\s*(.*)')
NUMERAL = str.maketrans('IlLOoSZqQ', '111005299')
MULTIPLE_CHAPTER_START = {953: 316, 954: 341, 955: 339, 956: 332, 957: 320}
# The body continues past the final bookmark for these chapters.
OUTLINE_CORRECTIONS = {5: 121, 106: 5}
# Five verses whose printed numbers are unreadable in both the text layer and the OCR.
# Each was checked against the scanned page: the later verse opens at `split_at`, and
# `trim` removes the scan debris that sat between the two verses.
MANUAL_SPLITS = (
    dict(chapter=51, verse=4, split_at='And then by the angels', trim=''),
    dict(chapter=51, verse=8, split_at='Truly you are discordant', trim=''),
    dict(chapter=56, verse=2, split_at='None can say', trim='-d.'),
    dict(chapter=79, verse=4, split_at='Then they advance', trim=''),
    dict(chapter=89, verse=11, split_at='Who transgressed', trim=' 0123456789.'),
)
SENTENCE_END = re.compile(r'''[.?!;:'’”"]\s*$''')
SENTENCE_START = re.compile(r'''^[“‘'"]?[A-Z]''')


@dataclass(frozen=True)
class Line:
    text: str
    y: float
    page: int


def outline(document):
    names = {}
    starts = defaultdict(list)
    ranges = defaultdict(list)
    end_page = None
    for level, caption, page in document.get_toc():
        match = TITLE.fullmatch(caption)
        if level == 1 and match:
            chapter = int(match['number'])
            names[chapter] = match['name']
            starts[page].append(chapter)
        elif level == 2 and (match := BOOKMARK.fullmatch(caption)):
            chapter, first, last = match.groups()
            ranges[(int(chapter), page)].append((int(first), int(last or first)))
        elif level == 1 and caption == 'Prayer':
            end_page = page - 1
    if set(names) != set(range(1, 115)) or end_page is None:
        raise ValueError('The PDF does not have the expected Sher Ali chapter outline.')
    return names, starts, ranges, end_page


def page_lines(page, number):
    """Read left-column English glyphs and discard the smaller footnote type."""
    flags = pymupdf.TEXTFLAGS_RAWDICT & ~pymupdf.TEXT_PRESERVE_IMAGES
    fragments = []
    for block in page.get_text('rawdict', flags=flags)['blocks']:
        for line in block.get('lines', []):
            for span in line['spans']:
                if not 8.01 <= span['size'] <= 10.6:
                    continue
                glyphs = []
                for char in span['chars']:
                    left, _, right, _ = char['bbox']
                    center = (left + right) / 2
                    if 37.15 <= center <= 171.0 and char['origin'][1] <= 495:
                        glyphs.append(char)
                if glyphs:
                    fragments.append((glyphs[0]['origin'][1], glyphs))

    rows = []
    for y, glyphs in sorted(fragments, key=lambda fragment: fragment[0]):
        if rows and y - rows[-1][0] < 2.1:
            rows[-1][1].extend(glyphs)
        else:
            rows.append((y, glyphs.copy()))

    for y, glyphs in rows:
        if y < 65:
            continue
        parts = []
        previous = None
        for glyph in sorted(glyphs, key=lambda item: item['bbox'][0]):
            char = glyph['c']
            left, _, right, _ = glyph['bbox']
            if previous is not None and abs(left - previous[0]) < .28 and char == previous[2]:
                continue  # The OCR overlay can contain the same glyph twice.
            if previous is not None and left - previous[1] > 1.55 and parts[-1] != ' ':
                parts.append(' ')
            parts.append(char)
            previous = (left, right, char)
        text = ' '.join(''.join(parts).split())
        if re.search(r'[A-Za-z]', text) and not re.fullmatch(r'R\s*\.\s*\d+\s*[.]?', text):
            yield Line(text, y, number)


def english_ocr_lines(page, number, tessdata):
    """Cross-check ambiguous columns by recognizing their printed English again."""
    lower = 493
    band_top = 328 if number in MULTIPLE_CHAPTER_START else 115
    band = page.get_pixmap(clip=pymupdf.Rect(39, band_top, 324, 493), colorspace=pymupdf.csGRAY)
    width = band.width
    pixels = band.samples
    for row in range(band.height):
        darkness = sum(pixel < 175 for pixel in pixels[row * width:(row + 1) * width])
        if darkness > width * .82:
            lower = band_top + row - 2
            break

    clip = pymupdf.Rect(31, 63, 171.5, lower)
    pixmap = page.get_pixmap(matrix=pymupdf.Matrix(3.25, 3.25), clip=clip, colorspace=pymupdf.csRGB)
    words_pdf = pixmap.pdfocr_tobytes(language='eng', tessdata=str(tessdata))
    with pymupdf.open('pdf', words_pdf) as transcript:
        ocr_page = transcript[0]
        scale = clip.height / ocr_page.rect.height
        words = [(clip.y0 + (top + bottom) / 2 * scale, left, text)
                 for left, top, _, bottom, text, *_ in ocr_page.get_text('words')]

    rows = []
    for y, left, text in sorted(words):
        if rows and y - rows[-1][0] <= 3.4:
            rows[-1][1].append((left, text))
        else:
            rows.append((y, [(left, text)]))
    for y, words in rows:
        text = ' '.join(text for _, text in sorted(words))
        if re.search(r'[A-Za-z]', text) and not re.fullmatch(r'R\s*\.\s*\d+\s*[.]?', text):
            yield Line(text, y + 4, number)


def chapters(document, starts, end_page, replacements):
    chapter = None
    for number in range(min(starts), end_page + 1):
        openings = starts.get(number, [])
        lines = replacements.get(number)
        if lines is None:
            lines = page_lines(document[number - 1], number)
        if not openings:
            for line in lines:
                yield chapter, line
            continue
        split = MULTIPLE_CHAPTER_START.get(number)
        if len(openings) != (2 if split else 1):
            raise ValueError(f'Unexpected chapter boundary on PDF page {number}.')
        for line in lines:
            if line.y < 101:
                continue  # The chapter title and bilingual banner occupy this region.
            if split is not None and split - 39 < line.y < split + 12:
                continue  # A second chapter banner separates the two English columns.
            yield openings[int(split is not None and line.y >= split + 12)], line
        chapter = openings[-1]


def marker(line, previous):
    match = NUMBER.match(line.text)
    if not match:
        return None
    label, opening = match.groups()
    cleaned = label.translate(NUMERAL).replace(' ', '')
    if cleaned.isdigit():
        value = int(cleaned)
        expected = previous + 1
        # The scan sometimes reads a starred initial 1 as q, or drops the
        # leading numeral altogether. Recover it only when sequence agrees.
        if label[0] in 'qQ' and int('1' + cleaned[1:]) == expected:
            return expected, opening
        if 0 < value < previous and str(expected).endswith(cleaned):
            return expected, opening
        return value, opening
    return None


def verse_text(lines):
    pieces = [line.text.strip() for line in lines if line.text.strip()]
    text = ' '.join(pieces)
    # The source uses an explicit hyphen over a few typographic line breaks.
    return re.sub(r'(?<=\w)- (?=[a-z])', '-', text)


def split_missing(body, count):
    """Cut a merged verse where a lost number leaves a sentence boundary.

    Only called when the verse sequence proves that `count` numbers are missing, so the
    cuts are taken at the sentence starts with the widest vertical gap (a paragraph break).
    """
    candidates = [index for index in range(1, len(body))
                  if SENTENCE_END.search(body[index - 1].text) and SENTENCE_START.match(body[index].text)]

    def gap(index):
        same_page = body[index].page == body[index - 1].page
        return body[index].y - body[index - 1].y if same_page else 15

    cuts = sorted(sorted(candidates, key=gap, reverse=True)[:count])
    pieces = []
    start = 0
    for cut in cuts + [len(body)]:
        pieces.append(body[start:cut])
        start = cut
    return pieces


def extract(document, replacements=None):
    replacements = replacements or {}
    names, starts, ranges, end_page = outline(document)
    grouped = defaultdict(list)
    for chapter, line in chapters(document, starts, end_page, replacements):
        grouped[chapter].append(line)
    verses = []
    missing_references = []
    unexpected_markers = []
    recovered = []

    def bookmark_end(chapter):
        values = [last for (c, _), markers in ranges.items() if c == chapter for _, last in markers]
        return OUTLINE_CORRECTIONS.get(chapter, max(values))

    for chapter, lines in grouped.items():
        previous = 0
        body = []
        limit = bookmark_end(chapter)

        def emit(number, piece, flags=()):
            row = dict(corpus='q', book=names[chapter], chapter=chapter, verse=number,
                       text=verse_text(piece), pages=sorted({line.page for line in piece}))
            if flags:
                row['flags'] = list(flags)
            verses.append(row)

        def finish(upcoming):
            """Write the open verse, plus any verses whose printed numbers the scan lost."""
            nonlocal previous
            if not (previous and body):
                return
            lost = upcoming - previous - 1
            pieces = split_missing(body, lost) if lost > 0 else [body]
            flag = [] if len(pieces) == 1 else ['verse number recovered from sentence boundary']
            for offset, piece in enumerate(pieces):
                emit(previous + offset, piece, flag)
                if offset:
                    recovered.append(dict(chapter=chapter, verse=previous + offset, page=piece[0].page))
            for number in range(previous + len(pieces), upcoming):
                missing_references.append(dict(chapter=chapter, verse=number, page=body[-1].page))

        for line in lines:
            result = marker(line, previous)
            if result is not None:
                value, opening = result
                if previous < value <= limit + 2 and value - previous <= 12:
                    finish(value)
                    previous = value
                    body = [Line(opening, line.y, line.page)]
                    continue
                if value > 0:
                    unexpected_markers.append(dict(chapter=chapter, previous=previous, value=value,
                                                   page=line.page, y=round(line.y, 2), text=line.text[:100]))
            if previous:
                body.append(line)
        finish(limit + 1)

    audits = [{'corpus': 'q', 'source': SOURCE, 'sourcePages': document.page_count,
               'bodyPages': [min(starts), end_page], 'chapters': len(names), 'verses': len(verses),
               'numbering': 'Printed Sher Ali numbers; the opening formula is numbered in this edition.',
               'missingReferences': missing_references, 'unexpectedMarkers': unexpected_markers,
               'recoveredByLayout': recovered,
               'secondaryOcrPages': sorted(replacements)}]
    return {'verses': verses, 'audits': audits}


def apply_manual_splits(result):
    """Split the verses listed in MANUAL_SPLITS and drop the matching missing-reference entries."""
    rows = {(row['chapter'], row['verse']): row for row in result['verses']}
    audit = result['audits'][0]
    for fix in MANUAL_SPLITS:
        row = rows.get((fix['chapter'], fix['verse']))
        if row is None or fix['split_at'] not in row['text'] or (fix['chapter'], fix['verse'] + 1) in rows:
            continue  # Already read correctly, or the source reading has changed.
        index = row['text'].index(fix['split_at'])
        left = row['text'][:index].rstrip(fix['trim'] + ' ') if fix['trim'] else row['text'][:index].rstrip()
        row['flags'] = row.get('flags', []) + ['verse split by manual correction']
        rows[(fix['chapter'], fix['verse'] + 1)] = dict(
            row, verse=fix['verse'] + 1, text=row['text'][index:].strip(), flags=['verse split by manual correction'])
        row['text'] = left
        audit['missingReferences'] = [item for item in audit['missingReferences']
                                      if (item['chapter'], item['verse']) != (fix['chapter'], fix['verse'] + 1)]
    result['verses'] = [rows[key] for key in sorted(rows)]
    audit['verses'] = len(result['verses'])
    return result


def merge_by_chapter(base, alternate):
    """Keep, for every chapter, the reading that loses fewer verse numbers (ties keep the base)."""
    def lost(result):
        counts = defaultdict(int)
        for item in result['audits'][0]['missingReferences']:
            counts[item['chapter']] += 1
        return counts

    base_lost, alternate_lost = lost(base), lost(alternate)
    chapters_from_alternate = {chapter for chapter in alternate_lost.keys() | base_lost.keys()
                               if alternate_lost[chapter] < base_lost[chapter]}
    verses = [row for row in base['verses'] if row['chapter'] not in chapters_from_alternate]
    verses += [row for row in alternate['verses'] if row['chapter'] in chapters_from_alternate]
    verses.sort(key=lambda row: (row['chapter'], row['verse']))

    def from_chosen(key):
        return [item for item in base['audits'][0][key] if item['chapter'] not in chapters_from_alternate] +                [item for item in alternate['audits'][0][key] if item['chapter'] in chapters_from_alternate]

    audit = dict(base['audits'][0], verses=len(verses), secondaryOcrChapters=sorted(chapters_from_alternate),
                 secondaryOcrPages=alternate['audits'][0]['secondaryOcrPages'])
    for key in ('missingReferences', 'unexpectedMarkers', 'recoveredByLayout'):
        audit[key] = from_chosen(key)
    return {'verses': verses, 'audits': [audit]}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('directory', type=Path)
    cli.add_argument('--tessdata', type=Path, help='Directory containing the optional eng.traineddata OCR model.')
    args = cli.parse_args()
    sys.stdout.reconfigure(encoding='utf8')
    with pymupdf.open(args.directory / SOURCE) as document:
        result = extract(document)
        if args.tessdata:
            questionable = result['audits'][0]['missingReferences']
            pages = {item['page'] for item in questionable}
            _, _, _, end_page = outline(document)
            pages.update(page - 1 for page in list(pages) if page > 17)
            pages.update(page + 1 for page in list(pages) if page < end_page)
            replacements = {page: list(english_ocr_lines(document[page - 1], page, args.tessdata))
                            for page in sorted(pages)}
            result = merge_by_chapter(result, extract(document, replacements))
        result = apply_manual_splits(result)
        json.dump(result, sys.stdout, ensure_ascii=False, separators=(',', ':'))


if __name__ == '__main__':
    main()
