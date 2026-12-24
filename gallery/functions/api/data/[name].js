import { requireApproved, requireAdmin, errorResponse } from '../../_shared/auth.js';
import { dataVersions } from '../../_shared/datafiles.js';
import { storage } from '../../_shared/store.js';

const ALLOWED = new Set(['photos', 'people', 'graph', 'questions', 'clusters', 'vectors', 'diary']);
const WEEK = 7 * 24 * 60 * 60;

// Cloudflare keeps one copy of each version near the visitors, so storage is read about once per version.
// The host is made up: only this Function can reach a copy, and only after the approval check.
const copyKey = (name, version) => `https://copies.smriti.invalid/${name}/${version}`;

export async function onRequestGet({ request, env, params, waitUntil }) {
  const name = params.name;
  // People hidden from members. Anyone but an admin is told it does not exist, and no copy of it is ever kept.
  if (name === 'others') {
    if ((await requireAdmin(request, env)).response) return errorResponse(404, 'not_found');
    const object = await storage(env).get('data/others.json');
    if (!object) return errorResponse(404, 'not_found');
    return new Response(object.body, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' } });
  }
  if (!ALLOWED.has(name)) return errorResponse(404, 'not_found');
  const auth = await requireApproved(request, env);
  if (auth.response) return auth.response;
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' };
  const version = dataVersions(env).get(name);
  const copies = version ? globalThis.caches?.default : undefined;
  if (version) headers['x-data-version'] = version;
  if (copies) {
    const copy = await copies.match(copyKey(name, version)).catch(() => undefined);
    if (copy) return new Response(copy.body, { headers: { ...headers, 'x-data-source': 'copy' } });
  }
  const object = await storage(env).get(`data/${name}.json`);
  if (!object) return errorResponse(404, 'not_found');
  const response = new Response(object.body, { headers });
  if (copies) {
    const copy = new Response(response.clone().body, { headers: { 'content-type': headers['content-type'], 'cache-control': `public, max-age=${WEEK}` } });
    const saving = copies.put(copyKey(name, version), copy).catch(() => {});
    if (waitUntil) waitUntil(saving); else await saving;
  }
  return response;
}
