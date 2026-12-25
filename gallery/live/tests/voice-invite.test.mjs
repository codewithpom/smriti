// Voice invites from the common room and from a game's voice (CONTRACT.md, Voice invites).
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, A, B, C } from './runtime.mjs';
import { fakeCloudflare, VOICE_ENV } from './fake-cloudflare.mjs';

async function setup(isPrivate = true) {
  const cloud = fakeCloudflare();
  const w = await world({ ...VOICE_ENV, fetch: cloud.fetch });
  const host = await w.join(w.hub(), A);
  await host.say({ t: 'table.new', game: 'chess', seats: 2, private: isPrivate });
  const { id } = host.ws.last('table.new');
  return { w, id, a: host, b: await w.join(w.hub(), B), c: await w.join(w.hub(), C) };
}

test('lounge voice invite needs the sender in voice and reaches only the target', async () => {
  const { a, b, c } = await setup();
  await a.say({ t: 'voice.invite', pid: 'S1002' });
  assert.equal(a.ws.last('error').code, 'not_in_voice');
  await a.say({ t: 'voice.join' });
  await a.say({ t: 'voice.invite', pid: 'S1002' });
  assert.deepEqual(a.ws.last('voice.invited'), { t: 'voice.invited', n: 1 });
  assert.equal(b.ws.last('voice.invite').from.uid, 'ua');
  assert.equal(b.ws.last('voice.invite').table, null);
  assert.equal(c.ws.all('voice.invite').length, 0);
  assert.equal(a.ws.all('voice.invite').length, 0);
});

test('lounge voice invite to an offline or bad pid', async () => {
  const { a } = await setup();
  await a.say({ t: 'voice.join' });
  await a.say({ t: 'voice.invite', pid: 'S9999' });
  assert.deepEqual(a.ws.last('voice.invited'), { t: 'voice.invited', n: 0 });
  await a.say({ t: 'voice.invite', pid: 'nope' });
  assert.equal(a.ws.last('error').code, 'bad_message');
  await a.say({ t: 'voice.invite', pid: 'S1001' });
  assert.equal(a.ws.last('error').code, 'bad_message');
});

test('table voice invite needs a seated sender and lets a private table be joined', async () => {
  const { w, id, a, b, c } = await setup();
  await b.say({ t: 'voice.invite', pid: 'S1003', table: id });
  assert.equal(b.ws.last('error').code, 'not_seated');
  await a.say({ t: 'voice.invite', pid: 'S1002', table: id });
  assert.deepEqual(a.ws.last('voice.invited'), { t: 'voice.invited', n: 1 });
  assert.equal(b.ws.last('voice.invite').table.id, id);
  assert.equal(b.ws.all('invite').length, 0); // no game-invite message
  assert.equal(b.ws.last('tables').tables.some((entry) => entry.id === id), true);
  const again = await w.join(w.hub(), B);
  assert.equal(again.ws.last('hello').invites.length, 0); // not a pending game invite later
  const seat = await w.join(w.table(id), B);
  await seat.say({ t: 'sit', team: 'white' });
  assert.equal(seat.ws.all('error').length, 0);
});

test('bring reaches every lounge member except the sender', async () => {
  const { id, a, b, c } = await setup();
  await a.say({ t: 'voice.join' });
  await b.say({ t: 'voice.join' });
  await c.say({ t: 'voice.join' });
  await a.say({ t: 'voice.bring', table: id });
  assert.deepEqual(a.ws.last('voice.invited'), { t: 'voice.invited', n: 2 });
  assert.equal(b.ws.last('voice.invite').table.id, id);
  assert.equal(c.ws.last('voice.invite').table.id, id);
  assert.equal(a.ws.all('voice.invite').length, 0);
  await b.say({ t: 'voice.bring', table: id });
  assert.equal(b.ws.last('error').code, 'not_seated');
});

test('voice invite rate limits: one per target per 30 s, one bring per 60 s', async () => {
  const { id, a, b } = await setup();
  await a.say({ t: 'voice.join' });
  await b.say({ t: 'voice.join' });
  await a.say({ t: 'voice.invite', pid: 'S1002' });
  await a.say({ t: 'voice.invite', pid: 'S1002' });
  assert.equal(a.ws.last('error').code, 'slow_down');
  await a.say({ t: 'voice.bring', table: id });
  await a.say({ t: 'voice.bring', table: id });
  assert.equal(a.ws.last('error').code, 'slow_down');
});
