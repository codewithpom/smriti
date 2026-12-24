// Hand cricket with a chosen number of wickets (CONTRACT.md, Games v3).
import test from 'node:test';
import assert from 'node:assert/strict';
import { GAMES } from '../src/games/index.js';
import { world, A } from './runtime.mjs';

const hc = GAMES.handcricket;
const zero = () => 0;
function start(options, teams = [0, 1]) {
  let s = hc.create(teams.length, zero, { teams, ...options });
  s = hc.move(s, hc.turn(s)[0], { call: 'heads' }, zero).state;
  return hc.move(s, hc.turn(s)[0], { choose: 'bat' }, zero).state;
}
function ball(s, bat, bowl) {
  const { striker, bowler } = hc.view(s, null);
  return hc.move(hc.move(s, striker, { pick: bat }, zero).state, bowler, { pick: bowl }, zero).state;
}

test('every overs and wickets choice is accepted and used; others are not', () => {
  for (const overs of [1, 2, 5, 10]) for (let wickets = 1; wickets <= 10; wickets++) {
    const v = hc.view(start({ overs, wickets }), null);
    assert.deepEqual([v.overs, v.wickets], [overs, wickets]);
  }
  for (const bad of [{ overs: 3 }, { wickets: 0 }, { wickets: 11 }, { wickets: 1.5 }, { wickets: '3' }, { wickets: null }]) {
    assert.throws(() => hc.create(2, zero, { teams: [0, 1], ...bad }), /illegal/);
  }
  assert.equal(hc.view(start({ overs: 1 }, [0, 0, 1]), null).wickets, 2); // no choice: the bigger side's size
});

test('1 v 1 with three wickets: the same batter comes back until the third one falls', () => {
  let s = start({ overs: 2, wickets: 3 });
  const { battingTeam, striker } = hc.view(s, null);
  for (const [bat, bowl] of [[4, 1], [2, 2], [6, 1], [3, 3]]) {
    s = ball(s, bat, bowl);
    assert.equal(hc.view(s, null).innings, 1);
    assert.equal(hc.view(s, null).striker, striker);
  }
  s = ball(s, 5, 5);
  const v = hc.view(s, null);
  assert.deepEqual([v.innings, v.wkts[battingTeam], v.target], [2, 3, 11]);
});

test('each time at the crease has its own row, and an out stays out', () => {
  let s = start({ overs: 2, wickets: 3 });
  for (const [bat, bowl] of [[4, 1], [2, 2], [6, 1], [1, 2], [3, 3], [5, 1]]) s = ball(s, bat, bowl);
  const { batting, fow } = hc.view(s, null).card.innings[0];
  assert.deepEqual(batting.map((r) => [r.runs, r.balls, r.out]), [[4, 2, true], [7, 3, true], [5, 1, false]]);
  assert.equal(new Set(batting.map((r) => r.seat)).size, 1);
  assert.deepEqual(fow.map((f) => [f.wicket, f.score]), [[1, 4], [2, 11]]);
});

test('rows add up to the total for uneven sides and many wickets', () => {
  let s = start({ overs: 5, wickets: 10 }, [0, 0, 0, 1]);
  for (let i = 0; hc.view(s, null).phase === 'play'; i++) s = ball(s, 1 + (i % 6), 1 + ((i * 5) % 6));
  const { card, scores, wkts } = hc.view(s, null);
  for (const innings of card.innings) {
    assert.equal(innings.batting.reduce((n, r) => n + r.runs, 0), scores[innings.team]);
    assert.equal(innings.batting.filter((r) => r.out).length, wkts[innings.team]);
  }
  const points = [0, 0, 0, 0];
  for (const { batting, bowling } of card.innings) {
    for (const r of batting) points[r.seat] += r.runs;
    for (const r of bowling) points[r.seat] += 10 * r.wickets;
  }
  assert.equal(points[card.mvp], Math.max(...points));
});

test('a match stored before this version plays on', () => {
  let s = start({ overs: 1 }, [0, 0, 1, 1]); // same shape as before: no new fields are needed
  s = ball(s, 2, 2);
  s = ball(s, 3, 3);
  assert.equal(hc.view(s, null).innings, 2);
});

test('hub: cricket options get defaults and are checked', async () => {
  const w = await world();
  const h = await w.join(w.hub(), A);
  const make = (options) => h.say({ t: 'table.new', game: 'handcricket', seats: 2, private: false, options });
  for (const bad of [{ wickets: 0 }, { wickets: 11 }, { overs: 4 }, { overs: 2, extra: 1 }, [], null, 'x']) {
    await make(bad);
    assert.equal(h.ws.last('error').code, 'bad_message');
    assert.equal(h.ws.last('table.new'), undefined);
  }
  await make({ overs: 10, wickets: 10 });
  assert.ok(h.ws.last('table.new'));
  assert.deepEqual(h.ws.last('tables').tables[0].options, { overs: 10, wickets: 10 });
});
