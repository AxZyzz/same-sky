"""Meaning-based matching: embed every verse with a small sentence model and link close neighbours.

Model: sentence-transformers/all-MiniLM-L6-v2 (ONNX), kept in scripts/models/. It measures topical and
semantic closeness of English text. It does not know theology, so these links are labelled as automatic.
"""

from hashlib import sha256
from pathlib import Path
import sys

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
MODEL = ROOT / 'scripts' / 'models' / 'model.onnx'
TOKENIZER = ROOT / 'scripts' / 'models' / 'tokenizer.json'
CACHE = ROOT / 'data' / 'cache'
MIN_WORDS = 6
BATCH = 64


def embed_texts(texts):
    import onnxruntime
    from tokenizers import Tokenizer

    tokenizer = Tokenizer.from_file(str(TOKENIZER))
    tokenizer.enable_truncation(max_length=128)
    tokenizer.enable_padding(length=None)
    session = onnxruntime.InferenceSession(str(MODEL), providers=['CPUExecutionProvider'])
    wanted = {item.name for item in session.get_inputs()}
    order = sorted(range(len(texts)), key=lambda index: len(texts[index]))  # Similar lengths pad less.
    vectors = np.zeros((len(texts), 384), dtype=np.float32)
    for start in range(0, len(order), BATCH):
        batch = order[start:start + BATCH]
        encoded = tokenizer.encode_batch([texts[index] for index in batch])
        inputs = {'input_ids': np.array([item.ids for item in encoded], dtype=np.int64),
                  'attention_mask': np.array([item.attention_mask for item in encoded], dtype=np.int64)}
        if 'token_type_ids' in wanted:
            inputs['token_type_ids'] = np.zeros_like(inputs['input_ids'])
        hidden = session.run(None, inputs)[0]
        mask = inputs['attention_mask'][..., None].astype(np.float32)
        pooled = (hidden * mask).sum(axis=1) / np.maximum(mask.sum(axis=1), 1e-9)
        pooled /= np.maximum(np.linalg.norm(pooled, axis=1, keepdims=True), 1e-9)
        vectors[batch] = pooled
        if (start // BATCH) % 50 == 0:
            print(f'  embedded {start + len(batch):,}/{len(texts):,}', file=sys.stderr, flush=True)
    return vectors


def embeddings(records):
    """Vectors for every verse, cached by a digest of the verse text."""
    digest = sha256('\n'.join(row.text for row in records).encode('utf-8')).hexdigest()[:16]
    path = CACHE / f'embeddings-{digest}.npy'
    if path.exists():
        return np.load(path).astype(np.float32)
    vectors = embed_texts([row.text for row in records])
    CACHE.mkdir(parents=True, exist_ok=True)
    np.save(path, vectors.astype(np.float16))
    return vectors


def meaning_links(records, vectors, across=3, within=2, threshold=0.65, neighbourhood=4, chunk=1500):
    """Pairs of verses whose meaning is close.

    For each verse keep its best `across` neighbours in every other text and best `within` in its own text
    (skipping the surrounding verses of the same chapter), when the cosine similarity reaches `threshold`.
    """
    usable = np.array([not row.needs_review and len(row.words) >= MIN_WORDS for row in records])
    worlds = np.array([row.corpus for row in records])
    chapters = np.array([hash((row.book_id, row.chapter)) for row in records])
    numbers = np.array([row.verse for row in records])
    pairs = {}
    for world in sorted(set(worlds)):
        members = np.flatnonzero((worlds == world) & usable)
        block = vectors[members]
        for start in range(0, len(usable), chunk):
            rows = np.arange(start, min(start + chunk, len(usable)))
            rows = rows[usable[rows]]
            if not len(rows):
                continue
            scores = vectors[rows] @ block.T
            same = worlds[rows] == world
            for position, row in enumerate(rows):
                limit = within if same[position] else across
                line = scores[position]
                if same[position]:
                    near = (chapters[members] == chapters[row]) & (np.abs(numbers[members] - numbers[row]) <= neighbourhood)
                    line = np.where(near, -1, line)
                best = np.argpartition(-line, limit)[:limit + 1 if same[position] else limit]
                for index in best:
                    value = float(line[index])
                    other = int(members[index])
                    if value >= threshold and other != row:
                        key = (min(row, other), max(row, other))
                        pairs[key] = max(pairs.get(key, 0), value)
    return sorted((left, right, round(value, 3)) for (left, right), value in pairs.items())
