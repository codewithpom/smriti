// TEMPORARY: one bulk photo import. Remove this file once the import has run.
// PUT /api/import?name=<fb-....jpg | names.json> with x-import-key. Writes only under import/facebook/.
import { errorResponse, jsonResponse } from '../_shared/auth.js';
import { storage } from '../_shared/store.js';

const KEY_SHA256 = '917bc6ffff0bd4320fbe9edd9b99e39589d046e2373038dc0c28e591ce63916d';
const NAME = /^(fb-[0-9a-f]{12}\.jpg|names\.json)$/;
const LIMIT = 10 * 1024 * 1024;

export async function onRequestPut({ request, env }) {
  const given = new TextEncoder().encode(request.headers.get('x-import-key') ?? '');
  const hex = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', given)), (b) => b.toString(16).padStart(2, '0')).join('');
  if (hex !== KEY_SHA256) return errorResponse(404, 'not_found');
  const name = new URL(request.url).searchParams.get('name') ?? '';
  if (!NAME.test(name)) return errorResponse(400, 'invalid_name');
  const body = await request.arrayBuffer();
  if (!body.byteLength || body.byteLength > LIMIT) return errorResponse(413, 'too_large');
  try {
    await storage(env).put(`import/facebook/${name}`, new Uint8Array(body), {
      httpMetadata: { contentType: name.endsWith('.jpg') ? 'image/jpeg' : 'application/json' },
    });
  } catch {
    return errorResponse(503, 'storage_unavailable');
  }
  return jsonResponse({ ok: true });
}
