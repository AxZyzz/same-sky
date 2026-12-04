# Scripture Atlas

Scripture Atlas is a verse-cited 3D explorer for the Old Testament, New Testament, and Qur’an. The charity pilot presents five comparisons across nine passages. You can follow a highlighted path, read the verses side by side, change editions, and download the JSON-LD graph.

## Run locally

```sh
npm ci
npm run dev
```

`npm run build` validates the dataset and writes a self-contained static site to `dist`. Use `npm run preview` to inspect that build.

## Source coverage

The edition catalog indexes eBible, QuranEnc, and Quran.com source records alongside all 20 canonical Arabic transmissions. Provider inventories overlap and include partial texts or translation resources. Catalog records link to the providers. The charity pack contains cited excerpts from ten Hebrew, Greek, Arabic, and English textual sources.

The Qur’an’s pilot passage IDs use Ḥafṣ verse numbering. The Warsh receipts show their own numbers, including Warsh 2:270 for the passage indexed at Ḥafṣ 2:271. Further readings need edition-specific alignments and source links. Bible editions can also use different book selections and verse numbering.

## Add or review data

- `data/charity.json` records the scoped comparisons and the exact verses supporting each observation.
- `scripts/refresh_sources.py` reads the publishers’ structured formats and writes the catalog, JSON-LD, and verbatim evidence fingerprint file. Run `npm run data:refresh` with Python and Internet access, then run `npm run verify`. Inspect upstream text and version changes alongside the editorial claims before publishing the refreshed pack.
- `public/data/ontology.json` declares the node classes, relation types, and publication states.
- `review/pending.json` holds inferred claims for manual review. The website serves the verified graph from `public/data/charity.jsonld`. The validator checks citation completeness, text fingerprints, linked types, and exclusion of pending claims. The editorial observations are reviewed against the verses when the pack is curated.

The JSON-LD format and review workflow are informed by [KumoKG](https://github.com/HimanshuMohanty-Git24/kumokg). The path and comparison experience takes inspiration from [Viśvarūpa](https://visvarupa.vercel.app/).

## Passage sources

- World English Bible, American Standard Version, Westminster Leningrad Codex, and the SBL Greek New Testament. Edition versions and terms are linked in each passage. [eBible](https://ebible.org/Scriptures/copyright.php)
- Translation by Talal Itani, ClearQuran.com. [ClearQuran credits and reuse terms](https://clearquran.com/download/)
- English Translation by Rowwad Translation Center, QuranEnc.com. The edition panel includes the recorded version and source footnotes. [QuranEnc reuse terms](https://quranenc.com/en/home/api/)
- Tanzil Uthmani Arabic text. The unmodified copyright notice accompanies the graph. [Tanzil Project](https://tanzil.net/) · [Text terms](https://tanzil.net/docs/text_license)
- Warsh Muṣḥaf al-Madīnah, King Fahd Glorious Qur’an Printing Complex, edition 2.1. [Official archive mirror](https://cdn.quran.ws/KFGQPC/resources/quran-dev/uthmanic-warsh/UthmanicWarsh_v2-1.zip) · [Warsh page viewer](https://pdf.quran.ws/warsh/) · [Usage terms](https://quran.ws/docs/reference/licensing/)
