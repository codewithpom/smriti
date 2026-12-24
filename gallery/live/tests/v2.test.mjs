// Games v2: toss, teams, scorecard, history and reactions (CONTRACT.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, A, B, C, G } from './runtime.mjs';
import { GAMES } from '../src/games/index.js';

const hc = GAMES.handcricket;
const chess = GAMES.chess;
const zero = () => 0; // coin = one fixed face

// Passes the toss. `choice` is what the winner picks.
function toss(g, state, choice) {
  const caller = g.turn(state)[0];
  const called = g.move(state, caller, { call: 'heads' }, zero);
  assert.equal(called.setup, true);
  const winner = g.turn(called.state)[0];
  const chosen = g.move(called.state, winner, { choose: choice }, zero);
  assert.equal(chosen.setup, true);
  return { state: chosen.state, caller, winner };
}
const ball = (s, bat, bowl) => {
  const v = hc.view(s, null);
  const mid = hc.move(s, v.striker, { pick: bat }, zero);
  return hc.move(mid.state, v.bowler, { pick: bowl }, zero).state;
};
const make = (teams, overs = 1) => hc.create(teams.length, zero, { overs, teams });

test('toss: the caller is on the other side, a right call wins, the winner chooses', () => {
  const s = make([0, 0, 1, 1, 1]);
  assert.equal(hc.view(s, null).phase, 'toss');
  assert.deepEqual(hc.turn(s), [2]);
  assert.throws(() => hc.move(s, 0, { call: 'heads' }, zero), /illegal/);
  assert.throws(() => hc.move(s, 2, { pick: 1 }, zero), /illegal/);
  const results = [0, 0.99].map((r) => hc.view(hc.move(s, 2, { call: 'heads' }, () => r).state, null).toss);
  assert.notEqual(results[0].coin, results[1].coin);
  for (const t of results) assert.equal(t.winner, t.coin === 'heads' ? 2 : 0);
});

test('choosing bat or bowl decides who bats', () => {
  for (const [choice, sameSide] of [['bat', true], ['bowl', false]]) {
    const { state, winner } = toss(hc, make([0, 1]), choice);
    const v = hc.view(state, null);
    assert.equal(v.phase, 'play');
    assert.equal(v.battingTeam === winner, sameSide);
  }
});

test('2 v 3: three wickets a side, batters go round again, the bowler changes each over', () => {
  let { state } = toss(hc, make([0, 0, 1, 1, 1], 2), 'bat');
  let v = hc.view(state, null);
  assert.equal(v.wickets, 3);
  const batting = v.battingTeam;
  const bats = v.teams[batting];
  const bowls = v.teams[1 - batting];
  const strikers = [];
  const bowlers = [];
  for (let i = 0; i < 2; i++) {
    strikers.push(hc.view(state, null).striker);
    state = ball(state, 3, 3);
  }
  strikers.push(hc.view(state, null).striker);
  assert.deepEqual(strikers, [0, 1, 2].map((i) => bats[i % bats.length]));
  for (let i = 2; i < 6; i++) state = ball(state, 1, 2);
  bowlers.push(bowls[0], hc.view(state, null).bowler);
  assert.equal(bowlers[1], bowls[1 % bowls.length]);
});

test('innings ends on wickets; chase ends as soon as the target is passed; scorecard adds up', () => {
  let { state } = toss(hc, make([0, 1], 1), 'bat');
  const first = hc.view(state, null).battingTeam;
  state = ball(state, 6, 1);
  state = ball(state, 4, 1);
  state = ball(state, 2, 2);
  let v = hc.view(state, null);
  assert.equal(v.innings, 2);
  assert.equal(v.target, 11);
  state = ball(state, 6, 1);
  state = ball(state, 6, 1);
  v = hc.view(state, null);
  assert.equal(v.phase, 'done');
  const r = hc.result(state);
  assert.equal(r.draw, false);
  assert.deepEqual(r.winners, v.teams[1 - first]);
  const [one, two] = v.card.innings;
  assert.deepEqual([one.runs, one.wickets, one.balls], [10, 1, 3]);
  assert.deepEqual([two.runs, two.wickets, two.balls], [12, 0, 2]);
  assert.deepEqual([one.batting[0].fours, one.batting[0].sixes, one.batting[0].out], [1, 1, true]);
  assert.equal(one.bowling[0].wickets, 1);
  assert.deepEqual([one.fow[0].score, one.fow[0].balls], [10, 3]);
  assert.ok(Number.isInteger(v.card.mvp));
  const rec = hc.record(state);
  assert.equal(rec.details.kind, 'handcricket');
  assert.match(rec.summary, /10\/1.*12\/0/);
});

