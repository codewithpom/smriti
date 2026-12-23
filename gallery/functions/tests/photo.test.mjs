import test, { after, before, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as rsaSign } from 'node:crypto';
import { resetJwksCache } from '../_shared/auth.js';
import { onRequestGet, stripMetadata } from '../api/photo/[id].js';

const PROJECT = 'student-gallery-test';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' };
let objects, hubCalls;

const base64url = (value) => Buffer.from(value).toString('base64url');
function token(uid) {
  const input = `${base64url(JSON.stringify({ alg: 'RS256', kid: 'test-key' }))}.${base64url(JSON.stringify({ aud: PROJECT,
    iss: `https://securetoken.google.com/${PROJECT}`, sub: uid, email: 'rkmv1234@gmail.com', email_verified: true, exp: Math.floor(Date.now() / 1000) + 3600 }))}`;
  return `${input}.${rsaSign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url')}`;
}
function bucket() {
  return {
    async get(key) { return objects.has(key) ? { body: objects.get(key).slice() } : null; },
    async list({ prefix }) { return { objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })) }; },
  };
}
const hub = (answer) => ({
  idFromName: (name) => name,
  get: () => ({ async fetch(url, init) { hubCalls.push([url, JSON.parse(init.body)]); return answer(); } }),
});
function call(env, id, { download = false, as = 'student-1', auth = true } = {}) {
  const headers = auth ? { authorization: `Bearer ${token(as)}` } : {};
  return onRequestGet({ request: new Request(`https://gallery.test/api/photo/${id}${download ? '?download=1' : ''}`, { headers }), env, params: { id } });
}
const env = (extra = {}) => ({ FIREBASE_PROJECT_ID: PROJECT, PHOTOS: bucket(), ...extra });
const catalog = (entries) => objects.set('state/catalog.json', new TextEncoder().encode(JSON.stringify(entries)));

// ---- tiny files carrying a secret in every metadata slot
const bytes = (...parts) => Uint8Array.from(parts.flatMap((p) => [...(typeof p === 'string' ? Buffer.from(p, 'latin1') : p)]));
const segment = (marker, data) => bytes([0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 255], data);
const tiff = bytes('MM', [0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0], 'SECRETGPS');
const jpeg = bytes([0xff, 0xd8], segment(0xe1, bytes('Exif\0\0', tiff)), segment(0xe1, bytes('http://ns.adobe.com/xap/1.0/\0SECRET')),
  segment(0xed, bytes('SECRET')), segment(0xfe, bytes('SECRET')), segment(0xe2, bytes('MPF\0SECRET')), segment(0xdb, bytes([1, 2])),
  segment(0xda, bytes([0])), [5, 0xff, 0, 6, 0xff, 0xd0, 7], [0xff, 0xd9], 'SECRET-trailer');
const u32 = (n) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const png = (type, data) => bytes(u32(data.length), type, data, [0, 0, 0, 0]);
const riff = (type, data) => bytes(type, u32(data.length).reverse(), data, data.length & 1 ? [0] : []);
const text = (b) => Buffer.from(b).toString('latin1');

