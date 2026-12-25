import test from 'node:test';
import assert from 'node:assert/strict';
import { world, A, B, C } from './runtime.mjs';

const MIN = 60_000;
const state = (c) => c.ws.last('state');

// The clock is the only thing a test moves; the alarm is fired by hand, as Cloudflare would.
function clock(t, start = Date.parse('2026-12-25T10:00:00Z')) {
  let now = start;
  t.mock.method(Date, 'now', () => now);
  return { at: () => now, move: (ms) => { now += ms; } };
}

async function open(w, game, seats) {
  const host = await w.join(w.hub(), A);
  await host.say({ t: 'table.new', game, seats, private: false });
  const id = host.ws.last('table.new').id;
  return { id, host, a: await w.join(w.table(id), A) };
}

test('a waiting table with no seated player connected closes after 2 minutes', async (t) => {
  const time = clock(t);
  const w = await world();
  const { id, host, a } = await open(w, 'chess', 2);
  const start = time.at();
  await w.drop(a);
  assert.equal(w.table(id).ctxForTest.alarm, start + 2 * MIN);
  time.move(MIN + 59_000);
  await w.table(id).alarm();
  assert.notEqual(w.table(id).data, null);
  time.move(2_000);
  await w.table(id).alarm();
  assert.equal(w.table(id).data, null);
  assert.ok(!w.hub().lobby().some((entry) => entry.id === id));
  assert.ok(host);
});

test('a seated player returning cancels the 2 minute close', async (t) => {
  const time = clock(t);
  const w = await world();
  const { id, a } = await open(w, 'chess', 2);
  await w.drop(a);
  time.move(MIN);
  await w.join(w.table(id), A); // back before the 2 minutes are up
  time.move(2 * MIN);
  await w.table(id).alarm();
  assert.equal(w.table(id).data.status, 'waiting');
  assert.notEqual(w.table(id).data, null);
});

test('a lone host who stays connected still closes after 10 minutes', async (t) => {
  const time = clock(t);
  const w = await world();
  const { id } = await open(w, 'chess', 2);
  const start = time.at();
  assert.equal(w.table(id).ctxForTest.alarm, start + 2 * MIN - 2 * MIN + 10 * MIN);
  time.move(9 * MIN);
  await w.table(id).alarm();
  assert.notEqual(w.table(id).data, null);
  time.move(MIN);
  await w.table(id).alarm();
  assert.equal(w.table(id).data, null);
});

test('two seated players who stay connected never close the waiting table', async (t) => {
  const time = clock(t);
  const w = await world();
  const { id, host, a } = await open(w, 'uno', 3);
  const b = await w.join(w.table(id), B);
  await b.say({ t: 'sit' });
  assert.equal(state(a).status, 'waiting');
  time.move(30 * MIN);
  await w.table(id).alarm();
  assert.notEqual(w.table(id).data, null);
  assert.equal(state(a).status, 'waiting');
  assert.ok(host);
});

test('a started game keeps its turn alarm and is not closed by the idle clock', async (t) => {
  const time = clock(t);
  const w = await world();
  const { id, a } = await open(w, 'chess', 2);
  const b = await w.join(w.table(id), B);
  await b.say({ t: 'sit' });
  assert.equal(state(a).status, 'playing');
  assert.equal(w.table(id).ctxForTest.alarm, state(a).deadline);
  time.move(30 * MIN);
  await w.table(id).alarm();
  assert.notEqual(w.table(id).data, null);
});

test('watchers are unique, listed by name and never include seated players', async () => {
  const w = await world();
  const { id, a } = await open(w, 'chess', 2);
  const c1 = await w.join(w.table(id), C);
  const c2 = await w.join(w.table(id), C); // same person in a second tab
  await c2.say({ t: 'board', game: 'chess' });
  const watchers = state(a).watchers;
  assert.deepEqual(watchers.map((x) => x.pid), [C.pid]);
  assert.equal(state(a).spectators, 1);
  assert.ok(c1);
});
