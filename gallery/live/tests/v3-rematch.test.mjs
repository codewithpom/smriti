// One-tap rematch (CONTRACT.md, Games v3).
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, A, B, C, G } from './runtime.mjs';

const state = (c) => c.ws.last('state');
async function finished(game, users, { options, isPrivate = false } = {}) {
  const w = await world();
  const host = await w.join(w.hub(), users[0]);
  await host.say({ t: 'table.new', game, seats: users.length, private: isPrivate, ...(options ? { options } : {}) });
  const { id } = host.ws.last('table.new');
  if (isPrivate) for (const user of users.slice(1)) await host.say({ t: 'invite', table: id, pid: user.pid });
  const seats = [];
  for (const user of users) {
    const c = await w.join(w.table(id), user);
    if (user !== users[0]) await c.say({ t: 'sit' });
    seats.push(c);
  }
  assert.equal(state(seats[0]).status, 'playing');
  return { w, id, host, seats };
}

test('when everyone still there agrees, the same table starts again', async () => {
  const options = { overs: 5, wickets: 4 };
  const { w, id, host, seats: [a, b] } = await finished('handcricket', [A, B], { options });
  await a.say({ t: 'rematch' });
  assert.equal(a.ws.last('error').code, 'illegal'); // still playing
  await b.say({ t: 'resign' });
  const s = await w.join(w.table(id), G);
  await s.say({ t: 'rematch' });
  assert.equal(s.ws.last('error').code, 'not_seated');
  assert.deepEqual(state(a).rematch, []);
  await a.say({ t: 'rematch' });
  await a.say({ t: 'rematch' });
  assert.deepEqual(state(b).rematch, [0]);
  assert.equal(b.ws.last('rematch'), undefined);
  await b.say({ t: 'rematch' });
  const next = b.ws.last('rematch').id;
  assert.match(next, /^[a-z0-9]{10}$/);
  assert.notEqual(next, id);
  assert.deepEqual([a.ws.last('rematch').id, s.ws.last('rematch').id], [next, next]);
  const again = await w.join(w.table(next), B);
  const now = state(again);
  assert.deepEqual([now.status, now.you, now.options, now.players.map((p) => [p.uid, p.team])], ['playing', 1, options, [['ua', 0], ['ub', 1]]]);
  assert.ok(w.table(next).ctxForTest.alarm > Date.now());
  assert.equal(host.ws.last('tables').tables.find((t) => t.id === next).status, 'playing');
  await a.say({ t: 'rematch' }); // too late: just told where to go
  assert.equal(a.ws.last('rematch').id, next);
  assert.equal(host.ws.last('tables').tables.length, 1);
});

test('someone who left is not waited for; those who resigned are not asked', async () => {
  const { w, seats: [a, b, c] } = await finished('ludo', [A, B, C]);
  await c.say({ t: 'resign' });
  await b.say({ t: 'resign' });
  await c.say({ t: 'rematch' });
  assert.equal(c.ws.last('error').code, 'not_seated');
  await a.say({ t: 'rematch' });
  assert.equal(a.ws.last('rematch'), undefined); // one vote is not a game

  const two = await finished('ludo', [A, B, C]);
  const data = two.w.table(two.id).data;
  Object.assign(data, { status: 'finished', deadline: null, result: { winners: [0], draw: false, reason: 'win' }, cleanupAt: Date.now() + 1e6 });
  await two.seats[0].say({ t: 'rematch' });
  await two.seats[1].say({ t: 'rematch' });
  assert.equal(two.seats[0].ws.last('rematch'), undefined);
  await two.w.drop(two.seats[2]);
  const next = two.seats[0].ws.last('rematch').id;
  assert.equal(two.w.table(next).data.players.length, 2);
  assert.ok(w);
});

test('a private table stays private and keeps its guests', async () => {
  const { w, seats: [a, b] } = await finished('chess', [A, B], { isPrivate: true });
  await b.say({ t: 'resign' });
  await a.say({ t: 'rematch' });
  await b.say({ t: 'rematch' });
  const next = a.ws.last('rematch').id;
  const stranger = await w.join(w.table(next), C);
  assert.equal(stranger.ws.last('error').code, 'private');
  const watcher = await w.join(w.hub(), C);
  assert.equal(watcher.ws.last('hello').tables.length, 0);
});

test('a finished table stored before this version can still offer a rematch', async () => {
  const { w, id, seats: [a, b] } = await finished('chess', [A, B]);
  await b.say({ t: 'resign' });
  const { data } = w.table(id);
  delete data.rematch;
  delete data.rematchId;
  await a.say({ t: 'rematch' });
  await b.say({ t: 'rematch' });
  assert.ok(a.ws.last('rematch').id);
});

test('only people who are there count, and a voter who comes back is counted', async () => {
  const { w, id, seats: [a, b, c] } = await finished('ludo', [A, B, C]);
  const { data } = w.table(id);
  Object.assign(data, { status: 'finished', deadline: null, result: { winners: [0], draw: false, reason: 'win' }, cleanupAt: Date.now() + 1e6 });
  await a.say({ t: 'rematch' });
  await b.say({ t: 'rematch' });
  await w.drop(b);
  await w.drop(c);
  assert.equal(data.rematchId, null); // one voter alone does not start a game
  const back = await w.join(w.table(id), B);
  await w.settle();
  const next = a.ws.last('rematch').id;
  assert.equal(back.ws.last('rematch').id, next);
  const late = await w.join(w.table(id), B);
  assert.equal(late.ws.last('rematch').id, next);
  const watcher = await w.join(w.table(id), C);
  assert.equal(watcher.ws.last('rematch'), undefined);
});
