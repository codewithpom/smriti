// UNO: the call, catching, stacking and rounds (CONTRACT.md, Games v3).
import test from 'node:test';
import assert from 'node:assert/strict';
import uno from '../src/games/uno.js';
import { rngFrom } from './random.mjs';
import { world, A, B, C } from './runtime.mjs';

const rng = () => 0.5;
const card = (code) => (code[0] === 'w' ? { c: 'w', v: code.slice(1) } : { c: code[0], v: code.slice(1) });
function table(hands, { top = 'r7', options = {}, ...rest } = {}) {
  const s = uno.create(hands.length, rng, options);
  return Object.assign(s, { hands: hands.map((h) => h.map(card)), discard: [card(top)], color: top[0], ...rest });
}
const go = (s, seat, move) => uno.move(s, seat, move, rng);
const sizes = (s) => uno.view(s, null).counts;

test('forgetting the call exposes you; a catch costs two cards', () => {
  let s = table([['r5', 'b1'], ['g2', 'g3'], ['y1', 'y2']]);
  s = go(s, 0, { play: 0 }).state;
  assert.equal(uno.view(s, null).exposed, 0);
  assert.equal(uno.anytime(s, 0, { catch: true }), false); // not yourself
  assert.equal(uno.anytime(s, 2, { catch: true }), true);
  const before = JSON.stringify(s);
  const { state, events } = go(s, 2, { catch: true });
  assert.equal(JSON.stringify(s), before);
  assert.deepEqual(sizes(state), [3, 2, 2]);
  assert.deepEqual(events, [{ type: 'catch', seat: 2, target: 0, n: 2 }]);
  assert.deepEqual([uno.view(state, null).exposed, uno.view(state, null).current], [null, 1]);
  assert.throws(() => go(state, 1, { catch: true }), /illegal/);
  assert.deepEqual(state.log.at(-1), { s: 0, a: 'draw', n: 2 });
});

test('calling before the play, or right after it, keeps you safe', () => {
  let s = table([['r5', 'b1'], ['g2', 'g3']]);
  assert.equal(uno.anytime(s, 1, { say: true }), false);
  s = go(s, 0, { say: true }).state;
  assert.equal(uno.view(s, null).called, 0);
  s = go(s, 0, { play: 0 }).state;
  assert.deepEqual([uno.view(s, null).exposed, uno.view(s, null).called], [null, null]);

  let late = go(table([['r5', 'b1'], ['g2', 'g3']]), 0, { play: 0 }).state;
  late = go(late, 0, { say: true }).state;
  assert.equal(uno.view(late, null).exposed, null);
  assert.equal(uno.anytime(late, 1, { catch: true }), false);
});

test('a call does not carry over a turn, and the next normal move ends the chance to catch', () => {
  let s = table([['r5', 'b1'], ['r2', 'g3', 'g4']], { deck: ['y3', 'y4', 'y5', 'y6'].map(card) });
  s = go(s, 0, { say: true }).state;
  s = go(s, 0, { draw: true }).state;
  s = go(s, 0, { pass: true }).state;
  assert.equal(uno.view(s, null).called, null);
  let t = go(table([['r5', 'b1'], ['r2', 'g3', 'g4']]), 0, { play: 0 }).state;
  t = go(t, 1, { play: 0 }).state;
  assert.equal(uno.view(t, null).exposed, null);
  assert.equal(uno.anytime(go(table([['r5', 'b1'], ['r2']]), 0, { play: 0 }).state, 1, { junk: 1 }), false);
});

test('without stacking a +2 is taken at once, as before', () => {
  const s = go(table([['r+2', 'b1', 'b2'], ['g+2', 'g3']]), 0, { play: 0 }).state;
  assert.deepEqual([sizes(s), uno.view(s, null).pending, uno.view(s, null).current], [[2, 4], 0, 0]);
});

test('stacking: +2 on +2, +4 on either, and the draw takes them all', () => {
  const options = { stack: true };
  let s = table([['r+2', 'b1', 'b2'], ['g+2', 'g3', 'r1', 'w+4'], ['w+4', 'g4', 'y2']], { options });
  s = go(s, 0, { play: 0 }).state;
  assert.deepEqual([uno.view(s, null).pending, uno.view(s, null).current, sizes(s)], [2, 1, [2, 4, 3]]);
  const legal = uno.legal(s, 1);
  assert.deepEqual(new Set(legal.map((m) => m.play ?? 'draw')), new Set([0, 3, 'draw']));
  assert.throws(() => go(s, 1, { play: 2 }), /illegal/);
  s = go(s, 1, { play: 0 }).state;
  assert.equal(uno.view(s, null).pending, 4);
  s = go(s, 2, { play: 0, color: 'g' }).state; // allowed although seat 2 holds a green card
  assert.deepEqual([uno.view(s, null).pending, uno.view(s, null).current], [8, 0]);
  assert.deepEqual(uno.legal(s, 0), [{ draw: true }]); // no +4 in hand
  const taken = go(s, 0, { draw: true });
  assert.deepEqual([sizes(taken.state)[0], uno.view(taken.state, null).pending, uno.view(taken.state, null).current], [10, 0, 1]);
  assert.deepEqual(taken.state.last, { type: 'draw', seat: 0, n: 8 });
  const late = uno.timeout(s, 0, rng);
  assert.deepEqual([sizes(late)[0], uno.view(late, null).current], [10, 1]);
});

