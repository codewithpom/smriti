import test from 'node:test';
import assert from 'node:assert/strict';
import { world, A, B, C, G } from './runtime.mjs';

async function open(w, game, seats, isPrivate = false) {
  const host = await w.join(w.hub(), A);
  await host.say({ t: 'table.new', game, seats, private: isPrivate });
  const id = host.ws.last('table.new').id;
  return { id, host, a: await w.join(w.table(id), A) };
}
const state = (c) => c.ws.last('state');
// Seat 1 calls; whoever wins leaves white to seat 0.
async function toss(a, b) {
  await b.say({ t: 'move', move: { call: 'heads' } });
  const winner = state(a).turn[0];
  await [a, b][winner].say({ t: 'move', move: { choose: winner === 0 ? 'white' : 'black' } });
}

test('chess from sitting down to the leaderboard; only the player to move can move', async () => {
  const w = await world();
  const { id, host, a } = await open(w, 'chess', 2);
  assert.equal(state(a).you, 0);
  const b = await w.join(w.table(id), B), s = await w.join(w.table(id), C);
  assert.equal(state(b).you, null);
  await b.say({ t: 'sit' });
  assert.equal(state(a).status, 'playing'); // full table starts by itself
  assert.equal(state(b).you, 1);
  assert.equal(state(s).spectators, 1);
  await toss(a, b);
  assert.equal(state(s).legal ?? null, null);
  assert.equal(state(b).legal ?? null, null);
  assert.ok(state(a).legal.length === 20);
  const move = (m) => ({ t: 'move', move: { from: m.slice(0, 2), to: m.slice(2) } });
  await s.say(move('e2e4'));
  assert.equal(s.ws.last('error').code, 'not_seated');
  await s.say({ t: 'sit' });
  assert.equal(s.ws.last('error').code, 'full');
  await b.say(move('e7e5'));
  assert.equal(b.ws.last('error').code, 'not_your_turn');
  await a.say(move('e2e5'));
  assert.equal(a.ws.last('error').code, 'illegal');
  const writes = w.table(id).ctxForTest.writes;
  await a.say({ t: 'move' });
  await a.say('{{{');
  await a.say({ t: 'move', move: { from: 'e2', to: 'e4' }, seat: 1, you: 1, uid: 'ub' });
  assert.equal(state(b).view.history.length, 1);
  assert.equal(w.table(id).ctxForTest.writes - writes, 1);
  await b.say(move('e7e5'));
  w.hibernate('table', id); // nothing is lost when the object sleeps
  await a.say(move('f1c4')); await b.say(move('b8c6')); await a.say(move('d1h5')); await b.say(move('g8f6')); await a.say(move('h5f7'));
  assert.deepEqual([state(s).status, state(s).result.winners], ['finished', [0]]);
  await b.say(move('a7a6'));
  assert.equal(state(b).status, 'finished');
  await host.say({ t: 'board', game: 'chess' });
  assert.deepEqual(host.ws.last('board').rows.map((r) => [r.uid, r.wins]), [['ua', 1], ['ub', 0]]);
  assert.equal(host.ws.last('coins').coins, 25);
  assert.equal(host.ws.last('tables').tables.length, 0);
});

