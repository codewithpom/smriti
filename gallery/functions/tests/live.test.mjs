// Pages glue for the live service: the WebSocket forward and the coin awards.
// Hooks stay inside each test: with --test-isolation=none a top-level hook would run for every file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as rsaSign } from 'node:crypto';
import { resetJwksCache } from '../_shared/auth.js';
import { award } from '../_shared/live.js';
import { onRequestGet as hubSocket } from '../api/live/hub.js';
import { onRequestGet as tableSocket } from '../api/live/table/[id].js';
import { onRequestGet as myUploads } from '../api/uploads/mine.js';
import { onRequestPost as decide } from '../api/admin/uploads.js';

const PROJECT = 'student-gallery-test';
const ENV = { FIREBASE_PROJECT_ID: PROJECT, ADMIN_EMAILS: 'admin@example.com' };
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'live-key', alg: 'RS256', use: 'sig' };
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function token(uid, email) {
  const input = `${encode({ alg: 'RS256', kid: 'live-key' })}.${encode({ aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, sub: uid, email, email_verified: true, exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${input}.${rsaSign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url')}`;
}

async function signedIn(run, status = 'approved') {
  const original = globalThis.fetch;
  resetJwksCache();
  globalThis.fetch = async (url) => (url.includes('/jwk/')
    ? Response.json({ keys: [jwk] })
    : Response.json({ fields: { status: { stringValue: status } } }));
  try {
    await run();
  } finally {
    globalThis.fetch = original;
    resetJwksCache();
  }
}

// Records what reaches each Durable Object.
function namespace(answer = () => Response.json({ ok: true, paid: 20 })) {
  const calls = [];
  return {
    calls,
    idFromName: (name) => name,
    get: (name) => ({
      fetch: async (url, init = {}) => {
        calls.push({ name, url, init });
        return answer();
      },
    }),
  };
}

function bucket(files) {
  const objects = new Map(Object.entries(files).map(([key, value]) => [key, new TextEncoder().encode(JSON.stringify(value))]));
  return {
    async get(key) { return objects.has(key) ? { body: objects.get(key) } : null; },
    async put(key, body) { objects.set(key, body); },
    async list({ prefix }) { return { objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key, size: 1 })) }; },
  };
}

const upgrade = (protocols, extra = {}) => new Request('https://gallery.test/api/live/hub', { headers: { upgrade: 'websocket', 'sec-websocket-protocol': protocols, ...extra } });
const spoof = { 'x-uid': 'someone-else', 'x-pid': 'S1', 'x-label': 'boss', 'x-admin': '1' };

test('live routes refuse plain requests, missing bindings and missing tokens', async () => {
  const HUB = namespace();
  assert.equal((await hubSocket({ request: new Request('https://gallery.test/api/live/hub'), env: { ...ENV, HUB } })).status, 426);
  assert.equal((await hubSocket({ request: upgrade('smriti, t'), env: ENV })).status, 501);
  assert.equal((await hubSocket({ request: upgrade('smriti'), env: { ...ENV, HUB } })).status, 401);
  assert.equal((await hubSocket({ request: upgrade('smriti, not.a.token'), env: { ...ENV, HUB } })).status, 401);
  assert.equal(HUB.calls.length, 0);
});

test('an unapproved account never reaches the object', () => signedIn(async () => {
  const HUB = namespace();
  const response = await hubSocket({ request: upgrade(`smriti, ${token('u-new', 'rkmv77@gmail.com')}`), env: { ...ENV, HUB } });
  assert.equal(response.status, 403);
  assert.equal(HUB.calls.length, 0);
}, 'pending'));

test('the forward carries identity from the token only, and never the token', () => signedIn(async () => {
  const HUB = namespace();
  const TABLE = namespace();
  const jwt = token('u-student', 'rkmv1234@gmail.com');
  await hubSocket({ request: upgrade(`smriti, ${jwt}`, spoof), env: { ...ENV, HUB } });
  const sent = new Headers(HUB.calls[0].init.headers);
  assert.deepEqual(['x-uid', 'x-pid', 'x-label', 'x-admin', 'sec-websocket-protocol'].map((key) => sent.get(key)), ['u-student', 'S1234', '', '', 'smriti']);
  assert.ok(![...sent.values()].some((value) => value.includes(jwt)));

  await tableSocket({ request: upgrade(`smriti, ${token('u-admin', 'admin@example.com')}`), env: { ...ENV, TABLE }, params: { id: 'abcde12345' } });
  const admin = new Headers(TABLE.calls[0].init.headers);
  assert.equal(TABLE.calls[0].name, 'abcde12345');
  assert.deepEqual(['x-pid', 'x-label', 'x-admin'].map((key) => admin.get(key)), ['', 'admin', '1']);
  assert.equal((await tableSocket({ request: upgrade(`smriti, ${jwt}`), env: { ...ENV, TABLE }, params: { id: '../hub' } })).status, 404);
}));

test('award does nothing without a binding and never throws', async () => {
  assert.equal(await award({}, 'u', 'review:1', 'review'), 0);
  const broken = namespace(() => { throw new Error('down'); });
  assert.equal(await award({ HUB: broken }, 'u', 'review:1', 'review'), 0);
});

test('my uploads pays for recent live photos in one request', () => signedIn(async () => {
  const HUB = namespace();
  const now = new Date().toISOString();
  const PHOTOS = bucket({
    'status/uploads/u-student.json': { items: [
      { photo: 'p00000001', state: 'live', at: now },
      { photo: 'p00000002', state: 'live', at: '2020-01-01T00:00:00Z' },
      { photo: 'p00000003', state: 'rejected', at: now },
    ] },
  });
  const waited = [];
  const response = await myUploads({
    request: new Request('https://gallery.test/api/uploads/mine', { headers: { authorization: `Bearer ${token('u-student', 'rkmv1234@gmail.com')}` } }),
    env: { ...ENV, HUB, PHOTOS },
    waitUntil: (promise) => waited.push(promise),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(await response.json()), ['ok', 'scan', 'items']);
  await Promise.all(waited);
  assert.equal(HUB.calls.length, 1);
  assert.deepEqual(JSON.parse(HUB.calls[0].init.body), { uid: 'u-student', keys: ['upload:p00000001'], kind: 'upload' });
}));

test('approving pays the uploader; rejecting pays nobody', () => signedIn(async () => {
  const HUB = namespace();
  const PHOTOS = bucket({ 'data/pending.json': { items: [{ photo: 'p00000001', uploader: 'student-1' }] } });
  const post = (body) => decide({
    request: new Request('https://gallery.test/api/admin/uploads', { method: 'POST', headers: { authorization: `Bearer ${token('u-admin', 'admin@example.com')}` }, body: JSON.stringify(body) }),
    env: { ...ENV, HUB, PHOTOS },
  });
  assert.equal((await post({ photo: 'p00000001', action: 'reject' })).status, 200);
  assert.equal(HUB.calls.length, 0);
  assert.equal((await post({ photo: 'p00000001', action: 'approve' })).status, 200);
  assert.equal((await post({ action: 'approve-user', uid: 'student-1' })).status, 200);
  assert.deepEqual(HUB.calls.map((call) => JSON.parse(call.init.body)), [
    { uid: 'student-1', key: 'upload:p00000001', kind: 'upload' },
    { uid: 'student-1', keys: ['upload:p00000001'], kind: 'upload' },
  ]);
}));
