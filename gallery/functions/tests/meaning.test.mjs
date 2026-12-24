// POST /api/meaning turns search words into a vector; js/meaning.js compares it with the photo vectors.
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as rsaSign } from 'node:crypto';
import { resetJwksCache } from '../_shared/auth.js';
import { onRequestPost } from '../api/meaning.js';
import { decodeVectors, scores } from '../../js/meaning.js';

const PROJECT = 'meaning-test';
const login = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...login.publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' };
const b64 = (v) => Buffer.from(v).toString('base64url');
let status; let calls; let env; let user = 0; let realFetch;

function request(body, { auth = true } = {}) {
  user += 1;
  const input = `${b64(JSON.stringify({ alg: 'RS256', kid: 'k', typ: 'JWT' }))}.${b64(JSON.stringify({ aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, sub: `m${user}`, email: 'rkmv1234@gmail.com', email_verified: true, exp: Math.floor(Date.now() / 1000) + 600 }))}`;
  const token = `${input}.${rsaSign('RSA-SHA256', Buffer.from(input), login.privateKey).toString('base64url')}`;
  return { request: new Request('https://x.test/api/meaning', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: auth ? { authorization: `Bearer ${token}` } : {} }), env };
}

describe('meaning endpoint', () => {
  before(() => {
    realFetch = globalThis.fetch;
    globalThis.fetch = async (input) => (String(input).includes('/jwk/')
      ? Response.json({ keys: [jwk] }, { headers: { 'cache-control': 'max-age=3600' } })
      : Response.json({ fields: { status: { stringValue: status } } }));
  });
  after(() => { globalThis.fetch = realFetch; });
  beforeEach(() => {
    resetJwksCache(); status = 'approved'; calls = [];
    env = { FIREBASE_PROJECT_ID: PROJECT, AI: { async run(model, input) { calls.push({ model, input }); return { data: [Array.from({ length: 256 }, (_, i) => (i === 0 ? 2 : 0))] }; } } };
  });

  test('an approved member gets a unit vector', async () => {
    const r = await onRequestPost(request({ q: '  festival of colours ' }));
    const body = await r.json();
    assert.equal(r.status, 200);
    assert.equal(body.vector.length, 256);
    assert.ok(Math.abs(Math.hypot(...body.vector) - 1) < 1e-3);
    assert.equal(calls[0].model, '@cf/google/embeddinggemma-2');
    assert.match(JSON.stringify(calls[0].input), /task: search result \| query: festival of colours/);
    assert.match(r.headers.get('cache-control'), /no-store/);
  });
  test('strangers and pending members never reach the model', async () => {
    assert.equal((await onRequestPost(request({ q: 'x y z' }, { auth: false }))).status, 401);
    status = 'pending';
    assert.equal((await onRequestPost(request({ q: 'x y z' }))).status, 403);
    assert.equal(calls.length, 0);
  });
  test('bad input is refused before the model runs', async () => {
    for (const body of ['nope', {}, { q: 5 }, { q: ' ' }, { q: 'x'.repeat(201) }]) assert.equal((await onRequestPost(request(body))).status, 400);
    assert.equal(calls.length, 0);
  });
  test('no model, a failing model or a strange answer gives 503, not a crash', async () => {
    for (const AI of [undefined, { run: async () => { throw new Error('quota'); } }, { run: async () => ({ data: [[1, 2]] }) }, { run: async () => ({ data: [Array(256).fill(NaN)] }) }]) {
      env.AI = AI;
      assert.equal((await onRequestPost(request({ q: 'holi' }))).status, 503);
    }
  });
});

test('photo vectors decode and compare', () => {
  const row = (i) => { const v = new Int8Array(4); v[i] = 127; return Buffer.from(v.buffer).toString('base64'); };
  const file = { version: 1, model: 'm', dims: 4, ids: ['pa', 'pb'], data: Buffer.concat([Buffer.from(row(0), 'base64'), Buffer.from(row(1), 'base64')]).toString('base64') };
  const got = scores(decodeVectors(file), [1, 0, 0, 0]);
  assert.ok(got.get('pa') > 0.99 && Math.abs(got.get('pb')) < 0.01);
});

test('damaged vector files are ignored', () => {
  for (const bad of [null, {}, { version: 1, dims: 4, ids: ['a'], data: '' }, { version: 2, dims: 4, ids: [], data: '' }]) assert.equal(decodeVectors(bad), null);
});
