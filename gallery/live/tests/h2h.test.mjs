// Head to head: the record between two people (CONTRACT.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, A, B, C } from './runtime.mjs';
import { rivalLine, rankRivals } from '../../js/games/rivals.js';

const result = (w, id, players, winners, extra = {}) => w.hub().fetch(new Request('https://do/result', {
  method: 'POST',
  body: JSON.stringify({ id, game: 'chess', players, winners, draw: false, ranked: true, played: 0, ...extra }),
}));

const ask = async (client, uids, game = 'chess') => {
  await client.say({ t: 'h2h', game, uids });
  return client.ws.last('h2h').rows;
};

const id = (n) => `tabletest${n}`;
const P = (user, extra = {}) => ({ uid: user.uid, pid: user.pid, label: user.label, ...extra });

test('each side sees its own record, per game and overall, once per result', async () => {
  const w = await world();
  const a = await w.join(w.hub(), A);
  const b = await w.join(w.hub(), B);
  await result(w, id(1), [P(A), P(B)], [A.uid]);
  await result(w, id(1), [P(A), P(B)], [A.uid]);
  await result(w, id(2), [P(A), P(B)], [B.uid], { game: 'ludo' });
  await result(w, id(3), [P(A), P(B)], [], { draw: true });
  assert.deepEqual(await ask(a, [B.uid, A.uid]), [{ uid: B.uid, here: [1, 0, 1], all: [1, 1, 1] }]);
  assert.deepEqual(await ask(b, [A.uid]), [{ uid: A.uid, here: [0, 1, 1], all: [1, 1, 1] }]);
  assert.ok(a.ws.last('h2h.changed'));
});

test('unranked results, team mates and two losers do not count', async () => {
  const w = await world();
  const a = await w.join(w.hub(), A);
  const b = await w.join(w.hub(), B);
  await result(w, id(1), [P(A), P(B)], [A.uid], { ranked: false });
  await result(w, id(2), [P(A, { team: 0 }), P(B, { team: 0 }), P(C, { team: 1 })], [A.uid, B.uid], { game: 'handcricket' });
  await result(w, id(3), [P(C), P(A), P(B)], [C.uid], { game: 'uno' });
  assert.deepEqual(await ask(a, [B.uid]), [{ uid: B.uid, here: [0, 0, 0], all: [0, 0, 0] }]);
  assert.deepEqual((await ask(b, [C.uid], 'uno'))[0].here, [0, 1, 0]);
});

test('bad requests are refused', async () => {
  const w = await world();
  const a = await w.join(w.hub(), A);
  for (const bad of [{ game: 'nope', uids: [B.uid] }, { game: 'chess', uids: [] }, { game: 'chess', uids: 'x' }]) {
    await a.say({ t: 'h2h', ...bad });
    assert.equal(a.ws.last('error').code, 'bad_message');
  }
});

test('the line says who is ahead', () => {
  const line = (here, all = here) => rivalLine('Asha', { here, all });
  assert.equal(line([0, 0, 0]), 'First match against Asha');
  assert.equal(line([5, 3, 0]), 'You lead Asha 5–3');
  assert.equal(line([1, 4, 1]), 'Asha leads you 4–1 · 1 draw');
  assert.equal(line([2, 2, 0]), 'Level with Asha, 2–2');
  assert.equal(line([0, 0, 0], [3, 1, 0]), 'You lead Asha 3–1 in other games');
  assert.deepEqual(rankRivals([{ uid: 1, all: [0, 0, 0] }, { uid: 2, all: [1, 1, 0] }]).map((r) => r.uid), [2, 1]);
});

test('ranked games kept in history before this change are counted once', async () => {
  const w = await world();
  await result(w, id(1), [P(A), P(B)], [A.uid], { played: 30 });
  const hub = w.hub();
  hub.sql('DELETE FROM rivals');
  hub.sql('DELETE FROM rivals_counted');
  hub.countOldRivals();
  hub.countOldRivals();
  const a = await w.join(w.hub(), A);
  assert.deepEqual((await ask(a, [B.uid]))[0].here, [1, 0, 0]);
});
