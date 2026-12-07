# Same Sky

Same Sky: a verse-cited comparative graph of the Old Testament (KJV), the New Testament (KJV) and the Qur’an (Marmaduke Pickthall’s 1930 translation, public domain). The repo holds the data pipeline and a browser app that reads its output.

## Run the app

```sh
npm ci
npm run data:build   # first time only, see below
npm run dev          # http://localhost:5190
npm run build        # static site in dist/
```

The app has three parts. **Read** browses the three texts by book and chapter; selecting a verse lists every connection grouped by text and kind, with the quoted words highlighted, a map of all its connections, and a link to the source page (PDF page for the KJV, quran.com for the Qur’an). **Search** takes words, names, a reference such as `john 3:16` (press `/` to focus it), or a whole sentence: it also lists verses **similar in meaning**, so “there is only one God” finds Deuteronomy 6:4, Mark 12:32, 1 Corinthians 8:6 and Qur’an 16:51. **Ask** (the gold button in the header) opens a chat panel on the right where you ask in plain language, for example “I’m finding it stressful studying for an exam”. No text-writing AI is involved: the question is matched by meaning to 24 hand-made life themes in `data/ask-themes.json` (stress, study, loneliness, parents, money, guilt and so on), and the answer is the closest verses from each of the Old Testament, New Testament and Qur’an, hand-picked ones first, each with its reference. A question that fits no theme gets the closest verses by meaning, labelled as leads. A self-harm phrase adds a short pointer to crisis help. You can light the answer up in the 3D universe or copy the references. Edit the themes file to add or change themes; no model is trained on it. Meaning search runs on a small local Python server (`scripts/semantic_server.py`, port 5191) that `npm run dev` starts for you; run it alone with `npm run search`. It reuses the verse vectors cached by `npm run data:build`, so build the data first. Press **Light up all matches in the 3D universe** under the meaning results to see every match (up to 100) glow in the Universe, brightest where the meaning is closest, with an arc from the sun to each one; the link `#/g/m/<query>` opens that view directly. A static `npm run build` site has no meaning search, because the model needs a server (or a 90 MB in-browser model). **Universe** is a 3D solar system of the texts: three orbits (Old Testament, New Testament, Qur’an), each book a cluster of its verses, and a sun made of every name. Arcs carry the connections between books; click a verse to draw an arc to every one of its connections, a book to see every book it touches, or a name to light up all its verses. Links are shareable: `#/v/<verse id>`, `#/e/<name>`, and in the Universe `#/g`, `#/g/v/<verse id>`, `#/g/b/<book>` and `#/g/e/<name>`.

`dist/` contains the KJV PDFs (public domain) and the full extracted text of all three books, all of which are public domain, so it can be published. Keep the Tanzil notice below with the Qur’an text.

The homepage at `/` introduces Same Sky and links to `/explore.html#/g`. Bookmarked reader and universe links at the old root hash routes open the corresponding view in the explorer.

## Deploy to Netlify

From a checkout with the generated scripture pack and model in place, run:

```sh
npm run build:netlify
npx netlify-cli deploy --no-build
# After checking the draft deploy:
npx netlify-cli deploy --no-build --prod
```

The Netlify build stages the English scripture pack, both Bible PDFs, the Obsidian vault, and the search assets. A Netlify function runs Ask and meaning search with the same model and verse embeddings as local development. Link the checkout to your Netlify project once with `npx netlify-cli link`. The generated data, original PDFs, and model are needed on the deployment machine and are omitted from the Git repository.

## Build the data

```sh
npm run data:build
```

This runs `python scripts/build_worlds.py ..` and expects `KJVold.pdf` and `KJVnew.pdf` (public-domain KJV PDFs) in the parent folder. It needs Python with `pymupdf`, `numpy`, `onnxruntime` and `tokenizers`. Downloaded files are git-ignored and must be in place before a build:

- `data/external/quran-pickthall.json`: `https://cdn.jsdelivr.net/gh/fawazahmed0/quran-api@1/editions/eng-mohammedmarmadu.json` (about 1.4 MB), Pickthall’s translation as served by the open quran-api project; the text is the Tanzil edition.
- `data/external/cross_references.txt`: unzip `https://a.openbible.info/data/cross-references.zip` (about 2 MB).
- `scripts/models/model.onnx` and `tokenizer.json`: from Hugging Face `sentence-transformers/all-MiniLM-L6-v2` (`onnx/model.onnx`, about 90 MB, and `tokenizer.json`).

The first build embeds every verse (about 10 minutes) and caches the vectors in `data/cache/`.

