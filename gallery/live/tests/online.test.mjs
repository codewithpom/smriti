import test from 'node:test';
import assert from 'node:assert/strict';
import { world, A, B, C, G } from './runtime.mjs';

test('hello lists distinct online pids, the viewer included, guests left out', async () => {
  const w = await world();
  const a = await w.join(w.hub(), A);
  assert.deepEqual(a.ws.last('hello').online, ['S1001']);
  await w.join(w.hub(), G);
  await w.join(w.hub(), A);
  const b = await w.join(w.hub(), B);
  assert.deepEqual(b.ws.last('hello').online, ['S1001', 'S1002']);
});

test('online is broadcast only when the set changes, without a storage write on close', async () => {
  const w = await world();
  const a = await w.join(w.hub(), A);
  const b = await w.join(w.hub(), B);
  assert.deepEqual(a.ws.all('online'), [{ t: 'online', pids: ['S1001', 'S1002'] }]);
  assert.equal(b.ws.all('online').length, 0);
  const second = await w.join(w.hub(), B);
  await w.join(w.hub(), G);
  assert.equal(a.ws.all('online').length, 1);
  w.hibernate('hub', 'hub');
  const writes = w.hub().ctxForTest.writes;
  b.target = second.target = w.hub();
  await w.drop(b);
  assert.equal(a.ws.all('online').length, 1);
  await w.drop(second);
  assert.equal(a.ws.all('online').length, 2);
  assert.deepEqual(a.ws.last('online').pids, ['S1001']);
  await w.hub().webSocketClose(second.ws);
  assert.equal(a.ws.all('online').length, 2);
  assert.equal(w.hub().ctxForTest.writes, writes);
});

test('a closing socket the runtime still lists does not keep a pid online', async () => {
  const w = await world();
  const a = await w.join(w.hub(), A);
  const one = await w.join(w.hub(), C), two = await w.join(w.hub(), C);
  // Not closed by the fake's close(), as during a real close handshake.
  one.ws.close = two.ws.close = () => {};
  await w.hub().webSocketClose(one.ws);
  await w.hub().webSocketError(two.ws);
  assert.deepEqual(a.ws.last('online').pids, ['S1001']);
});


test('the upload catch-up ignores the daily limit, pays once and names the uploader', async () => {
  const w = await world();
  const keys = Array.from({ length: 60 }, (_, i) => `upload:p${i}`);
  const body = { uid: 'u-new', keys, kind: 'upload', backfill: true, pid: 'S1234', label: '' };
  assert.equal((await w.post(w.hub(), '/award', body)).paid, 1200);
  assert.equal((await w.post(w.hub(), '/award', body)).paid, 0);
  assert.equal(w.hub().sql('SELECT pid FROM players WHERE uid = ?', 'u-new')[0].pid, 'S1234');
});
