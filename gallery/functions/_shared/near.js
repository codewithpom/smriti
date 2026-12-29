// Pages side of Near You (live/CONTRACT.md, "Pages routes"). Contact numbers pass through here: nothing is
// logged, and an unexpected failure says nothing about itself.
import { errorResponse, jsonResponse } from './auth.js';

const BODY_LIMIT = 8 * 1024;

// The limit counts the bytes actually read, so a missing or false content-length changes nothing.
export async function readBody(request, limit = BODY_LIMIT) {
  const tooLarge = () => ({ response: errorResponse(413, 'too_large') });
  if (Number(request.headers.get('content-length')) > limit) return tooLarge();
  const parts = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return tooLarge();
    }
    parts.push(value);
  }
  try {
    const body = JSON.parse(await new Blob(parts).text());
    if (body && typeof body === 'object' && !Array.isArray(body)) return { body };
  } catch {
    // Answered below.
  }
  return { response: errorResponse(400, 'bad_request') };
}

// Only the named fields that were sent go on to the object.
export function pick(source, names) {
  return Object.fromEntries(names.filter((name) => Object.hasOwn(source, name)).map((name) => [name, source[name]]));
}

export async function callNear(env, path, body) {
  if (!env.NEAR) return errorResponse(501, 'not_configured');
  const near = env.NEAR.get(env.NEAR.idFromName('near'));
  const response = await near.fetch(`https://near${path}`, { method: 'POST', body: JSON.stringify(body) });
  return jsonResponse(await response.json(), response.status);
}

export async function guard(work) {
  try {
    return await work();
  } catch {
    return errorResponse(502, 'unavailable');
  }
}
