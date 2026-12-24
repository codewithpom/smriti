import test from 'node:test';
import assert from 'node:assert/strict';
import uno, { record } from '../src/games/uno.js';

const rng = () => 0.5;

// A small two-seat table built on top of create(), so the state keeps the real shape.
function table(overrides = {}) {
  const s = uno.create(2, rng);
  return Object.assign(s, {
    hands: [[{ c: 'r', v: '5' }, { c: 'b', v: '1' }], [{ c: 'g', v: '2' }]],
    discard: [{ c: 'r', v: '7' }],
    color: 'r',
    deck: [{ c: 'y', v: '3' }, { c: 'y', v: '4' }],
    dir: 1,
    current: 0,
    drawn: false,
    drawnIndex: -1,
    dropped: [],
    winner: null,
    last: null,
    log: [],
  }, overrides);
}

test('create starts with an empty log that view does not expose', () => {
  const s = uno.create(3, rng);
  assert.deepEqual(s.log, []);
  const v = uno.view(s, 0);
  assert.equal('log' in v, false);
});

test('a played card is logged by seat and card only', () => {
  const s = table();
  const { state } = uno.move(s, 0, { play: 0 }, rng);
  assert.deepEqual(state.log, [{ s: 0, a: 'play', card: { c: 'r', v: '5' } }]);
});

test('a wild card logs the chosen colour', () => {
  const s = table({ hands: [[{ c: 'w', v: 'wild' }, { c: 'b', v: '1' }], [{ c: 'g', v: '2' }]] });
  const { state } = uno.move(s, 0, { play: 0, color: 'g' }, rng);
  assert.deepEqual(state.log, [{ s: 0, a: 'play', card: { c: 'w', v: 'wild' }, color: 'g' }]);
});

test('a forced +2 logs the play and a draw for the victim with the count', () => {
  const s = table({ hands: [[{ c: 'r', v: '+2' }, { c: 'b', v: '1' }], [{ c: 'g', v: '2' }]] });
  const { state } = uno.move(s, 0, { play: 0 }, rng);
  assert.deepEqual(state.log, [
    { s: 0, a: 'play', card: { c: 'r', v: '+2' } },
    { s: 1, a: 'draw', n: 2 },
  ]);
});

test('a draw then pass logs both actions', () => {
  const s = table({ hands: [[{ c: 'b', v: '9' }], [{ c: 'g', v: '2' }]], discard: [{ c: 'r', v: '7' }] });
  const drew = uno.move(s, 0, { draw: true }, rng).state;
  assert.deepEqual(drew.log, [{ s: 0, a: 'draw', n: 1 }]);
  const passed = uno.move(drew, 0, { pass: true }, rng).state;
  assert.deepEqual(passed.log, [{ s: 0, a: 'draw', n: 1 }, { s: 0, a: 'pass' }]);
});

test('timeout actions are logged too', () => {
  const s = table({ hands: [[{ c: 'b', v: '9' }], [{ c: 'g', v: '2' }]], discard: [{ c: 'r', v: '7' }] });
  const after = uno.timeout(s, 0, rng);
  assert.deepEqual(after.log, [{ s: 0, a: 'draw', n: 1 }, { s: 0, a: 'pass' }]);
});

test('move never mutates its input, including the log', () => {
  const s = table({ log: [{ s: 1, a: 'pass' }] });
  const before = JSON.stringify(s);
  const { state } = uno.move(s, 0, { play: 0 }, rng);
  assert.equal(JSON.stringify(s), before);
  assert.equal(state.log.length, 2);
  assert.notEqual(state.log, s.log);
});

test('a stored state without a log is tolerated', () => {
  const s = table();
  delete s.log;
  const { state } = uno.move(s, 0, { play: 0 }, rng);
  assert.deepEqual(state.log, [{ s: 0, a: 'play', card: { c: 'r', v: '5' } }]);
});

test('the log keeps only the newest 2000 entries', () => {
  const old = Array.from({ length: 2000 }, (_, i) => ({ s: 1, a: 'pass', i }));
  const s = table({ log: old });
  const { state } = uno.move(s, 0, { play: 0 }, rng);
  assert.equal(state.log.length, 2000);
  assert.equal(state.log[0].i, 1);
  assert.deepEqual(state.log[1999], { s: 0, a: 'play', card: { c: 'r', v: '5' } });
});

test('record summarises turns with singular and plural wording', () => {
  assert.deepEqual(record({ log: [] }), { summary: '0 turns', details: { kind: 'uno', log: [], options: { stack: false, rounds: 1 } } });
  const one = record({ log: [{ s: 0, a: 'draw', n: 1 }, { s: 0, a: 'pass' }] });
  assert.equal(one.summary, '1 turn');
  const many = record({ log: [{ s: 0, a: 'play', card: { c: 'r', v: '5' } }, { s: 1, a: 'pass' }] });
  assert.equal(many.summary, '2 turns');
  assert.equal(uno.record, record);
});

test('record copies the log so callers cannot change state', () => {
  const state = { log: [{ s: 0, a: 'pass' }] };
  const out = record(state);
  out.details.log[0].s = 9;
  assert.equal(state.log[0].s, 0);
});

test('a random game logs only plain entries and no hand contents', () => {
  let seed = 7;
  const r = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  let s = uno.create(3, r);
  let n = 0;
  while (!uno.result(s) && n < 400) {
    const seat = uno.turn(s)[0];
    const moves = uno.legal(s, seat);
    s = uno.move(s, seat, moves[Math.floor(r() * moves.length)], r).state;
    n++;
  }
  for (const entry of s.log) {
    assert.ok(['play', 'draw', 'pass'].includes(entry.a));
    const allowed = { play: ['a', 'card', 'color', 's'], draw: ['a', 'n', 's'], pass: ['a', 's'] }[entry.a];
    assert.deepEqual(Object.keys(entry).filter((k) => !allowed.includes(k)), []);
    if (entry.card) assert.deepEqual(Object.keys(entry.card).sort(), ['c', 'v']);
  }
  const playEntries = s.log.filter((e) => e.a === 'play').length;
  assert.ok(playEntries > 0);
  assert.deepEqual(JSON.parse(JSON.stringify(record(s).details)), record(s).details);
});
