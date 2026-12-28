// The beta-testing route: reading and editing a running UNO table.
import test from 'node:test';
import assert from 'node:assert/strict';
import { world } from './runtime.mjs';
import { onRequestPost } from '../../functions/api/debug/table/[id].js';

const ID = 'abcdefghij';
const KEY = 'k'.repeat(32);

async function running(game = 'uno') {
  const w = await world({ DEBUG_KEY: KEY });
  const players = ['u1', 'u2'].map((uid) => ({ uid, pid: '', label: uid }));
  await w.env.TABLE.get(ID).fetch('https://live/init', { method: 'POST', body: JSON.stringify({ id: ID, game, seats: 2, host: players[0], players, start: true }) });
  const call = (body = {}, key = KEY, env = w.env) => onRequestPost({ env, params: { id: ID }, request: new Request('https://site/x', { method: 'POST', headers: { 'x-debug-key': key }, body: JSON.stringify(body) }) });
  return { w, call };
}

test('a wrong key or no configured key looks like a missing page', async () => {
  const { w, call } = await running();
  assert.equal((await call({}, 'wrong')).status, 404);
  assert.equal((await call({}, KEY, { ...w.env, DEBUG_KEY: undefined })).status, 404);
});

test('it reads the hands and applies edits', async () => {
  const { call } = await running();
  const read = async (body) => (await call(body)).json();
  const first = await read();
  assert.deepEqual(first.state.hands.map((hand) => hand.length), [7, 7]);
  const card = { c: 'w', v: '+4' };
  assert.deepEqual((await read({ op: 'add', seat: 1, card })).state.hands[1].at(-1), card);
  assert.equal((await read({ op: 'remove', seat: 1, index: 7, card })).state.hands[1].length, 7);
  const topped = await read({ op: 'top', card, color: 'g' });
  assert.deepEqual([topped.state.discard.at(-1), topped.state.color], [card, 'g']);
  assert.equal((await read({ op: 'turn', seat: 1 })).state.current, 1);
});

test('bad edits change nothing', async () => {
  const { call } = await running();
  const before = await (await call()).json();
  for (const body of [{ op: 'add', seat: 5, card: { c: 'r', v: '1' } }, { op: 'add', seat: 0, card: { c: 'r', v: '+4' } }, { op: 'remove', seat: 0, index: 0, card: { c: 'w', v: 'nope' } }, { op: 'top', card: { c: 'w', v: 'wild' } }, { op: 'zap' }]) {
    assert.equal((await call(body)).status, 400);
  }
  assert.deepEqual(await (await call()).json(), before);
});

test('a picked Ludo roll is used once and only for that seat', async () => {
  const { w, call } = await running('ludo');
  const read = async (body) => (await call(body)).json();
  assert.equal((await call({ op: 'die', seat: 0, die: 7 })).status, 400);
  assert.equal((await call({ op: 'die', seat: 2, die: 6 })).status, 400);
  const { turn } = await read();
  assert.deepEqual((await read({ op: 'die', seat: turn, die: 6 })).dice, { [turn]: 6 });
  const player = await w.join(w.table(ID), { uid: `u${turn + 1}`, pid: '' });
  await player.say(JSON.stringify({ t: 'move', move: { roll: true } }));
  const after = await read();
  assert.equal(after.die, 6);
  assert.deepEqual(after.dice, {});
});