| Script | Does |
|--------|------|
| `ingest_kjv.py` | Extracts 31,102 KJV verses with PDF page evidence and checks book, chapter and verse counts. |
| `ingest_quran.py` | Loads the 6,236 Pickthall verses (114 chapters) and checks the counts. |
| `crossrefs.py` | Loads the OpenBible.info cross-references (CC-BY) and keeps pairs with 10 or more votes: about 40,000 OT and NT pairs. |
| `meaning.py` | Embeds every verse with a sentence model and links verses whose meaning is close (cosine 0.65 or higher). |
| `connections.py` | Finds people, places and groups, and links verses across texts that share names or distinctive vocabulary. |
| `build_worlds.py` | Combines everything, adds the curated links and writes the browser pack, the Obsidian vault and the audit. |

Qur’an verses use the standard Ḥafṣ numbering (2:255 is Ayat al-Kursi). Pickthall wrote in an archaic register close to the KJV (“Lo!”, “ye”, “unto”), which helps wording matches but means the meaning model and shared-word links should still be read with both verses open.

## Output

- **Obsidian notes** (about 40,000, `scripts/vault.py`): folder of notes with YAML frontmatter, unique file names and wikilinks only (text → book → chapter → verse, names, topics; every connection on both of its verses). Inside an Obsidian vault with a `.obsidian` folder above this project the build writes to `Personal/Learning/Same Sky/`; otherwise to `./vault`. Override with `python scripts/build_worlds.py .. --vault <folder>`. Ignore this project folder in the vault (`userIgnoreFilters`) so its code and PDFs stay off the graph.
- `public/data/worlds/index.json`: manifest, topics, relation kinds, counts.
- `public/data/worlds/books/*.json`: one file per chapter with verse text, PDF pages, topics, entities and links.
- `public/data/worlds/atlas.json`: connection counts between every two books, by kind, for the Universe arcs.
- `public/data/worlds/entities.json` and `entity-graph.json`: every name with its verses in each text, and which names appear together.
- `public/data/worlds/search.json`: every verse for full-text search.
- `public/data/worlds/scripture-worlds.zip` and `vault/`: an Obsidian vault with a note per verse, topic and entity.
- `data/import-audit.json`: extraction counts and source digests.

## Kinds of link

| Kind | Source |
|------|--------|
| quotation, shared event, shared teaching, contrast, explicit reference, related passage | Written by hand in `data/curated-links.json`. Both quotes and PDF pages are checked against the extracted text. |
| shared wording | Eight or more identical consecutive words. |
| shared name | The two verses name the same person, place or group (`data/entity-seeds.json` records spelling variants such as Abram/Abraham). |
| cross-reference | Imported from OpenBible.info. Bible verses only. |
| similar meaning | A sentence-embedding model scores the two verses as close. It finds topical closeness in English, not theological equivalence, and it is the only automatic link type that is not tied to exact words. Read both verses before relying on it. |
| shared distinctive words | Rare words the two verses share. This is a lexical match, not a claim about meaning. |

Names are matched by spelling. A name shared by several people (John, Joseph, Mary) is down-weighted and marked ambiguous. Identifications that rest on later tradition (Talut and Saul, Idris and Enoch) sit in `proposedIdentities` and the vault’s `Review/Pending.md`, and are never merged.

## Earlier charity pilot

`data/charity.json`, `public/data/charity.jsonld`, `scripts/refresh_sources.py` and `scripts/validate.mjs` hold the first pilot (five comparisons on charity). `npm run verify` still validates it.

## Credits

Qur’an text: translation by Marmaduke Pickthall (1930), from the Tanzil Project (https://tanzil.net), served by [quran-api](https://github.com/fawazahmed0/quran-api). Tanzil’s terms ask that the text is not altered and that Tanzil is credited. KJV text from the public-domain PDFs of Tri-County Church of Christ (christistheway.com). Cross-references from [OpenBible.info](https://www.openbible.info/labs/cross-references/), licensed CC-BY. Sentence model: `all-MiniLM-L6-v2` by sentence-transformers.

## Sources of the charity pilot excerpts

The earlier pilot (`data/charity.json`, `public/data/charity.jsonld`, `public/data/editions.json`) quotes short passages from the sources below. Each passage in the data links to its edition and terms.

- World English Bible, American Standard Version, Westminster Leningrad Codex, and the SBL Greek New Testament. [eBible](https://ebible.org/Scriptures/copyright.php)
- Translation by Talal Itani, ClearQuran.com. [ClearQuran credits and reuse terms](https://clearquran.com/download/)
- English Translation by Rowwad Translation Center, QuranEnc.com. [QuranEnc reuse terms](https://quranenc.com/en/home/api/)
- Tanzil Uthmani Arabic text. The unmodified copyright notice is in `public/data/tanzil-notice.txt`. [Tanzil Project](https://tanzil.net/) · [Text terms](https://tanzil.net/docs/text_license)
- Warsh Muṣḥaf al-Madīnah, King Fahd Glorious Qur’an Printing Complex, edition 2.1. [Official archive mirror](https://cdn.quran.ws/KFGQPC/resources/quran-dev/uthmanic-warsh/UthmanicWarsh_v2-1.zip) · [Usage terms](https://quran.ws/docs/reference/licensing/)
