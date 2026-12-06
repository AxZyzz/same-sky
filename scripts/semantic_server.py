"""A small local server for searching verses by meaning.

GET /api/semantic?q=there+is+only+one+God&k=30 returns the verses whose meaning is closest to the query:
{"query": ..., "ms": ..., "results": [[verse id, similarity, text id], ...]}  (best first).
`npm run dev` starts it automatically. Run it alone with `npm run search`.

It reuses the verse vectors cached by the build (data/cache) and the same sentence model, so the first start
needs a finished `npm run data:build`. It listens on 127.0.0.1 only.
"""

import argparse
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
LOCK = Lock()


def load():
    rows = json.loads(SEARCH.read_text(encoding='utf-8'))
    records = [SimpleNamespace(corpus=row[1], text=row[3]) for row in rows]
    vectors = meaning.embeddings(records)
    worlds = np.array([row[1] for row in rows])
    return vectors, worlds


def make_handler(vectors, worlds):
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
    vectors, worlds = load()
    meaning.embed_texts(['warm up'], quiet=True)  # Load the model now, not on the first search.
    server = ThreadingHTTPServer(('127.0.0.1', args.port), make_handler(vectors, worlds))
    print(f'Meaning search ready on http://127.0.0.1:{args.port} ({len(vectors):,} verses)', flush=True)
    server.serve_forever()


if __name__ == '__main__':
    main()
