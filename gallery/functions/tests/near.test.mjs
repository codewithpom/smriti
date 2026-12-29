// Pages glue for Near You. The Near object is faked; its own rules are tested in live/tests/near.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as rsaSign } from 'node:crypto';
import { resetJwksCache } from '../_shared/auth.js';
import * as me from '../api/near/me.js';
import * as help from '../api/near/help.js';
import * as admin from '../api/admin/near.js';

const PROJECT = 'student-gallery-test';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'near-key', alg: 'RS256', use: 'sig' };
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function token(uid, email) {
  const input = `${encode({ alg: 'RS256', kid: 'near-key' })}.${encode({ aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, sub: uid, email, email_verified: true, exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${input}.${rsaSign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url')}`;
}
async function run(work, { status = 'approved', answer = () => Response.json({ ok: true }) } = {}) {
  const original = globalThis.fetch, calls = [], outside = [];
  resetJwksCache();
  globalThis.fetch = async (url) => { outside.push(String(url)); return String(url).includes('/jwk/') ? Response.json({ keys: [jwk] }) : Response.json({ fields: { status: { stringValue: status } } }); };
  const env = { FIREBASE_PROJECT_ID: PROJECT, ADMIN_EMAILS: 'admin@example.com',
    PHOTOS: new Proxy({}, { get() { throw new Error('photo storage must not be used'); } }),
    NEAR: { idFromName: (n) => n, get: (name) => ({ fetch: async (url, init) => { calls.push({ name, path: new URL(url).pathname, body: JSON.parse(init.body) }); return answer(); } }) } };
  try { await work({ env, calls, outside }); } finally { globalThis.fetch = original; resetJwksCache(); }
}
const request = (method, body, { who, ip, raw } = {}) => new Request('https://site/api', { method,
  headers: { ...(who && { authorization: `Bearer ${token(`u-${who}`, who)}` }), ...(ip && { 'cf-connecting-ip': ip }) },
  ...(method !== 'GET' && method !== 'DELETE' && { body: raw ?? JSON.stringify(body) }) });
const STUDENT = 'rkmv1001@gmail.com';

test('near/me uses only the identity in the token', () => run(async ({ env, calls }) => {
  await me.onRequestGet({ request: request('GET', null, { who: STUDENT }), env });
  await me.onRequestPut({ request: request('PUT', { regno: '1002', email: 'evil@example.com', phone: '1' }, { who: STUDENT }), env });
  await me.onRequestDelete({ request: request('DELETE', null, { who: STUDENT }), env });
  assert.deepEqual(calls.map((c) => [c.name, c.path, c.body.regno, c.body.email]), [
    ['near', '/me', '1001', undefined], ['near', '/save', '1001', STUDENT], ['near', '/forget', '1001', undefined]]);
  assert.equal(calls[1].body.profile.phone, '1');
}));

test('near/me needs an approved student', async () => {
  await run(async ({ env, calls }) => {
    assert.equal((await me.onRequestGet({ request: request('GET'), env })).status, 401);
    const guest = await me.onRequestGet({ request: request('GET', null, { who: 'guest@example.com' }), env });
    assert.equal(guest.status, 403);
    assert.equal((await guest.json()).error, 'not_member');
    assert.equal(calls.length, 0);
  });
  await run(async ({ env, calls }) => {
    for (const [name, method] of [['onRequestGet', 'GET'], ['onRequestPut', 'PUT'], ['onRequestDelete', 'DELETE']]) assert.equal((await me[name]({ request: request(method, {}, { who: STUDENT }), env })).status, 403);
    assert.equal(calls.length, 0);
  }, { status: 'blocked' });
});

test('help is public, takes the address only from Cloudflare and touches nothing else', () => run(async ({ env, calls, outside }) => {
  const r = await help.onRequestPost({ request: request('POST', { step: 'login', who: '1001', password: 'p', ip: '6.6.6.6', extra: 1 }, { ip: '203.0.113.5' }), env });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('cache-control'), /no-store/);
  await help.onRequestPost({ request: request('POST', { step: 'near', token: 't', lat: 22, lon: 88 }), env });
  await help.onRequestPost({ request: request('POST', { step: 'end', token: 't' }), env });
  assert.deepEqual(calls.map((c) => [c.path, c.body]), [
    ['/login', { who: '1001', password: 'p', ip: '203.0.113.5' }], ['/near', { token: 't', lat: 22, lon: 88 }], ['/end', { token: 't' }]]);
  assert.deepEqual(outside, [], 'no Google, Firestore or storage call');
}));

test('help refuses anything else', () => run(async ({ env, calls }) => {
  for (const step of ['roster', 'save', 'me', 'block', undefined, '__proto__', 'constructor']) assert.equal((await help.onRequestPost({ request: request('POST', { step }), env })).status, 400);
  assert.equal((await help.onRequestPost({ request: request('POST', null, { raw: '{"step":' }), env })).status, 400);
  assert.equal((await help.onRequestPost({ request: request('POST', null, { raw: 'null' }), env })).status, 400);
  assert.equal((await help.onRequestPost({ request: request('POST', { step: 'login', who: 'x'.repeat(9000) }), env })).status, 413);
  assert.equal(calls.length, 0);
}));

test('errors pass through; surprises say nothing', async () => {
  await run(async ({ env }) => {
    const r = await help.onRequestPost({ request: request('POST', { step: 'login', who: '1', password: 'p' }), env });
    assert.equal(r.status, 429);
    assert.deepEqual(await r.json(), { ok: false, error: 'wait', retry: 60 });
  }, { answer: () => Response.json({ ok: false, error: 'wait', retry: 60 }, { status: 429 }) });
  await run(async ({ env }) => {
    const r = await help.onRequestPost({ request: request('POST', { step: 'login', who: '1', password: 'p' }), env });
    assert.equal(r.status, 502);
    assert.deepEqual(await r.json(), { ok: false, error: 'unavailable' });
  }, { answer: () => { throw new Error('secret detail 9876543210'); } });
});

test('no binding means not configured', () => run(async ({ env }) => {
  delete env.NEAR;
  assert.equal((await help.onRequestPost({ request: request('POST', { step: 'end', token: 't' }), env })).status, 501);
  assert.equal((await me.onRequestGet({ request: request('GET', null, { who: STUDENT }), env })).status, 501);
  assert.equal((await admin.onRequestPost({ request: request('POST', { action: 'block', regno: '1001', blocked: true }, { who: 'admin@example.com' }), env })).status, 501);
}));

test('only an admin can set the member list or block', () => run(async ({ env, calls }) => {
  const people = [{ regno: '1001', pid: 'S1001', name: 'Test', close: {} }];
  assert.equal((await admin.onRequestPost({ request: request('POST', { action: 'roster', people }), env })).status, 401);
  assert.equal((await admin.onRequestPost({ request: request('POST', { action: 'roster', people }, { who: STUDENT }), env })).status, 403);
  assert.equal(calls.length, 0);
  assert.equal((await admin.onRequestPost({ request: request('POST', { action: 'roster', people }, { who: 'admin@example.com' }), env })).status, 200);
  assert.equal((await admin.onRequestPost({ request: request('POST', { action: 'block', regno: '1001', blocked: true }, { who: 'admin@example.com' }), env })).status, 200);
  assert.equal((await admin.onRequestPost({ request: request('POST', { action: 'login' }, { who: 'admin@example.com' }), env })).status, 400);
  assert.deepEqual(calls.map((c) => [c.path, c.body]), [['/roster', { people }], ['/block', { regno: '1001', blocked: true }]]);
}));
