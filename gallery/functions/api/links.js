// GET /api/links?have=name:hash,... : short-lived links to the current data files, so the browser downloads them
// straight from storage. Any "no" here sends the browser back to /api/data/<name>.
import { requireApproved, errorResponse, jsonResponse } from '../_shared/auth.js';
import { signedReadUrl } from '../_shared/gcs.js';
import { storage, getJson } from '../_shared/store.js';

const NAMES = new Set(['photos', 'people', 'graph', 'questions', 'clusters']);
const HASH = /^[0-9a-f]{16}$/;
const INDEX_KEY = 'web/index.json';
const INDEX_TTL_MS = 60 * 1000;
let indexCache;
let indexExpiry = 0;

// Returns [name, {hash, key}] pairs, or null unless every entry is exactly what the scan writes:
// nothing outside web/<name>-<hash>.json may ever be signed.
function parseIndex(index) {
  const files = index?.files;
  if (!files || typeof files !== 'object' || Array.isArray(files)) return null;
  const entries = Object.entries(files);
  const valid = entries.length > 0 && entries.every(([name, file]) => NAMES.has(name)
    && typeof file?.hash === 'string' && HASH.test(file.hash)
    && file.key === `web/${name}-${file.hash}.json`);
  return valid ? entries : null;
}

async function loadIndex(env) {
  if (indexCache && Date.now() < indexExpiry) return indexCache;
  const entries = parseIndex(await getJson(storage(env), INDEX_KEY));
  if (!entries) return null; // never cache a missing or damaged list
  indexCache = entries;
  indexExpiry = Date.now() + INDEX_TTL_MS;
  return entries;
}

export async function onRequestGet({ request, env }) {
  const auth = await requireApproved(request, env);
  if (auth.response) return auth.response;
  if (env.PHOTOS_BACKEND !== 'firebase') return errorResponse(404, 'not_available');
  try {
    const entries = await loadIndex(env);
    if (!entries) return errorResponse(404, 'not_available');
    const have = new Set((new URL(request.url).searchParams.get('have') ?? '').split(','));
    const files = Object.fromEntries(await Promise.all(entries.map(async ([name, { hash, key }]) =>
      [name, have.has(`${name}:${hash}`) ? { hash } : { hash, url: await signedReadUrl(env, key) }])));
    return jsonResponse({ ok: true, files }, 200, { 'cache-control': 'private, no-store' });
  } catch {
    return errorResponse(404, 'not_available');
  }
}

export function resetLinksCache() { indexCache = undefined; indexExpiry = 0; }