test('+2 cannot go on a +4', () => {
  let s = table([['w+4', 'b1', 'b2'], ['g+2', 'g3']], { options: { stack: true } });
  s = go(s, 0, { play: 0, color: 'g' }).state;
  assert.deepEqual(uno.legal(s, 1), [{ draw: true }]);
});

test('rounds: a new deal until someone has enough wins', () => {
  let s = table([['g1', 'g2', 'g3'], ['r5'], ['y1']], { options: { rounds: 2 }, current: 1, dir: -1 });
  const first = go(s, 1, { play: 0 });
  s = first.state;
  let v = uno.view(s, null);
  assert.equal(uno.result(s), null);
  assert.deepEqual([v.round, v.roundWins, v.lastRound, v.counts, v.current, v.dir], [2, [0, 1, 0], { winner: 1, round: 1 }, [7, 7, 7], 1, 1]);
  assert.deepEqual(first.events.at(-1), { type: 'round', seat: 1, round: 1 });
  assert.equal(s.hands.flat().length + s.deck.length + s.discard.length, 108);
  assert.ok(/^\d$/.test(v.top.v));
  assert.equal(v.exposed, null);
  s = Object.assign(structuredClone(s), { hands: [['g1'], ['r5'], ['y1']].map((h) => h.map(card)), discard: [card('r7')], color: 'r' });
  s = go(s, 1, { play: 0 }).state;
  assert.deepEqual(uno.result(s), { winners: [1], draw: false });
  assert.deepEqual(uno.view(s, null).roundWins, [0, 2, 0]);
});

test('a dropped seat gets no cards in the next round', () => {
  let s = table([['r5'], ['g1', 'g2'], ['y1', 'y2']], { options: { rounds: 2 } });
  s = uno.drop(s, 2);
  s = go(s, 0, { play: 0 }).state;
  assert.deepEqual(sizes(s), [7, 7, 0]);
  assert.equal(s.hands.flat().length + s.deck.length + s.discard.length, 108);
});

test('108 cards at every step of random games with every option', () => {
  for (const stack of [false, true]) for (const rounds of [1, 2, 3]) for (const seats of [2, 3, 6]) {
    const random = rngFrom(seats * 31 + rounds + (stack ? 100 : 0));
    let s = uno.create(seats, random, { stack, rounds });
    for (let i = 0; i < 30000 && !uno.result(s); i++) {
      for (let seat = 0; seat < seats; seat++) for (const move of [{ say: true }, { catch: true }]) {
        if (random() < 0.3 && uno.anytime(s, seat, move)) s = uno.move(s, seat, move, random).state;
      }
      const [seat] = uno.turn(s);
      const legal = uno.legal(s, seat);
      s = uno.move(s, seat, legal[Math.floor(random() * legal.length)], random).state;
      assert.equal(s.hands.flat().length + s.deck.length + s.discard.length, 108);
    }
    assert.ok(uno.result(s), `stack ${stack} rounds ${rounds} seats ${seats} did not finish`);
    assert.equal(Math.max(...uno.view(s, null).roundWins), rounds);
  }
});

test('a game stored before this version plays on', () => {
  const s = table([['r5', 'b1', 'b2'], ['r2', 'g3']]);
  for (const key of ['options', 'stack', 'rounds', 'called', 'exposed', 'pending', 'round', 'roundWins', 'lastRound']) delete s[key];
  const v = uno.view(s, 0);
  assert.deepEqual([v.options, v.pending, v.round, v.roundWins, v.exposed, v.called, v.lastRound], [{ stack: false, rounds: 1 }, 0, 1, [0, 0], null, null, null]);
  const next = go(go(s, 0, { play: 0 }).state, 1, { play: 0 }).state;
  assert.equal(uno.view(next, null).exposed, 1);
});

test('bad options are refused by the engine and the hub', async () => {
  for (const bad of [{ stack: 1 }, { rounds: 0 }, { rounds: 4 }]) assert.throws(() => uno.create(2, rng, bad), /illegal/);
  const w = await world();
  const h = await w.join(w.hub(), A);
  for (const options of [{ stack: 'yes' }, { rounds: 4 }, { overs: 2 }]) {
    await h.say({ t: 'table.new', game: 'uno', seats: 2, private: false, options });
    assert.equal(h.ws.last('error').code, 'bad_message');
  }
  await h.say({ t: 'table.new', game: 'uno', seats: 2, private: false });
  assert.deepEqual(h.ws.last('tables').tables[0].options, { stack: false, rounds: 1 });
});

