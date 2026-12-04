"""Extract English verses and PDF page evidence from the supplied KJV PDFs."""

import argparse
from collections import Counter, defaultdict, deque
import hashlib
import json
from pathlib import Path
import re
import sys

import pymupdf


SOURCES = (
    ("ot", "KJVold.pdf", 759, 39, 929, 23_145),
    ("nt", "KJVnew.pdf", 229, 27, 260, 7_957),
)
VERSE_MARKER = re.compile(r"([0-9]{1,3}):([0-9]{1,3})")
SPACED_BOOK = re.compile(r"^([123])(?=[A-Z])")
HYPHENATED_WRAP = re.compile(r"(?<=[A-Za-z])-\s*\n\s*(?=[A-Za-z])")
BODY_FONTS = {"Times-Roman", "Times-Italic"}
TEXT_FLAGS = pymupdf.TEXTFLAGS_DICT & ~pymupdf.TEXT_PRESERVE_IMAGES


def clean_verse(parts):
    # Keep printed hyphens when a compound word runs over to another line.
    return " ".join(HYPHENATED_WRAP.sub("-", "".join(parts)).split())


def extract(path, corpus, expected_pages, expected_books, expected_chapters, expected_verses):
    verses = []
    chapter_counts = Counter()
    marker_pages = set()
    scripture_pages = set()
    active = None
    parts = []
    book = None

    def finish_verse():
        if active is None:
            return
        text = clean_verse(parts)
        if not text:
            raise ValueError(f"{path.name}: empty verse at {active['book']} {active['chapter']}:{active['verse']}")
        active["text"] = text
        verses.append(active)

    def problem(page_number, message):
        raise ValueError(f"{path.name}, PDF page {page_number}: {message}")

    with pymupdf.open(path) as document:
        if len(document) != expected_pages:
            raise ValueError(f"{path.name}: expected {expected_pages} PDF pages, found {len(document)}")

        starts = defaultdict(deque)
        for level, title, page_number in document.get_toc():
            if level == 1 and title != "Title Page":
                starts[page_number].append(SPACED_BOOK.sub(r"\1 ", title))
        if sum(map(len, starts.values())) != expected_books:
            raise ValueError(f"{path.name}: the book bookmarks do not match the supplied edition")

        first_scripture_page = min(starts)
        for page_index in range(first_scripture_page - 1, len(document)):
            number = page_index + 1
            pending = starts.get(number, deque())
            page = document[page_index]
            # The PDF stores full left-column blocks before the right column.
            for block in page.get_text("dict", flags=TEXT_FLAGS, sort=False)["blocks"]:
                for line in block.get("lines", []):
                    line_has_current_text = False
                    for span in line["spans"]:
                        raw = span["text"]
                        size = round(span["size"], 1)
                        font = span["font"]
                        if size == 10.0 and font == "Times-Roman" and raw.strip():
                            match = VERSE_MARKER.fullmatch(raw.strip())
                            if not match:
                                problem(number, f"unrecognized verse marker {raw!r}")
                            chapter, verse = map(int, match.groups())
                            if (chapter, verse) == (1, 1):
                                if not pending:
                                    problem(number, "first verse of a book has no matching bookmark")
                                book = pending.popleft()
                            else:
                                if active is None:
                                    problem(number, "verse appears before the first book")
                                last_chapter = active["chapter"]
                                last_verse = active["verse"]
                                expected = (last_chapter + 1, 1) if verse == 1 else (last_chapter, last_verse + 1)
                                if (chapter, verse) != expected:
                                    problem(
                                        number,
                                        f"discontinuous numbering in {book}: expected {expected[0]}:{expected[1]}, found {chapter}:{verse}",
                                    )
                            finish_verse()
                            active = {"corpus": corpus, "book": book, "chapter": chapter, "verse": verse, "pages": [number]}
                            parts = []
                            line_has_current_text = False
                            marker_pages.add(number)
                            if verse == 1:
                                chapter_counts[book] += 1
                        elif size == 13.0 and font in BODY_FONTS:
                            if active is None:
                                if raw.strip():
                                    problem(number, "scripture text appears before its verse marker")
                                continue
                            parts.append(raw)
                            if raw.strip():
                                line_has_current_text = True
                                scripture_pages.add(number)
                                if active["pages"][-1] != number:
                                    active["pages"].append(number)
                        elif raw.strip() and not (
                            size == 12.0 and font == "Times-Italic"
                            or size in {14.0, 21.0, 24.0} and font == "Times-Bold"
                        ):
                            problem(number, f"unrecognized source style {size:g}pt {font} for {raw!r}")
                    if line_has_current_text:
                        parts.append("\n")
            if pending:
                problem(number, f"bookmark has no opening verse: {', '.join(pending)}")
        finish_verse()

    actual_counts = len(verses), len(chapter_counts), sum(chapter_counts.values())
    if actual_counts != (expected_verses, expected_books, expected_chapters):
        raise ValueError(f"{path.name}: expected {expected_verses} verses in {expected_chapters} chapters across {expected_books} books")
    if len({(row["book"], row["chapter"], row["verse"]) for row in verses}) != len(verses):
        raise ValueError(f"{path.name}: duplicate verse references")
    if len(scripture_pages) != expected_pages - first_scripture_page + 1:
        raise ValueError(f"{path.name}: at least one scripture page has no extracted text")

    excluded = ["title page", "running headers", "book headings"]
    if corpus == "ot":
        excluded.append("Psalm headings")
    audit = {
        "corpus": corpus,
        "file": path.name,
        "edition": "King James Version",
        "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "pdfPages": expected_pages,
        "scripturePages": len(scripture_pages),
        "pagesWithVerseMarkers": len(marker_pages),
        "books": len(chapter_counts),
        "chapters": sum(chapter_counts.values()),
        "verses": len(verses),
        "multiPageVerses": sum(len(row["pages"]) > 1 for row in verses),
        "excludedParatext": excluded,
        "ambiguities": [],
    }
    return verses, audit


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source_dir", type=Path, help="Directory containing KJVold.pdf and KJVnew.pdf")
    args = parser.parse_args()
    verses = []
    audits = []
    for corpus, filename, *expected in SOURCES:
        rows, audit = extract(args.source_dir / filename, corpus, *expected)
        verses.extend(rows)
        audits.append(audit)
    sys.stdout.reconfigure(encoding="utf-8")
    json.dump({"verses": verses, "audits": audits}, sys.stdout, ensure_ascii=False, separators=(",", ":"))
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
