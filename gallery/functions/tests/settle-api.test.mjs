import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as rsaSign } from 'node:crypto';
import { resetJwksCache } from '../_shared/auth.js';
import { resetFirestoreTokenCache } from '../_shared/firestore.js';
import { onRequestPost, resetQuestionsCache } from '../api/review/settle.js';

const PROJECT = 'student-gallery-test';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' };
const ENV = { FIREBASE_PROJECT_ID: PROJECT, ADMIN_EMAILS: 'admin@example.com' };
const CONFIGURED = {
  ...ENV,
  GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
    client_email: 'svc@example.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  }),
};
let documents;
let objects;
let firestoreDown;
let voted;

const base64url = (value) => Buffer.from(value).toString('base64url');
function token({ uid = 'student-1', email = 'rkmv1234@gmail.com' } = {}) {
  const head = base64url(JSON.stringify({ alg: 'RS256', kid: 'test-key', typ: 'JWT' }));
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const payload = base64url(JSON.stringify({ aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, sub: uid, email, email_verified: true, exp }));
  const input = `${head}.${payload}`;
  return `${input}.${rsaSign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url')}`;
}

const bucket = {
  async get(key) { return objects.has(key) ? { body: objects.get(key) } : null; },
  async put(key, body) { objects.set(key, body); },
};

async function post(body, { as = 'student-1', env = CONFIGURED } = {}) {
  const email = as === 'admin' ? 'admin@example.com' : 'rkmv1234@gmail.com';
  const headers = as ? { authorization: `Bearer ${token({ uid: as, email })}` } : {};
  const request = new Request('https://gallery.test/api/review/settle', { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
  // Restored after each call: without test isolation every file shares globalThis.fetch.
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => responseFor(url, init);
  try {
    const response = await onRequestPost({ request, env: { ...env, PHOTOS: bucket } });
    return { status: response.status, ...await response.json() };
  } finally {
    globalThis.fetch = original;
  }
}

function responseFor(url, init = {}) {
  if (url.startsWith('https://www.googleapis.com/service_accounts/')) return Response.json({ keys: [jwk] });
  if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'server-token', expires_in: 3600 });
  assert.ok(url.startsWith('https://firestore.googleapis.com/'));
  // The sign-in check reads the caller's own profile with the caller's token; everything else is the server's.
  if (init.headers.authorization !== 'Bearer server-token') {
    const status = url.endsWith('/pending') ? 'pending' : 'approved';
    return Response.json({ fields: { status: { stringValue: status } } });
  }
  if (firestoreDown) return new Response('{}', { status: 500 });
  if (url.endsWith(':runQuery')) {
    const vote = { name: `projects/${PROJECT}/databases/(default)/documents/votes/c1__student-1`, fields: { qid: { stringValue: 'c1' }, uid: { stringValue: 'student-1' }, type: { stringValue: 'cluster' }, answer: { stringValue: 'S1001' } } };
    return Response.json(voted ? [{ document: vote }] : []);
  }
  if (url.endsWith(':commit')) {
    documents.push(JSON.parse(init.body).writes[0].update.name.split('/documents/')[1]);
    return Response.json({});
  }
  return new Response('{}', { status: 404 });
}

beforeEach(() => {
  resetJwksCache();
  resetFirestoreTokenCache();
  resetQuestionsCache();
  documents = [];
  objects = new Map([['data/questions.json', JSON.stringify([{ id: 'sp4', type: 'scene', photo: 'p4' }])]]);
  firestoreDown = false;
  voted = false;
});

test('callers must be signed in and approved, and admin actions need an admin', async () => {
  assert.equal((await post({ qid: 'c1' }, { as: null })).status, 401);
  assert.equal((await post('junk', { as: null })).status, 401);
  assert.equal((await post({ qid: 'c1' }, { as: 'pending' })).status, 403);
  for (const body of [{ qid: 'sp4', answer: 'chapel' }, { pid: 'S1050' }, { all: true }]) {
    assert.equal((await post(body)).error, 'admin_required');
  }
  assert.equal(documents.length, 0);
});

test('only the exact request shapes and id patterns are accepted', async () => {
  const bad = [
    'junk', [], {}, { qid: 'x1' }, { qid: 'c1/../x' }, { qid: 5 }, { qid: 'sp4', answer: 'a b' }, { qid: 'sp4', answer: '' },
    { pid: 'S1' }, { pid: 'STAFF_N_A' }, { all: 'yes' }, { qid: 'c1', pid: 'S1050' }, { qid: 'c1', extra: 1 },
  ];
  for (const body of bad) assert.equal((await post(body, { as: 'admin' })).status, 400, JSON.stringify(body));
});

test('a vote check answers with voted and settled', async () => {
  assert.deepEqual(await post({ qid: 'c1' }), { status: 200, ok: true, voted: false, settled: false });
});

test('an admin answer writes the override, queues a corrections file and marks progress', async () => {
  assert.deepEqual(await post({ qid: 'sp4', answer: 'chapel' }, { as: 'admin' }), { status: 200, ok: true, settled: true });
  assert.deepEqual(documents, ['overrides/sp4', 'meta/progress']);
  const key = [...objects.keys()].find((name) => name.startsWith('review/corrections/'));
  assert.match(key, /^review\/corrections\/\d{13}-[0-9a-f-]{36}\.json$/);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(objects.get(key))).scenes, { p4: 'chapel' });
});

test('unknown ids are 404 and Firestore problems are 503', async () => {
  assert.deepEqual(await post({ pid: 'S9999' }, { as: 'admin' }), { status: 404, ok: false, error: 'not_found' });
  assert.equal((await post({ qid: 'c9', answer: 'S1001' }, { as: 'admin' })).status, 404);
  assert.deepEqual(await post({ qid: 'c1' }, { env: ENV }), { status: 503, ok: false, error: 'firestore_not_configured' });
  firestoreDown = true;
  assert.deepEqual(await post({ qid: 'c1' }), { status: 503, ok: false, error: 'firestore_unavailable' });
});

test('a stored vote is offered for coins once per question; no vote and no live service pay nothing', async () => {
  const awards = [];
  const HUB = { idFromName: (name) => name, get: () => ({ fetch: async (url, init) => { awards.push([new URL(url).pathname, JSON.parse(init.body)]); return Response.json({ paid: 5 }); } }) };
  await post({ qid: 'c1' }, { env: { ...CONFIGURED, HUB } });
  assert.equal(awards.length, 0);
  voted = true;
  assert.equal((await post({ qid: 'c1' }, { env: { ...CONFIGURED, HUB } })).voted, true);
  assert.deepEqual(awards, [['/award', { uid: 'student-1', key: 'review:c1', kind: 'review' }]]);
  assert.equal((await post({ qid: 'c1' })).status, 200);
  const broken = { idFromName: (name) => name, get: () => ({ fetch: async () => { throw new Error('down'); } }) };
  assert.equal((await post({ qid: 'c1' }, { env: { ...CONFIGURED, HUB: broken } })).status, 200);
});
