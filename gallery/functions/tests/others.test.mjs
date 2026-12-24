// data/others.json names people hidden from members: admins only, everyone else is told it does not exist.
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as rsaSign } from 'node:crypto';
import { resetJwksCache } from '../_shared/auth.js';
import { dataVersions } from '../_shared/datafiles.js';
import { onRequestGet as getData } from '../api/data/[name].js';

const PROJECT = 'others-test';
const login = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...login.publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' };
const b64 = (v) => Buffer.from(v).toString('base64url');
let realFetch; let realCaches; let reads; let puts; let matches; let env;

function request(email) {
  const input = `${b64(JSON.stringify({ alg: 'RS256', kid: 'k', typ: 'JWT' }))}.${b64(JSON.stringify({ aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, sub: `o-${email}`, email, email_verified: true, exp: Math.floor(Date.now() / 1000) + 600 }))}`;
  const token = `${input}.${rsaSign('RSA-SHA256', Buffer.from(input), login.privateKey).toString('base64url')}`;
  return new Request('https://x.test/api/data/others', { headers: email ? { authorization: `Bearer ${token}` } : {} });
}
const get = (email, name = 'others') => getData({ request: request(email), env, params: { name } });

describe('the admin-only file', () => {
  before(() => {
    realFetch = globalThis.fetch;
    realCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
    globalThis.fetch = async (input) => (String(input).includes('/jwk/')
      ? Response.json({ keys: [jwk] })
      : Response.json({ fields: { status: { stringValue: 'approved' } } }));
    // Answers every key, as if a copy of the file were already there.
    Object.defineProperty(globalThis, 'caches', { configurable: true, value: { default: {
      async match() { matches += 1; return new Response('["kept copy"]'); },
      async put() { puts += 1; },
    } } });
  });
  after(() => {
    globalThis.fetch = realFetch;
    if (realCaches) Object.defineProperty(globalThis, 'caches', realCaches); else delete globalThis.caches;
  });
  beforeEach(() => {
    resetJwksCache(); reads = 0; puts = 0; matches = 0;
    env = { FIREBASE_PROJECT_ID: PROJECT, ADMIN_EMAILS: 'admin@example.test', WEB_FILES: `others:${'a'.repeat(16)}`,
      PHOTOS: { async get(key) { reads += 1; return key === 'data/others.json' ? { body: '{"people":[]}' } : null; } } };
  });

  test('an approved member gets the same 404 as for an unknown name, even with a copy cached', async () => {
    const unknown = await get('rkmv1234@gmail.com', 'nothing');
    for (const email of ['rkmv1234@gmail.com', '']) {
      const response = await get(email);
      assert.equal(response.status, 404);
      assert.equal(await response.text(), await unknown.clone().text());
    }
    assert.deepEqual([reads, matches, puts], [0, 0, 0]);
  });

  test('an admin reads it from storage every time, and no copy is made', async () => {
    for (let i = 0; i < 2; i += 1) {
      const response = await get('admin@example.test');
      assert.equal(await response.text(), '{"people":[]}');
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.equal(response.headers.get('x-data-version'), null);
    }
    assert.deepEqual([reads, matches, puts], [2, 0, 0]);
    assert.equal(dataVersions(env).size, 0);
  });
});
