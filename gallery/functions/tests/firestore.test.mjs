import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { firestoreDb, resetFirestoreTokenCache } from '../_shared/firestore.js';

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ENV = {
  FIREBASE_PROJECT_ID: 'student-gallery-test',
  GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
    client_email: 'svc@example.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  }),
};
const ROOT = 'projects/student-gallery-test/databases/(default)/documents';
const BASE = `https://firestore.googleapis.com/v1/${ROOT}`;
let calls;

function fake(...replies) {
  return async (url, init = {}) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      calls.push({ url, scope: JSON.parse(Buffer.from(init.body.get('assertion').split('.')[1], 'base64url')).scope });
      return Response.json({ access_token: 'server-token', expires_in: 3600 });
    }
    calls.push({ url, method: init.method, headers: init.headers, body: init.body && JSON.parse(init.body) });
    const reply = replies.shift();
    return reply instanceof Response ? reply : Response.json(reply);
  };
}

beforeEach(() => {
  calls = [];
  resetFirestoreTokenCache();
});

test('requests carry a cached datastore token, and a missing document is null', async () => {
  const db = firestoreDb(ENV, fake({ fields: { a: { stringValue: 'x' } } }, new Response('{}', { status: 404 })));
  assert.deepEqual(await db.get('users/u1'), { a: 'x' });
  assert.equal(await db.get('votes/fp3:0__u1'), null);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].scope, 'https://www.googleapis.com/auth/datastore');
  assert.equal(calls[1].headers.authorization, 'Bearer server-token');
  assert.equal(calls[1].url, `${BASE}/users/u1`);
  assert.equal(calls[2].url, `${BASE}/votes/fp3%3A0__u1`);
});

test('list follows every page', async () => {
  const doc = (id) => ({ name: `${ROOT}/votes/${id}`, fields: {} });
  const db = firestoreDb(ENV, fake({ documents: [doc('a')], nextPageToken: 'next' }, { documents: [doc('b')] }));
  assert.deepEqual(await db.list('votes'), [{ id: 'a' }, { id: 'b' }]);
  assert.equal(calls[1].url, `${BASE}/votes?pageSize=300`);
  assert.equal(calls[2].url, `${BASE}/votes?pageSize=300&pageToken=next`);
});

test('query uses one equality filter and getMany reports missing documents as null', async () => {
  const db = firestoreDb(ENV, fake(
    [{ document: { name: `${ROOT}/votes/v1`, fields: { qid: { stringValue: 'c1' } } } }, { readTime: 'now' }],
    [{ found: { name: `${ROOT}/users/a`, fields: { pid: { stringValue: 'S1001' } } } }, { missing: `${ROOT}/users/b` }],
  ));
  assert.deepEqual(await db.query('votes', 'qid', 'c1'), [{ id: 'v1', qid: 'c1' }]);
  assert.deepEqual(calls[1].body.structuredQuery.where.fieldFilter, { field: { fieldPath: 'qid' }, op: 'EQUAL', value: { stringValue: 'c1' } });
  assert.deepEqual(await db.getMany(['users/a', 'users/b']), { 'users/a': { pid: 'S1001' }, 'users/b': null });
  assert.deepEqual(calls[2].body.documents, [`${ROOT}/users/a`, `${ROOT}/users/b`]);
});

test('merge quotes field paths, masks only the given fields and adds array transforms', async () => {
  const db = firestoreDb(ENV, fake({}));
  await db.merge('meta/progress', [[['settled', 'fp3:0'], true], [['settled', 'a.b`c'], true], [['updatedAt'], new Date(0)]], {
    union: { disputed: ['c2'] },
    remove: { disputed: ['c1'] },
  });
  const [write] = calls[1].body.writes;
  assert.equal(calls[1].url, `${BASE}:commit`);
  assert.equal(write.update.name, `${ROOT}/meta/progress`);
  assert.deepEqual(write.updateMask.fieldPaths, ['settled.`fp3:0`', 'settled.`a.b\\`c`', 'updatedAt']);
  assert.deepEqual(write.update.fields.settled.mapValue.fields['fp3:0'], { booleanValue: true });
  assert.deepEqual(write.update.fields.updatedAt, { timestampValue: '1970-01-01T00:00:00.000Z' });
  assert.deepEqual(write.updateTransforms, [
    { fieldPath: 'disputed', appendMissingElements: { values: [{ stringValue: 'c2' }] } },
    { fieldPath: 'disputed', removeAllFromArray: { values: [{ stringValue: 'c1' }] } },
  ]);
  assert.equal(write.currentDocument, undefined);
});

test('every supported type survives a round trip', async () => {
  const value = { s: 'x', b: false, i: 7, d: 1.5, t: new Date('2026-01-02T03:04:05.000Z'), n: null, a: [1, 'two', []], m: { inner: { ok: true } } };
  const writer = firestoreDb(ENV, fake({}));
  await writer.merge('meta/x', Object.entries(value).map(([key, item]) => [[key], item]));
  const { fields } = calls[1].body.writes[0].update;
  assert.deepEqual(fields.i, { integerValue: '7' });
  assert.deepEqual(fields.d, { doubleValue: 1.5 });
  const reader = firestoreDb(ENV, fake({ fields }));
  assert.deepEqual(await reader.get('meta/x'), value);
});

test('missing credentials and failed calls have their own errors', async () => {
  assert.throws(() => firestoreDb({ FIREBASE_PROJECT_ID: 'student-gallery-test' }), /firestore_not_configured/);
  assert.throws(() => firestoreDb({ ...ENV, FIREBASE_PROJECT_ID: '' }), /firestore_not_configured/);
  const denied = firestoreDb(ENV, fake(new Response('{}', { status: 403 }), new Response('{}', { status: 500 })));
  await assert.rejects(denied.get('users/u'), /firestore_unavailable/);
  await assert.rejects(denied.merge('users/u', [[['a'], 1]]), /firestore_unavailable/);
  resetFirestoreTokenCache();
  const offline = firestoreDb(ENV, async () => { throw new Error('offline'); });
  await assert.rejects(offline.list('votes'), /firestore_unavailable/);
});
