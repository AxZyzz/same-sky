import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Tokenizer } from '@huggingface/tokenizers';
import * as ort from 'onnxruntime-web';

const ASSETS = resolve('netlify/search-assets');
const WORLDS = ['ot', 'nt', 'q'];
const DIMENSIONS = 384;
const SAFETY = /\b(kill myself|suicide|suicidal|end my life|end it all|self[- ]harm|hurt myself|want to die|don't want to live|dont want to live)\b/i;
const HEADERS = { 'Cache-Control': 'no-store' };

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = {
  mjs: pathToFileURL(resolve(ASSETS, 'ort-wasm-simd-threaded.mjs')),
  wasm: pathToFileURL(resolve(ASSETS, 'ort-wasm-simd-threaded.wasm')),
};
let runtime;

function readAsset(name) {
  return readFile(resolve(ASSETS, name));
}

function unpackVectors(buffer) {
  const halves = new Uint16Array(buffer.buffer, buffer.byteOffset, buffer.length / 2);
  const values = Float32Array.from({ length: 65536 }, (_, bits) => {
    const sign = (bits & 0x8000) ? -1 : 1;
    const exponent = (bits >> 10) & 31;
    const fraction = bits & 1023;
    return sign * (exponent ? (1 + fraction / 1024) * 2 ** (exponent - 15) : fraction * 2 ** -24);
  });
  return Float32Array.from(halves, (bits) => values[bits]);
}

async function loadRuntime() {
  const [index, tokens, vectors, model] = await Promise.all(
    ['index.json', 'tokenizer.json', 'verses.f16', 'model.onnx'].map(readAsset),
  );
  const { worlds, themes } = JSON.parse(index);
  if (vectors.length !== worlds.length * DIMENSIONS * 2) {
    throw new Error('Search vectors do not match the verse index');
  }
  const tokenizer = new Tokenizer(JSON.parse(tokens), {});
  const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
  return {
    tokenizer,
    session,
    worlds,
    vectors: unpackVectors(vectors),
    themes: themes.map((theme) => ({
      ...theme,
      patterns: theme.triggers.map((word) => new RegExp('\\b' + word.replace(/[.\u002a+?^\u0024{}()|[\]\\]/g, '\\$&'), 'i')),
    })),
  };
}

function getRuntime() {
  runtime ??= loadRuntime().catch((error) => {
    runtime = undefined;
    throw error;
  });
  return runtime;
}

async function embed(text, { tokenizer, session }) {
  // The Python search server truncates BERT inputs to 128 tokens including [CLS] and [SEP].
  const { ids } = tokenizer.encode(text, { add_special_tokens: true });
  const tokens = ids.length > 128 ? [...ids.slice(0, 127), ids.at(-1)] : ids;
  const shape = [1, tokens.length];
  const inputs = {};
  for (const name of session.inputNames) {
    const values = name === 'input_ids' ? tokens : tokens.map(() => name === 'attention_mask' ? 1 : 0);
    inputs[name] = new ort.Tensor('int64', BigInt64Array.from(values, BigInt), shape);
  }
  const outputs = await session.run(inputs);
  const hidden = outputs[session.outputNames[0]];
  const pooled = new Float32Array(DIMENSIONS);
  for (let offset = 0; offset < hidden.data.length; offset += DIMENSIONS) {
    for (let i = 0; i < DIMENSIONS; i += 1) pooled[i] += hidden.data[offset + i];
  }
  for (const output of Object.values(outputs)) output.dispose();
  const norm = Math.max(Math.hypot(...pooled), 1e-9);
  return pooled.map((value) => value / norm);
}

function dot(left, right, offset = 0) {
  let sum = 0;
  for (let i = 0; i < DIMENSIONS; i += 1) sum += left[offset + i] * right[i];
  return sum;
}

function verseScores(vectors, query) {
  return Float32Array.from({ length: vectors.length / DIMENSIONS },
    (_, id) => dot(vectors, query, id * DIMENSIONS));
}

function topVerses(scores, limit) {
  const ids = Uint32Array.from({ length: scores.length }, (_, id) => id);
  return ids.sort((a, b) => scores[b] - scores[a]).slice(0, limit);
}

function round(value, decimals = 3) {
  return Number(value.toFixed(decimals));
}

function pickVerses(candidates, worlds, used) {
  const groups = Object.fromEntries(WORLDS.map((world) => [world, []]));
  for (const [id, score, pinned] of candidates) {
    const group = groups[WORLDS[worlds[id]]];
    if (used.has(id) || group.length >= 4) continue;
    group.push({ id, score: round(score), pinned });
    used.add(id);
  }
  return groups;
}

function answer(question, vector, scores, { themes, worlds }) {
  const matches = themes.map((theme) => {
    const hits = theme.patterns.filter((pattern) => pattern.test(question)).length;
    return { theme, hits, score: dot(theme.about, vector) + Math.min(0.3, 0.12 * hits) };
  }).sort((a, b) => b.score - a.score);
  const top = matches[0].score;
  const chosen = matches.slice(0, 4)
    .filter(({ score, hits }) => (score >= 0.4 && score >= top - 0.15) || (hits && score >= 0.3))
    .slice(0, 3);
  const used = new Set();
  const results = chosen.map(({ theme, score }) => {
    const candidates = theme.candidates.map(([id, similarity, pinned]) => {
      const combined = 0.3 * scores[id] + 0.7 * similarity + (pinned ? 0.15 : 0);
      return [id, combined, pinned, similarity];
    }).filter(([, combined, pinned, similarity]) => pinned || (similarity >= 0.55 && combined >= 0.5))
      .sort((a, b) => b[1] - a[1]);
    const { id, label, summary } = theme;
    return { id, label, summary, match: round(score, 2), verses: pickVerses(candidates, worlds, used) };
  });
  const fallback = results.length ? null : pickVerses(
    Array.from(topVerses(scores, 200)).filter((id) => scores[id] >= 0.3).map((id) => [id, scores[id], false]),
    worlds,
    used,
  );
  return { question, safety: SAFETY.test(question), themes: results, fallback };
}

export const config = { path: ['/api/semantic', '/api/semantic/health', '/api/ask'] };

export default async function scriptureSearch(request) {
  if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
  const { pathname, searchParams } = new URL(request.url);
  try {
    if (pathname === '/api/semantic/health') {
      const { worlds } = await getRuntime();
      return Response.json({ ok: true, verses: worlds.length }, { headers: HEADERS });
    }
    const asking = pathname === '/api/ask';
    let query = (searchParams.get('q') ?? '').trim().replace(/\s+/g, ' ').slice(0, asking ? 400 : 300);
    if (query.length < 3) {
      return Response.json({ error: asking ? 'question too short' : 'query too short' },
        { status: 400, headers: HEADERS });
    }
    if (asking) query = query.replace(/[‘’]/g, "'");
    const started = performance.now();
    const search = await getRuntime();
    const vector = await embed(query, search);
    const scores = verseScores(search.vectors, vector);
    let body;
    if (asking) {
      body = answer(query, vector, scores, search);
    } else {
      const requested = searchParams.get('k')?.trim();
      const k = /^[+-]?\d+$/.test(requested ?? '') ? Math.min(100, Math.max(1, Number(requested))) : 30;
      const results = Array.from(topVerses(scores, k), (id) => [id, round(scores[id]), WORLDS[search.worlds[id]]]);
      body = { query, results };
    }
    return Response.json({ ...body, ms: Math.round(performance.now() - started) }, { headers: HEADERS });
  } catch (error) {
    console.error('Scripture search failed', error);
    return Response.json({ error: 'Scripture search is unavailable' }, { status: 503, headers: HEADERS });
  }
}