test('spectators and opponents never receive hidden cards', async () => {
  const w = await world();
  const { id, a } = await open(w, 'uno', 3);
  const b = await w.join(w.table(id), B), s = await w.join(w.table(id), C);
  await b.say({ t: 'sit' });
  await b.say({ t: 'start' });
  assert.equal(b.ws.last('error').code, 'not_host');
  await a.say({ t: 'start' });
  assert.equal(state(s).status, 'playing');
  assert.equal(state(s).view.hand, null);
  assert.equal(state(a).view.hand.length, 7);
  assert.notDeepEqual(state(a).view.hand, state(b).view.hand);
  for (const m of s.ws.sent) assert.ok(!/"hand":\[|"hands"|"deck":\[|"state":\{/.test(JSON.stringify(m)));
  assert.ok(!JSON.stringify(state(b)).includes(JSON.stringify(state(a).view.hand)));
});

test('a secret hand cricket pick does not leak through any message', async () => {
  const w = await world();
  const { id, a } = await open(w, 'handcricket', 2);
  const b = await w.join(w.table(id), B);
  await b.say({ t: 'sit' });
  await b.say({ t: 'move', move: { call: 'heads' } });
  const winner = state(a).turn[0];
  await [a, b][winner].say({ t: 'move', move: { choose: 'bat' } });
  const { striker, bowler } = state(a).view;
  const other = [a, b][bowler];
  const seen = other.ws.sent.length;
  await [a, b][striker].say({ t: 'move', move: { pick: 4 } });
  const after = other.ws.sent.slice(seen);
  assert.ok(after.length > 0);
  // `legal` lists every pick 1-6 for whoever still has to choose, so it says nothing about the other seat.
  for (const m of after) assert.ok(!/"pick":4|"bat":4/.test(JSON.stringify({ ...m, legal: null })));
  assert.deepEqual(state(other).view.picked, [striker]);
});

test('private tables refuse strangers until they are invited', async () => {
  const w = await world();
  const { id, host } = await open(w, 'chess', 2, true);
  const refused = (await w.join(w.table(id), B)).ws;
  assert.equal(refused.closed.code, 4003);
  // Told in a message as well: over a real network the close alone did not arrive.
  assert.deepEqual(refused.sent, [{ t: 'error', code: 'private' }]);
  await host.say({ t: 'invite', table: id, pid: 'S1002' });
  const b = await w.join(w.table(id), B);
  assert.equal(b.ws.closed, null);
  await b.say({ t: 'sit' });
  assert.equal(state(b).status, 'playing');
});

test('timers: an absent chess player forfeits, and a quick forfeit is not ranked', async () => {
  const w = await world();
  const { id, host, a } = await open(w, 'chess', 2);
  const b = await w.join(w.table(id), B);
  assert.ok(w.table(id).ctxForTest.alarm > Date.now()); // a waiting table has only its idle clock (rooms.test.mjs)
  await b.say({ t: 'sit' });
  assert.ok(w.table(id).ctxForTest.alarm > Date.now());
  await toss(a, b);
  const real = Date.now;
  Date.now = () => real() + 181000;
  try { await w.table(id).alarm(); await w.settle(); } finally { Date.now = real; }
  assert.deepEqual(state(b).result.winners, [1]);
  await host.say({ t: 'board', game: 'chess' });
  assert.equal(host.ws.last('board').rows.filter((r) => r.wins + r.losses > 0).length, 0);
  assert.equal(host.ws.all('coins').filter((c) => c.coins > 0).length, 0);
  assert.equal(state(a).status, 'finished');
});

test('an early alarm does not cost anyone a turn', async () => {
  const w = await world();
  const { id, a } = await open(w, 'chess', 2);
  await (await w.join(w.table(id), B)).say({ t: 'sit' });
  await w.table(id).alarm();
  await w.settle();
  assert.equal(state(a).status, 'playing');
  assert.ok(w.table(id).ctxForTest.alarm > Date.now());
});

test('resigning mid-game: two players end it, three play on', async () => {
  const w = await world();
  const { id, a } = await open(w, 'ludo', 3);
  const b = await w.join(w.table(id), B), g = await w.join(w.table(id), G);
  await b.say({ t: 'sit' }); await g.say({ t: 'sit' });
  await b.say({ t: 'resign' });
  assert.equal(state(a).status, 'playing');
  assert.ok(!state(a).turn.includes(1));
  await b.say({ t: 'resign' });
  assert.equal(state(a).status, 'playing');
  await g.say({ t: 'resign' });
  assert.deepEqual(state(a).result.winners, [0]);
});

test('leaving before the start frees the seat; reconnecting mid-game keeps it', async () => {
  const w = await world();
  const { id, a } = await open(w, 'chess', 2);
  const b = await w.join(w.table(id), B);
  await a.say({ t: 'leave' });
  assert.equal(state(a).you, null);
  await a.say({ t: 'sit' }); await b.say({ t: 'sit' });
  await w.drop(b);
  assert.equal(state(a).players.find((p) => p.uid === 'ub').online, false);
  const back = await w.join(w.table(id), B);
  assert.equal(state(back).you, 1);
  assert.equal(state(a).players.find((p) => p.uid === 'ub').online, true);
});

test('a table that was never created does not exist', async () => {
  const w = await world();
  const r = await w.join(w.table('zzzzzzzzzz'), A);
  assert.equal(r.ws, null);
  assert.equal(r.response.status, 404);
});
