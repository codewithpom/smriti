// Beta testing: read or edit a running UNO table. Off unless the DEBUG_KEY secret is set.
import { errorResponse } from '../../../_shared/auth.js';

const digest = async (text) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));

export async function onRequestPost({ request, env, params }) {
  const key = env.DEBUG_KEY;
  if (!env.TABLE || typeof key !== 'string' || key.length < 32 || !/^[a-z0-9]{10}$/.test(params.id ?? '')) return errorResponse(404, 'not_found');
  const [want, got] = await Promise.all([digest(key), digest(request.headers.get('x-debug-key') ?? '')]);
  if (!want.every((byte, i) => byte === got[i])) return errorResponse(404, 'not_found');
  return env.TABLE.get(env.TABLE.idFromName(params.id)).fetch('https://live/debug', { method: 'POST', body: await request.text() });
}
