// GET /api/photo/<id>: who added a photo and whether its original can be downloaded (live/CONTRACT.md, "Photo info").
// ?download=1 sends the original with camera metadata (EXIF, XMP, GPS) removed. A file that cannot be cleaned is never sent.
import { requireApproved, errorResponse, jsonResponse } from '../../_shared/auth.js';
import { storage, getJson } from '../../_shared/store.js';

const ID = /^p[0-9a-f]{8}$/;
// The catalog is parsed once per isolate and reused this long, so an approval or removal shows within it.
const CATALOG_TTL_MS = 60000;
const catalogs = new WeakMap();

async function catalogFor(env, store) {
  const owner = env.PHOTOS ?? env;
  const hit = catalogs.get(owner);
  if (hit && hit.expires > Date.now()) return hit.byId;
  const list = await getJson(store, 'state/catalog.json');
  if (!Array.isArray(list)) return null; // a failed read is not remembered
  const byId = new Map(list.map((entry) => [entry?.id, entry]));
  catalogs.set(owner, { byId, expires: Date.now() + CATALOG_TTL_MS });
  return byId;
}

// originals/<file>, or null for anything that is not a plain path or points at the untouched raw uploads.
function originalKey(file) {
  if (typeof file !== 'string' || file.includes('\\')) return null;
  const parts = file.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) return null;
  if (parts[0].toLowerCase() === 'uploads' && parts[1]?.toLowerCase() === 'raw') return null;
  return `originals/${file}`;
}

// The Hub knows the pid or label behind a uid. No binding or any failure means the uploader is unknown.
async function who(env, uid) {
  if (!env.HUB || typeof uid !== 'string' || !uid) return null;
  try {
    const hub = env.HUB.get(env.HUB.idFromName('hub'));
    const response = await hub.fetch('https://live/who', { method: 'POST', body: JSON.stringify({ uid }) });
    if (!response.ok) return null;
    const body = await response.json();
    const pid = typeof body.pid === 'string' ? body.pid : '';
    const label = typeof body.label === 'string' ? body.label : '';
    return pid || label ? { pid, label } : null;
  } catch {
    return null;
  }
}

// ---- metadata removal. Each cleaner returns the new bytes, or null when the file cannot be read with certainty.
const ascii = (bytes, from, length) => String.fromCharCode(...bytes.subarray(from, from + length));

function join(parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

// The orientation (2..8) in a TIFF block, else 1.
function orientationOf(tiff) {
  try {
    const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
    const little = view.getUint16(0) === 0x4949;
    const ifd = view.getUint32(4, little);
    const count = view.getUint16(ifd, little);
    for (let i = 0; i < count; i++) {
      const at = ifd + 2 + i * 12;
      if (view.getUint16(at, little) !== 0x0112) continue;
      const value = view.getUint16(at + 8, little);
      return value >= 2 && value <= 8 ? value : 1;
    }
  } catch { /* a damaged block is dropped whole */ }
  return 1;
}

// A TIFF block holding the orientation and nothing else.
const tiffBlock = (orientation) => Uint8Array.from(
  [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]);
const EXIF_HEADER = [0x45, 0x78, 0x69, 0x66, 0, 0];

function cleanJpeg(b) {
  const parts = [];
  let orientation = 1, at = 2, scanned = false;
  while (at < b.length) {
    if (b[at] !== 0xff) return null;
    while (b[at + 1] === 0xff) at++;
    const marker = b[at + 1];
    if (marker === 0xd9) { // end of image: whatever is appended (extra images, video) is left behind
      if (!scanned) return null;
      const app0 = parts[0]?.[1] === 0xe0 ? [parts.shift()] : [];
      const exif = orientation === 1 ? [] : [Uint8Array.from([0xff, 0xe1, 0, 34, ...EXIF_HEADER, ...tiffBlock(orientation)])];
      return join([b.subarray(0, 2), ...app0, ...exif, ...parts, Uint8Array.of(0xff, 0xd9)]);
    }
    if (marker === undefined || marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd8)) return null;
    const length = (b[at + 2] << 8) | b[at + 3];
    const end = at + 2 + length;
    if (!(length >= 2) || end > b.length) return null;
    const segment = b.subarray(at, end);
    if (marker === 0xe0) {
      // Only the JFIF header, without its thumbnail.
      if (length >= 16 && ascii(b, at + 4, 5) === 'JFIF\0') {
        const header = segment.slice(0, 18);
        header[3] = 16; header[2] = 0; header[16] = 0; header[17] = 0;
        parts.push(header);
      }
    } else if (marker === 0xe1) {
      if (ascii(b, at + 4, 6) === 'Exif\0\0') orientation = orientationOf(b.subarray(at + 10, end));
    } else if (marker === 0xe2) {
      if (ascii(b, at + 4, 12) === 'ICC_PROFILE\0') parts.push(segment); // colour
    } else if (marker === 0xee) {
      if (ascii(b, at + 4, 5) === 'Adobe') parts.push(segment); // colour transform
    } else if (!(marker >= 0xe0 && marker <= 0xef) && marker !== 0xfe) {
      parts.push(segment);
    }
    at = end;
    if (marker === 0xda) { // compressed data runs to the next real marker
      scanned = true;
      let next = at;
      while (next + 1 < b.length && !(b[next] === 0xff && b[next + 1] !== 0 && (b[next + 1] < 0xd0 || b[next + 1] > 0xd7))) next++;
      parts.push(b.subarray(at, next));
      at = next;
    }
  }
  return null;
}

