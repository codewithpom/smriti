import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as rsaSign, verify as rsaVerify } from 'node:crypto';
import { resetJwksCache } from '../_shared/auth.js';
import { signedReadUrl, resetFirebaseTokenCache } from '../_shared/gcs.js';
import { onRequestGet as getLinks, resetLinksCache } from '../api/links.js';

const PROJECT = 'links-test';
const BUCKET = 'links-test.firebasestorage.app';
const CLIENT = 'site@links-test.iam.gserviceaccount.com';
const login = generateKeyPairSync('rsa', { modulusLength: 2048 });
const site = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...login.publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' };
const ENV = {
  FIREBASE_PROJECT_ID: PROJECT, PHOTOS_BACKEND: 'firebase', FIREBASE_STORAGE_BUCKET: BUCKET,
  GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: CLIENT, private_key: site.privateKey.export({ type: 'pkcs8', format: 'pem' }) }),
};
const hash = (c) => c.repeat(16);
const file = (name, c) => ({ hash: hash(c), key: `web/${name}-${hash(c)}.json`, size: 10 });
const NAMES = ['photos', 'people', 'graph', 'questions', 'clusters'];

let index; let status; let indexReads;
const b64 = (v) => Buffer.from(v).toString('base64url');
function token(uid) {
  const input = `${b64(JSON.stringify({ alg: 'RS256', kid: 'k', typ: 'JWT' }))}.${b64(JSON.stringify({ aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, sub: uid, email: 'rkmv1234@gmail.com', email_verified: true, exp: Math.floor(Date.now() / 1000) + 600 }))}`;
  return `${input}.${rsaSign('RSA-SHA256', Buffer.from(input), login.privateKey).toString('base64url')}`;
}
const call = (query = '', { uid = 'u1', headers, env = ENV } = {}) => getLinks({
  request: new Request(`https://x.test/api/links${query}`, { headers: headers ?? { authorization: `Bearer ${token(uid)}` } }), env, params: {},
});

describe('private download links', () => {
let realFetch;
after(() => { globalThis.fetch = realFetch; });
before(() => {
  realFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes('/jwk/')) return Response.json({ keys: [jwk] }, { headers: { 'cache-control': 'max-age=3600' } });
    if (url.startsWith('https://firestore.googleapis.com/')) {
      return status ? Response.json({ fields: { status: { stringValue: status }, email: { stringValue: 'rkmv1234@gmail.com' } } }) : new Response('{}', { status: 404 });
    }
    if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 't', expires_in: 3600 });
    if (url.includes(encodeURIComponent('web/index.json'))) {
      indexReads += 1;
      return index ? Response.json(index) : new Response('', { status: 404 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
});
beforeEach(() => {
  resetJwksCache(); resetFirebaseTokenCache(); resetLinksCache();
  status = 'approved'; indexReads = 0;
  index = { version: 1, files: Object.fromEntries(NAMES.map((n, i) => [n, file(n, 'abcde'[i])])), previous: [] };
});

// Rebuilds what Google checks, so a valid signature here is a link that works there.
function checkSignature(link, key) {
  const url = new URL(link);
  assert.equal(url.origin, 'https://storage.googleapis.com');
  assert.equal(url.pathname, `/${BUCKET}/${key}`);
  const q = url.searchParams;
  const signature = Buffer.from(q.get('X-Goog-Signature'), 'hex');
  const query = [...q].filter(([k]) => k !== 'X-Goog-Signature').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).sort().join('&');
  const canonical = ['GET', url.pathname, query, 'host:storage.googleapis.com', '', 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const date = q.get('X-Goog-Date');
  const scope = `${date.slice(0, 8)}/auto/storage/goog4_request`;
  assert.match(date, /^\d{8}T\d{6}Z$/);
  assert.equal(q.get('X-Goog-Algorithm'), 'GOOG4-RSA-SHA256');
  assert.equal(q.get('X-Goog-Credential'), `${CLIENT}/${scope}`);
  assert.equal(q.get('X-Goog-SignedHeaders'), 'host');
  const toSign = ['GOOG4-RSA-SHA256', date, scope, createHash('sha256').update(canonical).digest('hex')].join('\n');
  assert.ok(rsaVerify('RSA-SHA256', Buffer.from(toSign), site.publicKey, signature), 'signature');
  return Number(q.get('X-Goog-Expires'));
}

test('a signed link is valid, names one file and lasts 60 seconds', async () => {
  const link = await signedReadUrl(ENV, 'web/photos-aa.json', { now: () => Date.UTC(2026, 11, 23, 1, 2, 3) });
  assert.equal(checkSignature(link, 'web/photos-aa.json'), 60);
  assert.equal(new URL(link).searchParams.get('X-Goog-Date'), '20261223T010203Z');
});

test('an approved user gets a working link for each file, never cached by the browser', async () => {
  const response = await call();
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const { ok, files } = await response.json();
  assert.equal(ok, true);
  assert.deepEqual(Object.keys(files).sort(), [...NAMES].sort());
  for (const name of NAMES) {
    assert.equal(files[name].hash, index.files[name].hash);
    assert.equal(checkSignature(files[name].url, index.files[name].key), 60);
  }
});

test('files the phone already has get no link', async () => {
  const { files } = await (await call(`?have=photos:${hash('a')},people:${hash('9')}`)).json();
  assert.equal(files.photos.url, undefined);
  assert.equal(files.photos.hash, hash('a'));
  assert.ok(files.people.url, 'an out-of-date copy gets a link');
});

test('signed-out, pending and blocked users get no link', async () => {
  const none = await call('', { headers: {} });
  assert.equal(none.status, 401);
  for (const s of ['pending', 'blocked', null]) {
    status = s;
    const response = await call('', { uid: `user-${s}` });
    assert.equal(response.status, 403);
    assert.doesNotMatch(await response.text(), /X-Goog/);
  }
  assert.equal(indexReads, 0);
});

test('no list yet, a damaged list or another storage backend means use the old route', async () => {
  index = null;
  assert.equal((await call()).status, 404);
  resetLinksCache();
  index = { version: 1, files: { photos: { hash: 'zz', key: 'state/faces.json' } } };
  const damaged = await call();
  assert.equal(damaged.status, 404, 'only web/<name>-<hash>.json may ever be signed');
  resetLinksCache();
  assert.equal((await call('', { env: { ...ENV, PHOTOS_BACKEND: 'kv' } })).status, 404);
});

test('the version list is read from Google at most once a minute', async () => {
  await call(); await call(); await call();
  assert.equal(indexReads, 1);
});
});
