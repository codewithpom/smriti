import test from 'node:test';
import assert from 'node:assert/strict';
import engine, { record } from '../src/games/penfight.js';

const LEFT = { angle: Math.PI, power: 1, offset: 0 };
const TAP = { angle: 0, power: 0.05, offset: 0 };

test('create starts with an empty log that view does not expose', () => {
  const s = engine.create();
  assert.deepEqual(s.log, []);
  assert.equal('log' in engine.view(s), false);
});

test('a flick that keeps both pens on the table logs seat, power and no outs', () => {
  const s = engine.create();
  const before = JSON.stringify(s);
  const { state } = engine.move(s, 0, TAP);
  assert.equal(JSON.stringify(s), before, 'input state must not change');
  assert.deepEqual(state.log, [{ s: 0, power: 0.05, out: [] }]);
});

test('a flick that sends a pen off logs only the seat that went off on that flick', () => {
  const s = engine.create();
  const { state } = engine.move(s, 0, LEFT);
  assert.equal(state.out[0], true);
  assert.equal(state.out[1], false);
  assert.deepEqual(state.log, [{ s: 0, power: 1, out: [0] }]);
});

test('log accumulates across flicks and does not repeat earlier outs', () => {
  const s = engine.create();
  const first = engine.move(s, 0, TAP).state;
  const second = engine.move(first, 1, { angle: -Math.PI, power: 1, offset: 0 }).state;
  assert.equal(second.log.length, 2);
  assert.deepEqual(second.log[0], { s: 0, power: 0.05, out: [] });
  assert.equal(second.log[1].s, 1);
  assert.deepEqual(second.log[1].out, second.out[1] ? [1] : []);
  assert.deepEqual(first.log, [{ s: 0, power: 0.05, out: [] }], 'earlier state is not mutated');
});

test('a stored state without a log still moves and gets one', () => {
  const s = engine.create();
  delete s.log;
  const { state } = engine.move(s, 0, TAP);
  assert.deepEqual(state.log, [{ s: 0, power: 0.05, out: [] }]);
});

test('the log keeps only the newest 2000 entries', () => {
  const s = engine.create();
  s.log = Array.from({ length: 2000 }, (_, i) => ({ s: 1, power: 0.5, out: [], i }));
  const { state } = engine.move(s, 0, TAP);
  assert.equal(state.log.length, 2000);
  assert.equal(state.log[0].i, 1, 'oldest entry dropped');
  assert.deepEqual(state.log[1999], { s: 0, power: 0.05, out: [] });
  assert.equal(s.log.length, 2000, 'input log is not mutated');
});

test('timeout adds no entry', () => {
  const s = engine.create();
  assert.equal(engine.timeout(s, 0), null);
});

test('record gives a singular and plural summary and a copied log', () => {
  const s = engine.create();
  assert.deepEqual(record(s), { summary: '0 flicks', details: { kind: 'penfight', log: [] } });

  const one = engine.move(s, 0, TAP).state;
  const rec = record(one);
  assert.equal(rec.summary, '1 flick');
  assert.deepEqual(rec.details, { kind: 'penfight', log: [{ s: 0, power: 0.05, out: [] }] });

  rec.details.log.push({ s: 9 });
  assert.equal(one.log.length, 1, 'record returns a copy of the log');

  const two = engine.move(one, 1, TAP).state;
  assert.equal(record(two).summary, '2 flicks');
});

test('record tolerates a stored state without a log', () => {
  const s = engine.create();
  delete s.log;
  assert.deepEqual(record(s).details, { kind: 'penfight', log: [] });
});