const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'cHRM', 'gAMA', 'iCCP', 'sBIT', 'sRGB', 'cICP', 'bKGD', 'pHYs', 'hIST', 'acTL', 'fcTL', 'fdAT']);

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set([...type].map((c) => c.charCodeAt(0)), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function cleanPng(b) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const parts = [b.subarray(0, 8)];
  let orientation = 1;
  for (let at = 8; at + 12 <= b.length;) {
    const end = at + 12 + view.getUint32(at);
    if (end > b.length) return null;
    const type = ascii(b, at + 4, 4);
    if (type === 'eXIf') orientation = orientationOf(b.subarray(at + 8, end - 4));
    else if (PNG_KEEP.has(type)) parts.push(b.subarray(at, end));
    else if (!(b[at + 4] & 0x20)) return null; // an unknown chunk the image needs
    if (type === 'IEND') {
      if (orientation !== 1) parts.splice(2, 0, pngChunk('eXIf', tiffBlock(orientation))); // straight after IHDR
      return join(parts);
    }
    at = end;
  }
  return null;
}

function webpChunk(type, data) {
  const out = new Uint8Array(8 + data.length + (data.length & 1));
  out.set([...type].map((c) => c.charCodeAt(0)), 0);
  new DataView(out.buffer).setUint32(4, data.length, true);
  out.set(data, 8);
  return out;
}

// Still pictures only: animation frames can carry chunks of their own.
function cleanWebp(b) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const limit = 8 + view.getUint32(4, true);
  if (limit > b.length) return null;
  const parts = [];
  let header = null, orientation = 1, pictured = false;
  for (let at = 12; at < limit;) {
    if (at + 8 > limit) return null;
    const type = ascii(b, at, 4);
    const size = view.getUint32(at + 4, true);
    if (at + 8 + size > limit) return null;
    const data = b.subarray(at + 8, at + 8 + size);
    if (type === 'ANIM' || type === 'ANMF') return null;
    if (type === 'EXIF') orientation = orientationOf(ascii(data, 0, 6) === 'Exif\0\0' ? data.subarray(6) : data);
    else if (type === 'VP8X') { header = webpChunk(type, data); parts.push(header); }
    else if (['VP8 ', 'VP8L', 'ALPH', 'ICCP'].includes(type)) {
      pictured ||= type.startsWith('VP8');
      parts.push(webpChunk(type, data));
    }
    at += 8 + size + (size & 1);
  }
  if (!pictured) return null;
  if (header) {
    header[8] &= ~0x0c; // no EXIF, no XMP
    if (orientation !== 1) { header[8] |= 0x08; parts.push(webpChunk('EXIF', tiffBlock(orientation))); }
  }
  const out = join([b.subarray(0, 12), ...parts]);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}

export function stripMetadata(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    const out = cleanJpeg(bytes);
    return out && { bytes: out, ext: 'jpg', mime: 'image/jpeg' };
  }
  if (bytes.length > 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v)) {
    const out = cleanPng(bytes);
    return out && { bytes: out, ext: 'png', mime: 'image/png' };
  }
  if (bytes.length > 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
    const out = cleanWebp(bytes);
    return out && { bytes: out, ext: 'webp', mime: 'image/webp' };
  }
  return null;
}

export async function onRequestGet({ request, env, params }) {
  const auth = await requireApproved(request, env);
  if (auth.response) return auth.response;
  const id = String(params?.id ?? '');
  if (!ID.test(id)) return errorResponse(404, 'not_found');
  try {
    const store = storage(env);
    const catalog = await catalogFor(env, store);
    if (!catalog) return errorResponse(503, 'storage_unavailable');
    const entry = catalog.get(id);
    if (!entry || entry.pending) return errorResponse(404, 'not_found');
    const key = originalKey(entry.file);

    if (new URL(request.url).searchParams.get('download') === '1') {
      const object = key && await store.get(key);
      if (!object) return errorResponse(404, 'not_found');
      const clean = stripMetadata(new Uint8Array(await new Response(object.body).arrayBuffer()));
      if (!clean) return errorResponse(415, 'cannot_clean');
      return new Response(clean.bytes, { headers: {
        'content-type': clean.mime,
        'content-disposition': `attachment; filename="rkmv-photo-${id}.${clean.ext}"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      } });
    }

    // A listing answers "is it there" without downloading the file.
    const original = !!key && ((await store.list({ prefix: key })).objects ?? []).some((object) => object.key === key);
    const name = String(entry.name ?? entry.file?.split('/').pop() ?? '');
    const source = name.startsWith('fb-') ? 'facebook'
      : entry.uploader || String(entry.file ?? '').startsWith('uploads/') ? 'upload' : 'archive';
    return jsonResponse({ ok: true, source, uploader: await who(env, entry.uploader), original });
  } catch {
    return errorResponse(503, 'storage_unavailable');
  }
}
