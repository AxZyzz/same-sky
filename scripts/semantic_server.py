"""A small local server for searching verses by meaning, and for the Ask panel.

GET /api/semantic?q=there+is+only+one+God&k=30 returns the verses whose meaning is closest to the query:
{"query": ..., "ms": ..., "results": [[verse id, similarity, text id], ...]}  (best first).
`npm run dev` starts it automatically. Run it alone with `npm run search`.

GET /api/ask?q=I%27m+stressed+about+my+exam answers a plain-language question without any text-writing model:
it matches the question to hand-made life themes (data/ask-themes.json) by meaning, then picks the closest verses
from each text, with pinned verses first. The answer is verses and their references, never invented sentences.

It reuses the verse vectors cached by the build (data/cache) and the same sentence model, so the first start
needs a finished `npm run data:build`. It listens on 127.0.0.1 only.
"""

import argparse
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
from threading import Lock
from time import perf_counter
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import meaning  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
SEARCH = ROOT / 'public' / 'data' / 'worlds' / 'search.json'
THEMES = ROOT / 'data' / 'ask-themes.json'
LOCK = Lock()
WORLDS = ('ot', 'nt', 'q')
SAFETY = re.compile(r"\b(kill myself|suicide|suicidal|end my life|end it all|self[- ]harm|hurt myself|want to die|don't want to live|dont want to live)\b", re.I)



def normalise(reference):
    return re.sub(r'\s+', ' ', re.sub(r"[’']", '', reference).lower()).strip()


class Ask:
    """Matches a plain-language question to curated themes, then to verses, all by meaning and a hand-made list."""

    def __init__(self, vectors, rows):
        self.vectors = vectors
        self.worlds = np.array([row[1] for row in rows])
        references = {normalise(row[0]): index for index, row in enumerate(rows)}
        document = json.loads(THEMES.read_text(encoding='utf-8'))
        self.themes = document['themes']
        missing = []
        for theme in self.themes:
            theme['about_vector'] = meaning.embed_texts([theme['about']], quiet=True)[0]
            theme['query_vectors'] = meaning.embed_texts(theme['queries'], quiet=True)
            ids = []
            for pin in theme['pins']:
                index = references.get(normalise(pin))
                if index is None:
                    missing.append(pin)
                else:
                    ids.append(index)
            theme['pin_ids'] = ids
            theme['trigger_patterns'] = [re.compile(r'\b' + re.escape(word), re.I) for word in theme['triggers']]
        if missing:
            print(f'Pins not found: {missing}', file=sys.stderr, flush=True)

    def pick(self, scores, allowed, count, used):
        """The best `count` verses per text among `allowed` ids, skipping ones already used."""
        chosen = {world: [] for world in WORLDS}
        for index in sorted(allowed, key=lambda i: -scores[i]):
            world = str(self.worlds[index])
            if index in used or len(chosen[world]) >= count:
                continue
            chosen[world].append(index)
            if all(len(chosen[w]) >= count for w in WORLDS):
                break
        return chosen

    def answer(self, question, per=4):
        question = question.replace('’', "'").replace('‘', "'")
        vector = meaning.embed_texts([question], quiet=True)[0]
        by_user = self.vectors @ vector
        ranked = []
        for theme in self.themes:
            hits = sum(1 for pattern in theme['trigger_patterns'] if pattern.search(question))
            score = float(theme['about_vector'] @ vector) + min(0.3, 0.12 * hits)
            ranked.append((score, theme, hits))
        ranked.sort(key=lambda item: -item[0])
        top = ranked[0][0]
        # A theme counts when its meaning is close, or when the question uses one of its words and is at least loosely related.
        chosen = [(score, theme) for score, theme, hits in ranked[:4] if (score >= 0.40 and score >= top - 0.15) or (hits and score >= 0.30)][:3]
        used = set()
        themes = []
        for score, theme in chosen:
            by_theme = (self.vectors @ theme['query_vectors'].T).max(axis=1)
            pinned = set(theme['pin_ids'])
            candidates = pinned | set(np.argpartition(-by_theme, 60)[:60].tolist())
            combined = 0.3 * by_user + 0.7 * by_theme
            for index in pinned:
                combined[index] += 0.15
            allowed = [i for i in candidates if i in pinned or (by_theme[i] >= 0.55 and combined[i] >= 0.5)]
            picked = self.pick(combined, allowed, per, used)
            for world in WORLDS:
                used.update(picked[world])
            themes.append({
                'id': theme['id'], 'label': theme['label'], 'summary': theme['summary'], 'match': round(score, 2),
                'verses': {world: [{'id': int(i), 'score': round(float(combined[i]), 3), 'pinned': i in pinned} for i in picked[world]]
                           for world in WORLDS}})
        fallback = None
        if not themes:
            allowed = np.argpartition(-by_user, 200)[:200].tolist()
            picked = self.pick(by_user, [i for i in allowed if by_user[i] >= 0.3], per, set())
            fallback = {world: [{'id': int(i), 'score': round(float(by_user[i]), 3), 'pinned': False} for i in picked[world]] for world in WORLDS}
        return {'question': question, 'safety': bool(SAFETY.search(question)), 'themes': themes, 'fallback': fallback}


def load():
    rows = json.loads(SEARCH.read_text(encoding='utf-8'))
    records = [SimpleNamespace(corpus=row[1], text=row[3]) for row in rows]
    vectors = meaning.embeddings(records)
    worlds = np.array([row[1] for row in rows])
    return vectors, worlds, rows


def make_handler(vectors, worlds, ask):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, status, body):
            data = json.dumps(body, ensure_ascii=False).encode('utf-8')
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            url = urlparse(self.path)
            if url.path == '/api/semantic/health':
                self.reply(200, {'ok': True, 'verses': int(len(vectors))})
                return
            if url.path == '/api/ask':
                question = ' '.join(parse_qs(url.query).get('q', [''])[0].split())[:400]
                if len(question) < 3:
                    self.reply(400, {'error': 'question too short'})
                    return
                started = perf_counter()
                with LOCK:
                    body = ask.answer(question)
                body['ms'] = round((perf_counter() - started) * 1000)
                self.reply(200, body)
                return
            if url.path != '/api/semantic':
                self.reply(404, {'error': 'not found'})
                return
            params = parse_qs(url.query)
            query = ' '.join(params.get('q', [''])[0].split())[:300]
            if len(query) < 3:
                self.reply(400, {'error': 'query too short'})
                return
            try:
                count = max(1, min(int(params.get('k', ['30'])[0]), 100))
            except ValueError:
                count = 30
            started = perf_counter()
            with LOCK:
                vector = meaning.embed_texts([query], quiet=True)[0]
            scores = vectors @ vector
            order = np.argpartition(-scores, count)[:count]
            order = order[np.argsort(-scores[order])]
            results = [[int(i), round(float(scores[i]), 3), str(worlds[i])] for i in order]
            self.reply(200, {'query': query, 'ms': round((perf_counter() - started) * 1000), 'results': results})

    return Handler


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=5191)
    args = parser.parse_args()
    vectors, worlds, rows = load()
    meaning.embed_texts(['warm up'], quiet=True)  # Load the model now, not on the first search.
    ask = Ask(vectors, rows)
    server = ThreadingHTTPServer(('127.0.0.1', args.port), make_handler(vectors, worlds, ask))
    print(f'Meaning search ready on http://127.0.0.1:{args.port} ({len(vectors):,} verses)', flush=True)
    server.serve_forever()


if __name__ == '__main__':
    main()