// The hooks stay inside this block: CI runs every test file in one process.
describe('photo info', () => {
  let realFetch;
  before(() => {
    realFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (url.startsWith('https://www.googleapis.com/')) return Response.json({ keys: [jwk] });
      const uid = url.split('/').pop();
      return Response.json({ fields: { status: { stringValue: uid === 'waiting' ? 'pending' : 'approved' } } });
    };
  });
  after(() => { globalThis.fetch = realFetch; });
  beforeEach(() => {
    resetJwksCache();
    objects = new Map();
    hubCalls = [];
    catalog([
      { id: 'p00000001', file: 'uploads/up-a.jpg', name: 'up-a.jpg', uploader: 'secret-uid' },
      { id: 'p00000002', file: 'uploads/fb-1.jpg', name: 'fb-1.jpg' },
      { id: 'p00000003', file: 'hall/x.jpg', name: 'x.jpg' },
      { id: 'p00000004', file: 'uploads/up-b.jpg', name: 'up-b.jpg', pending: true },
      { id: 'p00000005', file: 'uploads/raw/abc.jpg', name: 'abc.jpg' },
    ]);
    objects.set('originals/uploads/up-a.jpg', jpeg);
    objects.set('originals/uploads/raw/abc.jpg', jpeg);
  });

  test('needs an approved login, and unknown or pending photos are 404', async () => {
    const e = env();
    assert.equal((await call(e, 'p00000001', { auth: false })).status, 401);
    assert.equal((await call(e, 'p00000001', { as: 'waiting' })).status, 403);
    for (const id of ['p0000000f', 'p00000004', '../state']) {
      assert.equal((await call(e, id)).status, 404, id);
      assert.equal((await call(e, id, { download: true })).status, 404, id);
    }
  });

  test('info names the source and uploader, never the uid', async () => {
    const e = env({ HUB: hub(() => Response.json({ ok: true, pid: 'S1234', label: '' })) });
    const up = await (await call(e, 'p00000001')).text();
    assert.deepEqual(JSON.parse(up), { ok: true, source: 'upload', uploader: { pid: 'S1234', label: '' }, original: true });
    assert.ok(!up.includes('secret-uid'));
    assert.deepEqual(hubCalls, [['https://live/who', { uid: 'secret-uid' }]]);
    assert.deepEqual(await (await call(e, 'p00000002')).json(), { ok: true, source: 'facebook', uploader: null, original: false });
    assert.deepEqual(await (await call(e, 'p00000003')).json(), { ok: true, source: 'archive', uploader: null, original: false });
  });

  test('a missing, failing or ignorant Hub leaves the uploader unknown', async () => {
    for (const HUB of [undefined, hub(() => { throw new Error('down'); }), hub(() => new Response('', { status: 500 })), hub(() => Response.json({ ok: true, pid: '', label: '' }))]) {
      assert.equal((await (await call(env({ HUB }), 'p00000001')).json()).uploader, null);
    }
  });

  test('download is a cleaned attachment; raw uploads are never served', async () => {
    const e = env();
    const response = await call(e, 'p00000001', { download: true });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/jpeg');
    assert.match(response.headers.get('content-disposition'), /^attachment; filename="rkmv-photo-p00000001\.jpg"$/);
    const out = new Uint8Array(await response.arrayBuffer());
    assert.ok(!text(out).includes('SECRET'));
    assert.deepEqual([...out.subarray(-9)], [5, 0xff, 0, 6, 0xff, 0xd0, 7, 0xff, 0xd9]);
    assert.equal(out[3], 0xe1);
    assert.equal(out[31], 6, 'orientation kept');
    assert.equal((await call(e, 'p00000005', { download: true })).status, 404);
    assert.equal((await (await call(e, 'p00000005')).json()).original, false);
    objects.set('originals/uploads/up-a.jpg', bytes([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff], 'SECRET'));
    assert.equal((await call(e, 'p00000001', { download: true })).status, 415);
  });

  test('PNG and WebP metadata is removed; other files are refused', () => {
    const p = stripMetadata(bytes([137, 80, 78, 71, 13, 10, 26, 10], png('IHDR', bytes(new Array(13).fill(0))), png('tEXt', bytes('SECRET')),
      png('eXIf', tiff), png('IDAT', bytes([1])), png('IEND', bytes()), 'SECRET'));
    assert.equal(p.ext, 'png');
    assert.ok(!text(p.bytes).includes('SECRET') && text(p.bytes).includes('eXIf'));
    const body = bytes('WEBP', riff('VP8X', bytes([0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0])), riff('VP8 ', bytes([1, 2, 3])), riff('EXIF', tiff), riff('XMP ', bytes('SECRET')));
    const w = stripMetadata(riff('RIFF', body));
    assert.ok(!text(w.bytes).includes('SECRET') && !text(w.bytes).includes('XMP '));
    assert.equal(w.bytes[20], 0x08);
    assert.equal(new DataView(w.bytes.buffer).getUint32(4, true), w.bytes.length - 8);
    assert.equal(stripMetadata(bytes('GIF89a SECRET')), null);
  });

  test('a removal takes effect once the cached catalog expires', async (t) => {
    const e = env();
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    assert.equal((await call(e, 'p00000003')).status, 200);
    catalog([]);
    assert.equal((await call(e, 'p00000003')).status, 200);
    now += 61000;
    assert.equal((await call(e, 'p00000003')).status, 404);
  });
});