test('a pick is hidden until both are in; only striker and bowler act', () => {
  const { state } = toss(hc, make([0, 0, 1, 1]), 'bat');
  const v = hc.view(state, null);
  assert.deepEqual([...hc.turn(state)].sort(), [v.striker, v.bowler].sort());
  const idle = [0, 1, 2, 3].find((s) => s !== v.striker && s !== v.bowler);
  assert.throws(() => hc.move(state, idle, { pick: 1 }, zero), /illegal/);
  const mid = hc.move(state, v.striker, { pick: 5 }, zero).state;
  const after = hc.view(mid, v.bowler);
  assert.deepEqual(after.picked, [v.striker]);
  assert.ok(!JSON.stringify(after).includes('"bat":5'));
});

test('a team drop keeps the game going and skips the leaver', () => {
  let { state } = toss(hc, make([0, 0, 1, 1]), 'bat');
  const gone = hc.view(state, null).striker;
  state = hc.drop(state, gone);
  const v = hc.view(state, null);
  assert.notEqual(v.striker, gone);
  assert.ok(v.dropped.includes(gone));
});

test('chess: the toss winner picks a colour and white moves first', () => {
  for (const colour of ['white', 'black']) {
    const start = chess.create(2, zero);
    assert.deepEqual(chess.turn(start), [1]);
    const { state, winner } = toss(chess, start, colour);
    const v = chess.view(state, null);
    assert.equal(v.white, colour === 'white' ? winner : 1 - winner);
    assert.deepEqual(chess.turn(state), [v.white]);
    assert.equal(chess.legal(state, v.white).length, 20);
    assert.equal(chess.turnMsFor(start), 30000);
    assert.equal(chess.turnMsFor(state), 180000);
  }
});

// --- through the Hub and Table ---
const state = (c) => c.ws.last('state');
async function open(w, game, seats, extra = {}) {
  const host = await w.join(w.hub(), A);
  await host.say({ t: 'table.new', game, seats, private: false, ...extra });
  const id = host.ws.last('table.new')?.id;
  return { id, host, a: id && await w.join(w.table(id), A) };
}
async function passToss(players, choose) {
  const caller = players[state(players[0]).turn[0]];
  await caller.say({ t: 'move', move: { call: 'heads' } });
  const seat = state(players[0]).turn[0];
  await players[seat].say({ t: 'move', move: { choose: choose(seat) } });
}

test('options: only hand cricket takes overs 1, 2 or 5', async () => {
  const w = await world();
  const h = await w.join(w.hub(), A);
  for (const bad of [{ game: 'handcricket', seats: 2, options: { overs: 3 } }, { game: 'handcricket', seats: 9 }, { game: 'chess', seats: 2, options: { overs: 1 } }]) {
    await h.say({ t: 'table.new', private: false, ...bad });
    assert.equal(h.ws.last('error').code, 'bad_message');
  }
  const { a } = await open(w, 'handcricket', 2);
  assert.deepEqual(state(a).options, { overs: 2, wickets: 3 });
});

test('teams: join a side, switch, full side refused, both sides needed to start', async () => {
  const w = await world();
  const { id, a } = await open(w, 'handcricket', 5, { options: { overs: 1, wickets: 2 } });
  assert.equal(state(a).players[0].team, 0);
  const b = await w.join(w.table(id), B);
  await b.say({ t: 'sit', team: 0 });
  await a.say({ t: 'start' });
  assert.equal(a.ws.last('error').code, 'team_empty');
  await b.say({ t: 'team', team: 1 });
  assert.equal(state(a).players[1].team, 1);
  const c = await w.join(w.table(id), C);
  await c.say({ t: 'sit' });
  assert.equal(state(c).players[2].team, 0);
  await a.say({ t: 'start' });
  assert.equal(state(a).status, 'playing');
  assert.equal(state(a).view.wickets, 2);

  const w2 = await world();
  const two = await open(w2, 'handcricket', 2);
  const other = await w2.join(w2.table(two.id), B);
  await other.say({ t: 'sit', team: 0 });
  assert.equal(other.ws.last('error').code, 'team_full');
});

test('resigning in a two player cricket game gives the other side the win', async () => {
  const w = await world();
  const { id, a } = await open(w, 'handcricket', 2);
  const b = await w.join(w.table(id), B);
  await b.say({ t: 'sit' });
  await b.say({ t: 'resign' });
  assert.deepEqual(state(a).result.winners, [0]);
});

