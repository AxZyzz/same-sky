"""Stage the current scripture data and search model for a manual Netlify deploy."""

import json
import shutil

import numpy as np

import meaning
from semantic_server import Ask, ROOT, WORLDS, load


def stage_data():
    public = ROOT / 'public'
    pack = public / 'data' / 'worlds'
    sources = public / 'sources'
    dist = ROOT / 'dist'
    manifest = json.loads((pack / 'index.json').read_text(encoding='utf-8'))
    pdfs = {world['file'] for world in manifest['worlds'] if world['file'].endswith('.pdf')}
    for name in pdfs:
        if not (sources / name).is_file():
            raise FileNotFoundError(f'Missing source PDF: {name}')
    for world in manifest['worlds']:
        for book in world['books']:
            for chapter in book['chapters']:
                if not (pack / chapter['path']).is_file():
                    raise FileNotFoundError(f"Missing chapter: {chapter['path']}")
    for name in ('search.json', 'atlas.json', 'entities.json', 'entity-graph.json', 'scripture-worlds.zip'):
        if not (pack / name).is_file():
            raise FileNotFoundError(f'Missing scripture pack file: {name}')
    shutil.copytree(pack, dist / 'data' / 'worlds', dirs_exist_ok=True)
    (dist / 'sources').mkdir(exist_ok=True)
    for name in pdfs:
        shutil.copy2(sources / name, dist / 'sources' / name)


def prepare_search():
    # Reuse the Python server's exact model, cached verse embeddings and theme definitions.
    vectors, worlds, rows = load()
    ask = Ask(vectors, rows)
    themes = []
    for theme in ask.themes:
        scores = (vectors @ theme['query_vectors'].T).max(axis=1)
        pins = set(theme['pin_ids'])
        candidates = pins | set(np.argpartition(-scores, 60)[:60].tolist())
        themes.append({
            **{field: theme[field] for field in ('id', 'label', 'summary', 'triggers')},
            'about': theme['about_vector'].tolist(),
            'candidates': [[index, float(scores[index]), index in pins] for index in sorted(candidates)],
        })

    directory = ROOT / 'netlify' / 'search-assets'
    directory.mkdir(parents=True, exist_ok=True)
    vectors.astype('<f2').tofile(directory / 'verses.f16')
    index = {
        'worlds': ''.join(str(WORLDS.index(world)) for world in worlds),
        'themes': themes,
    }
    (directory / 'index.json').write_text(json.dumps(index, ensure_ascii=False), encoding='utf-8')
    shutil.copy2(meaning.MODEL, directory / 'model.onnx')
    shutil.copy2(meaning.TOKENIZER, directory / 'tokenizer.json')
    runtime = ROOT / 'node_modules' / 'onnxruntime-web' / 'dist'
    for name in ('ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'):
        shutil.copy2(runtime / name, directory / name)
    print(f'Pack and hosted search prepared for {len(rows):,} verses.')


def main():
    stage_data()
    prepare_search()


if __name__ == '__main__':
    try:
        main()
    except FileNotFoundError as error:
        raise SystemExit(f'{error}\nBuild the scripture data and install its model before deploying.') from error
