import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as rsaSign } from 'node:crypto';
import { resetJwksCache } from '../_shared/auth.js';
import { onRequestGet as getVersions } from '../api/versions.js';
import { onRequestGet as getData } from '../api/data/[name].js';

const PROJECT = 'versions-test';
const login = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...login.publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' };
const A = 'a'.repeat(16); const B = 'b'.repeat(16);
const b64 = (v) => Buffer.from(v).toString('base64url');
let status; let reads; let copies; let env; let user = 0;

function request(path, { auth = true } = {}) {
  user += 1; // a new person each time, so the short approval memory never hides a check
  const input = `${b64(JSON.stringify({ alg: 'RS256', kid: 'k', typ: 'JWT' }))}.${b64(JSON.stringify({ aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, sub: `v${user}`, email: 'rkmv1234@gmail.com', email_verified: true, exp: Math.floor(Date.now() / 1000) + 600 }))}`;
  const token = `${input}.${rsaSign('RSA-SHA256', Buffer.from(input), login.privateKey).toString('base64url')}`;
  return new Request(`https://x.test${path}`, { headers: auth ? { authorization: `Bearer ${token}` } : {} });
}
const data = (options, extra = {}) => getData({ request: request('/api/data/photos', options), env: { ...env, ...extra }, params: { name: 'photos' } });

describe('data versions and copies', () => {
let realFetch; let realCaches;
before(() => {
  realFetch = globalThis.fetch;
  realCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  globalThis.fetch = async (input) => {
    if (String(input).includes('/jwk/')) return Response.json({ keys: [jwk] }, { headers: { 'cache-control': 'max-age=3600' } });
    return Response.json({ fields: { status: { stringValue: status } } });
  };
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { default: {
    async match(key) { return copies.get(key)?.clone(); },
    async put(key, response) { copies.set(key, new Response(await response.text(), { headers: response.headers })); },
  } } });
});
after(() => {
  globalThis.fetch = realFetch;
  if (realCaches) Object.defineProperty(globalThis, 'caches', realCaches); else delete globalThis.caches;
});
beforeEach(() => {
  resetJwksCache(); status = 'approved'; reads = 0; copies = new Map();
  env = { FIREBASE_PROJECT_ID: PROJECT, WEB_FILES: `photos:${A},people:${B}`,
    PHOTOS: { async get(key) { reads += 1; return key === 'data/photos.json' ? { body: '[1]' } : null; } } };
});

test('an approved person gets the version list without a storage read', async () => {
  const response = await getVersions({ request: request('/api/versions'), env });
  assert.deepEqual(await response.json(), { ok: true, files: { photos: A, people: B } });
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.equal(reads, 0);
});

test('storage is read once per version, and a new version is read again', async () => {
  for (let i = 0; i < 3; i += 1) {
    const response = await data();
    assert.equal(await response.text(), '[1]');
    assert.equal(response.headers.get('x-data-version'), A);
    assert.equal(response.headers.get('cache-control'), 'private, no-store', 'the shared copy never makes the reply public');
  }
  assert.equal(reads, 1);
  await data({}, { WEB_FILES: `photos:${B}` });
  assert.equal(reads, 2);
});

test('a kept copy is never given to anyone who is not approved', async () => {
  await data();
  assert.equal((await data({ auth: false })).status, 401);
  for (const s of ['pending', 'blocked']) {
    status = s;
    const response = await data();
    assert.equal(response.status, 403);
    assert.doesNotMatch(await response.text(), /\[1\]/);
    assert.equal((await getVersions({ request: request('/api/versions'), env })).status, 403);
  }
  assert.equal((await getVersions({ request: request('/api/versions', { auth: false }), env })).status, 401);
});

test('without versions, or with damaged ones, everything loads from storage as before', async () => {
  for (const WEB_FILES of [undefined, '', 'photos:zz', '../x:aaaaaaaaaaaaaaaa']) {
    const response = await data({}, { WEB_FILES });
    assert.equal(await response.text(), '[1]');
    assert.equal(response.headers.get('x-data-version'), null);
    assert.equal((await getVersions({ request: request('/api/versions'), env: { ...env, WEB_FILES } })).status, 404);
  }
  assert.equal(copies.size, 0);
});

test('a broken copy store never stops the data', async () => {
  const broken = { match: async () => { throw new Error('down'); }, put: async () => { throw new Error('down'); } };
  const real = globalThis.caches.default;
  globalThis.caches.default = broken;
  try { assert.equal(await (await data()).text(), '[1]'); } finally { globalThis.caches.default = real; }
});
});