test('a finished game is kept in history with its scorecard; private ones only for players', async () => {
  const w = await world();
  const { id, host, a } = await open(w, 'handcricket', 2, { private: true, options: { overs: 1 } });
  await host.say({ t: 'invite', table: id, pid: B.pid });
  const b = await w.join(w.table(id), B);
  await b.say({ t: 'sit' });
  const players = [a, b];
  await passToss(players, () => 'bat');
  for (let i = 0; i < 30 && state(a).status === 'playing'; i++) {
    const v = state(a).view;
    await players[v.striker].say({ t: 'move', move: { pick: 1 } });
    await players[v.bowler].say({ t: 'move', move: { pick: v.innings === 1 && i < 2 ? 2 : 1 } });
  }
  assert.equal(state(a).status, 'finished');
  await host.say({ t: 'history', game: null, mine: true, before: null });
  const list = host.ws.last('history');
  assert.equal(list.rows.length, 1);
  assert.equal(list.more, false);
  assert.equal(list.rows[0].id, id);
  assert.match(list.rows[0].summary, /ov/);
  await host.say({ t: 'history.get', id });
  assert.equal(host.ws.last('history.row').row.details.card.innings.length, 2);
  const stranger = await w.join(w.hub(), C);
  await stranger.say({ t: 'history', game: null, mine: false, before: null });
  assert.equal(stranger.ws.last('history').rows.length, 0);
  await stranger.say({ t: 'history.get', id });
  assert.equal(stranger.ws.last('error').code, 'not_found');
});

test('a game abandoned at the toss leaves no history', async () => {
  const w = await world();
  const { id, host } = await open(w, 'chess', 2);
  const b = await w.join(w.table(id), B);
  await b.say({ t: 'sit' });
  await b.say({ t: 'resign' });
  await host.say({ t: 'history', game: null, mine: false, before: null });
  assert.equal(host.ws.last('history').rows.length, 0);
});

test('an idle toss is decided by the timer, not forfeited', async () => {
  const w = await world();
  const { id, a } = await open(w, 'chess', 2);
  const b = await w.join(w.table(id), B);
  await b.say({ t: 'sit' });
  const real = Date.now;
  try {
    for (let i = 1; i <= 2; i++) {
      Date.now = () => real() + i * 40000;
      await w.table(id).alarm();
    }
  } finally {
    Date.now = real;
  }
  assert.equal(state(a).status, 'playing');
  assert.equal(state(a).view.phase, 'play');
});

test('reactions reach everyone, are rate limited and write nothing', async () => {
  const w = await world();
  const { id, a } = await open(w, 'uno', 3);
  const s = await w.join(w.table(id), G);
  const writes = w.table(id).ctxForTest.writes;
  await s.say({ t: 'react', r: 'clutch' });
  await s.say({ t: 'react', r: 'gg' });
  assert.equal(a.ws.all('react').length, 1);
  assert.equal(a.ws.last('react').seat, null);
  assert.equal(a.ws.last('react').by.uid, 'ug');
  await s.say({ t: 'react', r: '<img>' });
  assert.equal(s.ws.last('error').code, 'bad_message');
  assert.equal(w.table(id).ctxForTest.writes, writes);
});

test('a table stored by the old version is dropped', async () => {
  const w = await world();
  const { id } = await open(w, 'chess', 2);
  const ctx = w.table(id).ctxForTest;
  const old = ctx.kv.get('state');
  delete old.v;
  ctx.kv.set('state', old);
  w.hibernate('table', id);
  const late = await w.join(w.table(id), B);
  assert.equal(late.response.status, 404);
  assert.equal(ctx.kv.size, 0);
});

test('a team mate who resigned does not share the win', async () => {
  const w = await world();
  const { id, host, a } = await open(w, 'handcricket', 3, { options: { overs: 1 } });
  const b = await w.join(w.table(id), B), c = await w.join(w.table(id), C);
  await b.say({ t: 'sit', team: 1 });
  await c.say({ t: 'sit', team: 0 });
  await c.say({ t: 'resign' });
  assert.equal(state(a).status, 'playing');
  await b.say({ t: 'resign' });
  assert.deepEqual(state(a).result.winners, [0]);
  await host.say({ t: 'board', game: 'handcricket' });
  const won = host.ws.last('board').rows.filter((r) => r.wins > 0).map((r) => r.uid);
  assert.ok(!won.includes('uc'));
});
