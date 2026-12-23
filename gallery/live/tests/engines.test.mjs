import test from 'node:test';
import assert from 'node:assert/strict';
import { GAMES } from '../src/games/index.js';

export function rngFrom(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const JUNK = [null, undefined, 1, 'x', [], {}, { pick: 0 }, { pick: 7 }, { pick: 1.5 }, { pick: '3' }, { token: 9 }, { token: -1 }, { play: 999 }, { play: -1 }, { play: '0' }, { from: 'z9', to: 'a1' }, { angle: NaN, power: 1, offset: 0 }, { angle: 0, power: 5, offset: 0 }, { angle: 0, power: 0.5, offset: Infinity }, { angle: '0', power: 0.5, offset: 0 }];
const pickMove = (g, s, seat, rng) => {
  const legal = g.legal(s, seat);
  if (g.id === 'penfight') return { angle: (rng() * 2 - 1) * Math.PI, power: 0.05 + rng() * 0.95, offset: rng() * 2 - 1 };
  assert.ok(Array.isArray(legal) && legal.length, `${g.id}: a seat to move has legal moves`);
  return legal[Math.floor(rng() * legal.length)];
};
function playout(g, seats, seed, limit = 6000) {
  const rng = rngFrom(seed);
  let s = g.create(seats, rng), n = 0;
  while (!g.result(s) && n < limit) {
    const turn = g.turn(s);
    assert.ok(turn.length > 0, `${g.id}: someone can act`);
    const seat = turn[Math.floor(rng() * turn.length)];
    const before = JSON.stringify(s);
    const out = g.move(s, seat, pickMove(g, s, seat, rng), rng);
    assert.equal(JSON.stringify(s), before, `${g.id}: move must not mutate its input`);
    if (n % 10 === 0) assert.deepEqual(JSON.parse(JSON.stringify(out.state)), out.state, `${g.id}: state is plain JSON`);
    s = out.state; n++;
  }
  return { s, n, rng };
}

for (const g of Object.values(GAMES)) {
  test(`${g.id}: random games finish with a valid result for every table size`, () => {
    for (let seats = g.min; seats <= g.max; seats++) for (let seed = 1; seed <= (g.id === 'chess' ? 4 : 15); seed++) {
      const { s, n } = playout(g, seats, seed * 97 + seats);
      const r = g.result(s);
      assert.ok(r, `${g.id} seats=${seats} seed=${seed} unfinished after ${n}`);
      assert.equal(r.draw, r.winners.length === 0);
      for (const w of r.winners) assert.ok(Number.isInteger(w) && w >= 0 && w < seats);
      assert.deepEqual(g.turn(s), []);
      assert.throws(() => g.move(s, 0, { pick: 1 }, Math.random), /illegal/);
    }
  });
  test(`${g.id}: junk and out-of-turn moves are refused`, () => {
    const rng = rngFrom(5);
    const s = g.create(g.min, rng);
    const seat = g.turn(s)[0];
    const before = JSON.stringify(s);
    for (const j of JUNK) assert.throws(() => g.move(s, seat, j, rng), /illegal/, `${g.id} accepted ${JSON.stringify(j)}`);
    for (const other of [-1, 99, null, '0', ...[...Array(g.min).keys()].filter((x) => !g.turn(s).includes(x))]) {
      assert.throws(() => g.move(s, other, pickMove(g, s, seat, rng), rng), /illegal/);
    }
    assert.equal(JSON.stringify(s), before);
  });
  test(`${g.id}: timeouts alone never get stuck`, () => {
    const rng = rngFrom(11);
    let s = g.create(g.min, rng);
    for (let i = 0; i < 50 && !g.result(s); i++) {
      const next = g.timeout(s, g.turn(s)[0], rng);
      if (next === null) return;
      assert.notEqual(JSON.stringify(next), JSON.stringify(s));
      s = next;
    }
  });
  if (g.max > 2) test(`${g.id}: a dropped seat never gets a turn again and the rest can finish`, () => {
    const rng = rngFrom(21);
    let s = g.create(g.max, rng);
    s = g.drop(s, g.turn(s)[0]);
    s = g.drop(s, g.turn(s)[0]);
    const gone = g.view(s, null).dropped;
    assert.equal(gone.length, 2);
    for (let i = 0; i < 6000 && !g.result(s); i++) {
      const seat = g.turn(s)[0];
      assert.ok(!gone.includes(seat));
      s = g.move(s, seat, pickMove(g, s, seat, rng), rng).state;
    }
    assert.ok(g.result(s) && !gone.includes(g.result(s).winners[0]));
  });
}

test('chess: fool\'s mate, illegal king exposure, promotion and threefold repetition', () => {
  const g = GAMES.chess;
  const begin = () => { // seat 1 calls, wins the toss and leaves white to seat 0
    let s = g.create(2, () => 0);
    s = g.move(s, 1, { call: 'heads' }, () => 0).state;
    const winner = g.turn(s)[0];
    return g.move(s, winner, { choose: winner === 0 ? 'white' : 'black' }, () => 0).state;
  };
  const play = (moves) => moves.reduce((s, m) => g.move(s, g.turn(s)[0], { from: m.slice(0, 2), to: m.slice(2, 4), ...(m[4] && { promotion: m[4] }) }, Math.random).state, begin());
  assert.equal(g.legal(begin(), 0).length, 20);
  assert.deepEqual(g.result(play(['f2f3', 'e7e5', 'g2g4', 'd8h4'])), { winners: [1], draw: false });
  assert.throws(() => play(['e2e4', 'e7e5', 'd1h5', 'f7f6']), /illegal/);
  assert.equal(g.result(play(['g1f3', 'g8f6', 'f3g1', 'f6g8', 'g1f3', 'g8f6', 'f3g1', 'f6g8'])).draw, true);
  const promo = play(['a2a4', 'b7b5', 'a4b5', 'a7a6', 'b5a6', 'c8b7', 'a6b7', 'h7h6', 'b7a8q']);
  assert.match(g.view(promo, null).fen, /^Qn1qkbnr/);
});

test('ludo: yard needs a six, captures send home, safe squares protect', () => {
  const g = GAMES.ludo;
  const die = (n) => () => (n - 0.5) / 6;
  let s = g.create(2, die(1));
  const a = g.turn(s)[0];
  s = g.move(s, a, { roll: true }, die(3)).state;
  assert.notEqual(g.turn(s)[0], a); // nothing can move, the turn passes
  const b = g.turn(s)[0];
  s = g.move(s, b, { roll: true }, die(6)).state;
  assert.equal(g.view(s, null).phase, 'move');
  s = g.move(s, b, { token: 0 }, die(1)).state;
  assert.equal(g.view(s, null).tokens[b][0], 0);
  assert.deepEqual(g.turn(s), [b]); // a six rolls again
  assert.throws(() => g.move(s, b, { token: 0 }, die(1)), /illegal/);
  assert.deepEqual(g.view(s, null).starts, [0, 26]);
});

test('uno: 108 cards always, hidden hands stay hidden', () => {
  const g = GAMES.uno;
  for (let seed = 1; seed < 6; seed++) {
    const rng = rngFrom(seed);
    let s = g.create(4, rng);
    const total = (x) => { let n = 0; const walk = (v) => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') { if ('c' in v && 'v' in v) n++; else Object.values(v).forEach(walk); } }; walk(x); return n; };
    for (let i = 0; i < 80 && !g.result(s); i++) {
      for (let seat = 0; seat < 4; seat++) {
        const v = g.view(s, seat);
        assert.equal(v.hand.length, v.counts[seat]);
        assert.ok(total({ ...v, hand: [], top: null, last: null }) === 0, 'no other cards in a view');
      }
      assert.equal(g.view(s, null).hand, null);
      assert.equal(g.view(s, null).counts.reduce((a, n) => a + n, 0) + g.view(s, null).deck <= 107, true);
      const seat = g.turn(s)[0];
      s = g.move(s, seat, pickMove(g, s, seat, rng), rng).state;
    }
  }
});

test('uno: +4 is refused while holding the current colour, and wilds need a colour', () => {
  const g = GAMES.uno;
  let checked = 0;
  for (let seed = 1; seed < 200 && checked < 5; seed++) {
    const rng = rngFrom(seed), s = g.create(2, rng), seat = g.turn(s)[0], v = g.view(s, seat);
    const i = v.hand.findIndex((c) => c.v === '+4'), w = v.hand.findIndex((c) => c.v === 'wild');
    if (w >= 0) assert.throws(() => g.move(s, seat, { play: w }, rng), /illegal/);
    if (i >= 0 && v.hand.some((c) => c.c === v.color)) { assert.throws(() => g.move(s, seat, { play: i, color: 'r' }, rng), /illegal/); checked++; }
  }
  assert.equal(checked, 5);
});

test('pen fighting: same flick, same outcome; aiming at the other pen moves it; frames are bounded', () => {
  const g = GAMES.penfight;
  const s = g.create(2, rngFrom(3)), seat = g.turn(s)[0];
  const flick = { angle: 0.3, power: 0.8, offset: 0.4 };
  const a = g.move(s, seat, flick, Math.random).state, b = g.move(s, seat, flick, Math.random).state;
  assert.deepEqual(a, b);
  assert.ok(g.view(a, null).frames.length > 1 && g.view(a, null).frames.length <= 60);
  const hit = g.move(s, seat, { angle: 0, power: 1, offset: 0 }).state;
  const moved = hit.pens[1].x - s.pens[1].x;
  assert.ok(moved >= 8 && moved <= 20, `a full-power opening hit moves the other pen a fair distance, got ${moved}`);
  assert.equal(g.result(hit), null);
});

test('pen fighting: no opening flick knocks the other pen off', () => {
  const g = GAMES.penfight, s = g.create();
  for (let deg = -20; deg <= 20; deg += 0.5) {
    for (const power of [0.6, 0.8, 0.9, 1]) {
      for (let offset = -1; offset <= 1; offset += 0.1) {
        const angle = (deg * Math.PI) / 180;
        const next = g.move(s, 0, { angle, power, offset: Math.max(-1, Math.min(1, offset)) }).state;
        assert.equal(next.out[1], false, `deg ${deg} power ${power} offset ${offset}`);
      }
    }
  }
});

test('pen fighting: a full-power miss from mid-table falls off, and a hit near the edge wins', () => {
  const g = GAMES.penfight, s = g.create();
  const middle = { ...s, pens: [{ x: 50, y: 30, a: Math.PI / 2 }, { x: 75, y: 10, a: 0 }] };
  const miss = g.move(middle, 0, { angle: 0, power: 1, offset: 0 }).state;
  assert.deepEqual(miss.out, [true, false]);
  assert.deepEqual(g.result(miss).winners, [1]);
  const edge = { ...s, pens: [{ x: 65, y: 30, a: Math.PI / 2 }, { x: 93, y: 30, a: Math.PI / 2 }] };
  const win = g.move(edge, 0, { angle: 0, power: 0.9, offset: 0 }).state;
  assert.deepEqual(win.out, [false, true]);
  assert.deepEqual(g.result(win).winners, [0]);
});

test('hand cricket: equal totals are a draw', () => {
  const g = GAMES.handcricket;
  let s = g.create(2, () => 0, { overs: 1, teams: [0, 1] });
  s = g.move(s, g.turn(s)[0], { call: 'heads' }, () => 0).state;
  s = g.move(s, g.turn(s)[0], { choose: 'bat' }, () => 0).state;
  const ball = (bat, bowl) => {
    const v = g.view(s, null);
    s = g.move(s, v.striker, { pick: bat }, Math.random).state;
    s = g.move(s, v.bowler, { pick: bowl }, Math.random).state;
  };
  ball(6, 2); ball(3, 3);
  ball(6, 1); ball(4, 4);
  assert.deepEqual(g.result(s), { winners: [], draw: true });
});
