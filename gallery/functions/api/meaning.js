// POST /api/meaning {q}: the search words as a vector, which js/meaning.js compares with the photo vectors.
// What people search for is private, so the query is never logged.
import { requireApproved, errorResponse, jsonResponse } from '../_shared/auth.js';

const MODEL = '@cf/google/embeddinggemma-2';
const DIMS = 256; // must match pipeline/vectors.py
const MAX_QUERY = 200;
const MAX_BODY = 2048;

async function readQuery(request) {
  try {
    if (Number(request.headers.get('content-length')) > MAX_BODY) return null;
    const text = await request.text();
    if (text.length > MAX_BODY) return null;
    const q = JSON.parse(text)?.q;
    const trimmed = typeof q === 'string' ? q.trim() : '';
    return trimmed && trimmed.length <= MAX_QUERY ? trimmed : null;
  } catch {
    return null;
  }
}

function unitVector(result) {
  const first = result?.data?.[0];
  const values = Array.isArray(first) ? first : first?.embedding;
  if (!Array.isArray(values) || values.length !== DIMS || !values.every(Number.isFinite)) return null;
  const norm = Math.hypot(...values);
  if (!Number.isFinite(norm) || norm === 0) return null;
  return values.map((x) => Math.round((x / norm) * 1e5) / 1e5);
}

export async function onRequestPost({ request, env }) {
  const auth = await requireApproved(request, env);
  if (auth.response) return auth.response;
  const q = await readQuery(request);
  if (!q) return errorResponse(400, 'invalid_query');
  try {
    const vector = unitVector(await env.AI.run(MODEL, { input: [`task: search result | query: ${q}`], dimensions: DIMS }));
    if (!vector) return errorResponse(503, 'unavailable');
    return jsonResponse({ ok: true, vector }, 200, { 'cache-control': 'private, no-store' });
  } catch {
    return errorResponse(503, 'unavailable');
  }
}