test('table: a catch out of turn is applied but leaves the clock and the ranked count alone', async () => {
  const w = await world();
  const h = await w.join(w.hub(), A);
  await h.say({ t: 'table.new', game: 'uno', seats: 3, private: false });
  const { id } = h.ws.last('table.new');
  const [a, b, c] = [await w.join(w.table(id), A), await w.join(w.table(id), B), await w.join(w.table(id), C)];
  await b.say({ t: 'sit' });
  await c.say({ t: 'sit' });
  const { data, ctxForTest } = w.table(id);
  Object.assign(data.state, { hands: [['r5', 'b1'], ['g2', 'g3'], ['y1', 'y2']].map((x) => x.map(card)), discard: [card('r7')], color: 'r', current: 0 });
  await c.say({ t: 'move', move: { catch: true } });
  assert.ok(['illegal', 'not_your_turn'].includes(c.ws.last('error').code));
  await a.say({ t: 'move', move: { play: 0 } });
  const before = [data.deadline, data.moves, ctxForTest.alarm];
  data.misses[2] = 1;
  await c.say({ t: 'move', move: { catch: true } });
  assert.equal(a.ws.last('state').view.counts[0], 3);
  assert.equal(a.ws.last('state').events[0].type, 'catch');
  assert.deepEqual([data.deadline, data.moves, ctxForTest.alarm, data.misses[2]], [...before, 1]);
});

test('a lone special card cannot be played: skip, reverse, +2, wild and +4 are all refused', () => {
  for (const code of ['rskip', 'rrev', 'r+2', 'wwild', 'w+4']) {
    const s = table([[code], ['g1', 'g2']], { top: 'r7', current: 0, options: { stack: true } });
    assert.deepEqual(uno.legal(s, 0), [{ draw: true }], code);
    assert.throws(() => go(s, 0, { play: 0, color: 'r' }), /illegal/, code);
  }
});

test('a lone number wins the round', () => {
  const s = table([['r5'], ['g1', 'g2']], { top: 'r7', current: 0 });
  assert.deepEqual(uno.legal(s, 0), [{ play: 0 }, { draw: true }]);
  assert.deepEqual(uno.result(go(s, 0, { play: 0 }).state), { winners: [0], draw: false });
});

test('a lone +2 that cannot be stacked leaves only the draw', () => {
  const s = table([['r+2'], ['g1', 'g2']], { top: 'r+2', current: 0, pending: 2, options: { stack: true } });
  assert.deepEqual(uno.legal(s, 0), [{ draw: true }]);
  const after = go(s, 0, { draw: true }).state;
  assert.deepEqual([sizes(after)[0], uno.view(after, null).pending, uno.view(after, null).current], [3, 0, 1]);
});

test('after a drawn card that cannot be played, any older playable card may go, or pass', () => {
  let s = table([['r2'], ['g1', 'g2']], { top: 'r7', current: 0, deck: [card('b3')] });
  s = go(s, 0, { draw: true }).state;
  assert.deepEqual(uno.legal(s, 0), [{ play: 0 }, { pass: true }]);
  s = go(s, 0, { play: 0 }).state;
  assert.deepEqual([sizes(s)[0], uno.view(s, null).current], [1, 1]);
});

test('after a drawn card that can be played, only that card or a pass is legal', () => {
  let s = table([['r2'], ['g1', 'g2']], { top: 'r7', current: 0, deck: [card('r4')] });
  s = go(s, 0, { draw: true }).state;
  assert.deepEqual(uno.legal(s, 0), [{ play: 1 }, { pass: true }]);
  assert.throws(() => go(s, 0, { play: 0 }), /illegal/);
  s = go(s, 0, { play: 1 }).state;
  assert.deepEqual([sizes(s)[0], uno.view(s, null).current], [1, 1]);
});

test('drawing from an empty deck keeps the older cards playable', () => {
  let s = table([['b3', 'r2'], ['g1', 'g2']], { top: 'r7', current: 0, deck: [] });
  s = go(s, 0, { draw: true }).state;
  assert.equal(s.last.n, 0);
  assert.deepEqual(uno.legal(s, 0), [{ play: 1 }, { pass: true }]);
});

test('a timeout still completes the turn when the drawn card cannot be played', () => {
  const s = table([['b3'], ['g1', 'g2']], { top: 'r7', current: 0, deck: [card('b4')] });
  const late = uno.timeout(s, 0, rng);
  assert.deepEqual([sizes(late)[0], uno.view(late, null).current], [2, 1]);
});
