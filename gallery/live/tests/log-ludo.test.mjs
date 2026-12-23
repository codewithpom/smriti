import test from 'node:test';
import assert from 'node:assert/strict';
import ludo, { create, move, view, record, timeout, legal } from '../src/games/ludo.js';

// Deterministic rng that returns the given values in order, then repeats the last one.
function seq(values) {
  let i = 0;
  return () => values[Math.min(i++, values.length - 1)];
}
// rng() * 6 floored gives die - 1, so die d needs a value in [(d-1)/6, d/6).
const die = (d) => (d - 1) / 6 + 0.01;

test('ludo exports record through the default export', () => {
  assert.equal(ludo.record, record);
});

test('a fresh game has an empty log and view does not expose it', () => {
  const s = create(2, seq([0]));
  assert.deepEqual(s.log, []);
  assert.equal('log' in view(s), false);
  assert.deepEqual(record(s), { summary: '0 rolls', details: { kind: 'ludo', log: [] } });
});

test('one entry per roll, token and destination filled when a token moves', () => {
  const rng = seq([0, die(6), die(3)]); // current seat 0; roll 1 -> 6 (enter); roll 2 -> 3
  let s = create(2, rng);
  assert.equal(s.current, 0);

  // Roll a six: seat 0 can enter a token.
  s = move(s, 0, { roll: true }, rng).state;
  assert.deepEqual(s.log, [{ s: 0, d: 6, t: null, to: null, c: [] }]);

  // Enter token 2: the roll entry gets the token and position 0.
  s = move(s, 0, { token: 2 }, rng).state;
  assert.deepEqual(s.log, [{ s: 0, d: 6, t: 2, to: 0, c: [] }]);

  // A six gives another roll, so the seat rolls again.
  s = move(s, 0, { roll: true }, rng).state;
  assert.equal(s.log.length, 2);
  assert.deepEqual(s.log[1], { s: 0, d: 3, t: null, to: null, c: [] });
});

test('a roll with no movable token logs one entry with no move', () => {
  const rng = seq([0, die(2)]);
  let s = create(2, rng);
  s = move(s, 0, { roll: true }, rng).state;
  assert.deepEqual(s.log, [{ s: 0, d: 2, t: null, to: null, c: [] }]);
  assert.equal(s.current, 1);
});

test('captured seats are listed on the move that captures', () => {
  // Seat 1 starts at ring 26. Put its token on ring square 2 (its step 28), then seat 0 captures it
  // by moving onto absolute square 2 (its step 2).
  const rng = seq([0]);
  let s = create(2, rng);
  s.current = 0;
  s.phase = 'move';
  s.die = 2;
  s.tokens[0] = [0, -1, -1, -1];
  s.tokens[1] = [28, -1, -1, -1];
  s.log = [{ s: 0, d: 2, t: null, to: null, c: [] }];
  const out = move(s, 0, { token: 0 }, rng).state;
  assert.equal(out.tokens[1][0], -1);
  assert.deepEqual(out.log, [{ s: 0, d: 2, t: 0, to: 2, c: [1] }]);
});

test('timeout moves are logged like player moves', () => {
  const rng = seq([0, die(6)]);
  let s = create(2, rng);
  s = timeout(s, 0, rng); // timeout roll
  assert.equal(s.log.length, 1);
  s = timeout(s, 0, rng); // timeout move enters the first legal token
  assert.deepEqual(s.log[0], { s: 0, d: 6, t: 0, to: 0, c: [] });
});

test('move does not mutate its input log', () => {
  const rng = seq([0, die(6)]);
  let s = create(2, rng);
  s = move(s, 0, { roll: true }, rng).state;
  const before = JSON.stringify(s);
  move(s, 0, { token: 0 }, rng);
  assert.equal(JSON.stringify(s), before);
});

test('a stored state without a log still plays and records', () => {
  const rng = seq([0, die(6)]);
  const s = create(2, rng);
  delete s.log;
  const out = move(s, 0, { roll: true }, rng).state;
  assert.equal(out.log.length, 1);
});

test('record summary is singular for one roll and copies the log', () => {
  const rng = seq([0, die(6)]);
  let s = create(2, rng);
  s = move(s, 0, { roll: true }, rng).state;
  const rec = record(s);
  assert.equal(rec.summary, '1 roll');
  assert.equal(rec.details.kind, 'ludo');
  rec.details.log[0].c.push(9);
  assert.deepEqual(s.log[0].c, []);
});

test('log keeps only the newest 2000 entries', () => {
  // Force every roll to be a non-move (no movable tokens on a six-less die), so each roll is one entry.
  const rng = seq([0, die(2)]);
  let s = create(2, rng);
  for (let i = 0; i < 2105; i++) {
    const seat = s.current;
    const moves = legal(s, seat);
    if (s.phase === 'roll') {
      s = move(s, seat, { roll: true }, rng).state;
    } else {
      s = move(s, seat, moves[0], rng).state;
    }
    if (s.over) break;
  }
  assert.ok(s.log.length <= 2000);
  assert.equal(record(s).details.log.length, s.log.length);
});
