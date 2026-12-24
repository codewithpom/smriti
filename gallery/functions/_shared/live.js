// Pages side of the live service (live/CONTRACT.md): coin awards and the login-checked WebSocket forward.
// Both do nothing harmful when the HUB and TABLE bindings are absent.
import { requireApproved, isAdmin, errorResponse } from './auth.js';

async function postAward(env, body) {
  if (!env.HUB) return 0;
  try {
    const hub = env.HUB.get(env.HUB.idFromName('hub'));
    const response = await hub.fetch('https://live/award', { method: 'POST', body: JSON.stringify(body) });
    if (!response.ok) return 0;
    return (await response.json()).paid || 0;
  } catch {
    return 0;
  }
}

// Returns the coins paid, 0 when none.
export function award(env, uid, key, kind) {
  return postAward(env, { uid, key, kind });
}

// `extra` is for the admin catch-up only: {backfill, pid, label}.
export async function awardMany(env, uid, keys, kind, extra = {}) {
  let paid = 0;
  // The Hub accepts at most 100 keys in one request.
  for (let start = 0; start < keys.length; start += 100) {
    paid += await postAward(env, { ...extra, uid, keys: keys.slice(start, start + 100), kind });
  }
  return paid;
}

// Checks the login, then hands the upgrade to the Durable Object with identity headers set here.
export async function connect(request, env, binding, name) {
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return errorResponse(426, 'upgrade_required');
  const namespace = env[binding];
  if (!namespace) return errorResponse(501, 'not_configured');
  // Browsers cannot set Authorization on a WebSocket, so the token is the second subprotocol.
  const [protocol, token] = (request.headers.get('sec-websocket-protocol') ?? '').split(',').map((value) => value.trim());
  if (protocol !== 'smriti' || !token) return errorResponse(401, 'unauthorized');
  const check = new Request(request.url, { headers: { authorization: `Bearer ${token}` } });
  const auth = await requireApproved(check, env);
  if (auth.response) return auth.response;
  const { uid, email, regno } = auth.user;
  const pid = regno ? `S${regno}` : '';
  // A new header set: nothing the browser sent, and never the token, reaches the object.
  const headers = new Headers({
    upgrade: 'websocket',
    'sec-websocket-protocol': 'smriti',
    'x-uid': uid,
    'x-pid': pid,
    'x-label': pid ? '' : email.split('@')[0].replace(/[^\w.+-]/g, '').slice(0, 64),
    'x-admin': isAdmin(email, env) ? '1' : '',
  });
  return namespace.get(namespace.idFromName(name)).fetch('https://live/ws', { headers });
}
