import test from 'node:test';
import assert from 'node:assert/strict';
import { captionFor, captionLines } from '../../js/games/captions.js';

const IDS = Array.from({ length: 300 }, (_, i) => `table-${i}`);
const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const BARE_KINGS_FEN = 'k7/8/8/8/8/8/8/K7 w - - 0 1';

// Every line a table can show over a sweep of ids, as a set.
function reached(base, ids = IDS) {
  return new Set(ids.map((id) => captionFor({ ...base, id })));
}

function assertReachesExactly(base, expected) {
  assert.deepEqual([...reached(base)].sort(), [...expected].sort());
}

function allLines() {
  const lines = [...captionLines.neutral];
  for (const game of Object.values(captionLines.general)) {
    for (const pool of Object.values(game)) lines.push(...pool);
  }
  for (const game of Object.values(captionLines.events)) {
    for (const outcome of Object.values(game)) {
      for (const pool of Object.values(outcome)) lines.push(...pool);
    }
  }
  return lines;
}

// Realistic finished states, taken from what each engine keeps in its view at the end.
const handcricketLastBall = {
  game: 'handcricket',
  result: { winners: [2, 3], draw: false, reason: 'win' },
  view: { phase: 'done', teams: [[0, 1], [2, 3]], battingTeam: 1, innings: 2, overs: 2, balls: 12, wickets: 3, wkts: [2, 2], scores: [10, 11] },
};
const handcricketOneRun = {
  game: 'handcricket',
  result: { winners: [0, 1], draw: false, reason: 'win' },
  view: { phase: 'done', teams: [[0, 1], [2, 3]], battingTeam: 1, innings: 2, overs: 2, balls: 9, wickets: 3, wkts: [1, 3], scores: [11, 10] },
};
const handcricketOneWicket = {
  game: 'handcricket',
  result: { winners: [2, 3], draw: false, reason: 'win' },
  view: { phase: 'done', teams: [[0, 1], [2, 3]], battingTeam: 1, innings: 2, overs: 2, balls: 9, wickets: 3, wkts: [0, 2], scores: [10, 11] },
};
const handcricketAllOutLow = {
  game: 'handcricket',
  result: { winners: [2, 3], draw: false, reason: 'win' },
  view: { phase: 'done', teams: [[0, 1], [2, 3]], battingTeam: 1, innings: 2, overs: 2, balls: 10, wickets: 3, wkts: [3, 1], scores: [5, 12] },
};
const chessQuickMate = {
  game: 'chess',
  result: { winners: [0], draw: false, reason: 'win' },
  view: { fen: START_FEN, history: ['f3', 'e5', 'g4', 'Qh4#'], check: true, last: null },
};
const chessLongGame = {
  game: 'chess',
  result: { winners: [1], draw: false, reason: 'win' },
  view: { fen: START_FEN, history: Array(120).fill('Nf3'), check: false, last: null },
};
const chessStuck = {
  game: 'chess',
  result: { winners: [], draw: true, reason: 'draw' },
  view: { fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 10 40', history: ['e4'], check: false, last: null },
};
const ludoAllHome = {
  game: 'ludo',
  result: { winners: [0], draw: false, reason: 'win' },
  view: { seats: 4, tokens: [[56, 56, 56, 56], [-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]], dropped: [] },
};
const unoBigPile = {
  game: 'uno',
  result: { winners: [0], draw: false, reason: 'win' },
  view: { counts: [0, 11, 4], dropped: [] },
};
const unoOneCardWin = {
  game: 'uno',
  result: { winners: [0], draw: false, reason: 'win' },
  view: { counts: [0, 1, 6], dropped: [] },
};
const unoOneCardLoss = {
  game: 'uno',
  result: { winners: [0], draw: false, reason: 'win' },
  view: { counts: [0, 1, 6], dropped: [] },
};
const penfightQuick = {
  game: 'penfight',
  result: { winners: [0], draw: false, reason: 'win' },
  view: { flicks: 2, out: [false, true] },
};

// Plain states with no special condition, one per outcome, to reach each general pool.
const plainView = {
  handcricket: { phase: 'done', teams: [[0], [1]], battingTeam: 0, innings: 1, overs: 2, balls: 12, wickets: 3, wkts: [1, 0], scores: [12, 4] },
  chess: { fen: START_FEN, history: Array(20).fill('Nf3'), check: false, last: null },
  ludo: { seats: 4, tokens: [[10, -1, -1, -1], [56, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]], dropped: [] },
  uno: { counts: [0, 4, 6, 2], dropped: [] },
  penfight: { flicks: 20, out: [false, false] },
};
const plainDrawView = {
  handcricket: { ...plainView.handcricket, wkts: [1, 1], scores: [6, 6] },
  chess: { fen: BARE_KINGS_FEN, history: Array(20).fill('Nf3'), check: false, last: null },
  ludo: plainView.ludo,
  uno: plainView.uno,
  penfight: { flicks: 60, out: [false, false] },
};
const plainOutcomes = {
  win: { result: { winners: [0], draw: false, reason: 'win' }, you: 0 },
  loss: { result: { winners: [0], draw: false, reason: 'win' }, you: 1 },
  draw: { result: { winners: [], draw: true, reason: 'draw' }, you: 0 },
  watching: { result: { winners: [0], draw: false, reason: 'win' }, you: null },
};
const GAMES = ['handcricket', 'chess', 'ludo', 'uno', 'penfight'];

test('handcricket shows last-ball, one-run, one-wicket and all-out lines', () => {
  assertReachesExactly({ ...handcricketLastBall, you: 2 }, captionLines.events.handcricket.lastBall.win);
  assertReachesExactly({ ...handcricketLastBall, you: 0 }, captionLines.events.handcricket.lastBall.loss);
  assertReachesExactly({ ...handcricketOneRun, you: 0 }, captionLines.events.handcricket.oneRun.win);
  assertReachesExactly({ ...handcricketOneRun, you: 2 }, captionLines.events.handcricket.oneRun.loss);
  assertReachesExactly({ ...handcricketOneWicket, you: 2 }, captionLines.events.handcricket.oneWicket.win);
  assertReachesExactly({ ...handcricketAllOutLow, you: 2 }, captionLines.events.handcricket.allOutLow.win);
  assertReachesExactly({ ...handcricketAllOutLow, you: 0 }, captionLines.events.handcricket.allOutLow.loss);
});

test('handcricket tie uses the draw pool', () => {
  const tie = {
    game: 'handcricket',
    result: { winners: [], draw: true, reason: 'draw' },
    view: plainDrawView.handcricket,
    you: 0,
  };
  assertReachesExactly(tie, captionLines.general.handcricket.draw);
});

test('chess shows quick checkmate, long game and stuck-board lines', () => {
  assertReachesExactly({ ...chessQuickMate, you: 0 }, captionLines.events.chess.quickMate.win);
  assertReachesExactly({ ...chessQuickMate, you: 1 }, captionLines.events.chess.quickMate.loss);
  assertReachesExactly({ ...chessLongGame, you: 0 }, captionLines.events.chess.longGame.loss);
  assertReachesExactly({ ...chessLongGame, you: 1 }, captionLines.events.chess.longGame.win);
  assertReachesExactly({ ...chessStuck, you: 0 }, captionLines.events.chess.stuck.draw);
});

test('ludo shows the all-home line only when the others have none home', () => {
  assertReachesExactly({ ...ludoAllHome, you: 0 }, captionLines.events.ludo.allHome.win);
  const someoneHome = { ...ludoAllHome, view: { ...ludoAllHome.view, tokens: [[56, 56, 56, 56], [56, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]] } };
  assert.ok(!reached({ ...someoneHome, you: 0 }).has(captionLines.events.ludo.allHome.win[0]));
});

test('uno shows big-pile and one-card lines for winner and loser', () => {
  assertReachesExactly({ ...unoBigPile, you: 0 }, [captionLines.events.uno.bigPile.win[0], captionLines.events.uno.bigPile.win[1]]);
  assertReachesExactly({ ...unoOneCardWin, you: 0 }, captionLines.events.uno.oneCard.win);
  const bigPileLoser = { ...unoBigPile, view: { counts: [0, 3, 12], dropped: [] }, you: 2 };
  assertReachesExactly(bigPileLoser, captionLines.events.uno.bigPile.loss);
  const oneCardLoser = { ...unoOneCardLoss, you: 1 };
  assertReachesExactly(oneCardLoser, captionLines.events.uno.oneCard.loss);
});

test('penfight shows the quick-finish line for one or two flicks', () => {
  assertReachesExactly({ ...penfightQuick, you: 0 }, captionLines.events.penfight.quickFinish.win);
  const loser = { ...penfightQuick, view: { flicks: 1, out: [false, true] }, you: 1 };
  assertReachesExactly(loser, captionLines.events.penfight.quickFinish.loss);
});

test('every general pool has at least 6 lines and all of them are reachable', () => {
  for (const game of GAMES) {
    for (const outcome of ['win', 'loss', 'draw', 'watching']) {
      const pool = captionLines.general[game][outcome];
      assert.ok(pool.length >= 6, `${game} ${outcome} has ${pool.length} lines`);
      const base = {
        game,
        view: outcome === 'draw' ? plainDrawView[game] : plainView[game],
        result: plainOutcomes[outcome].result,
        you: plainOutcomes[outcome].you,
      };
      assertReachesExactly(base, pool);
    }
  }
});

test('lines are at most 60 characters, with no dashes or markup', () => {
  for (const line of allLines()) {
    assert.ok(line.length <= 60, `too long (${line.length}): ${line}`);
    assert.ok(!/[\u2014\u2013]/.test(line), `dash in: ${line}`);
    assert.ok(!/[<>]/.test(line), `markup in: ${line}`);
  }
});

test('the same table id always gives the same line', () => {
  const base = { ...handcricketOneRun, you: 0, id: 'stable-id-7' };
  const first = captionFor(base);
  for (let i = 0; i < 20; i += 1) assert.equal(captionFor({ ...base }), first);
});

test('two players at one table can see lines from different pools', () => {
  const table = { game: 'chess', view: plainView.chess, result: { winners: [0], draw: false, reason: 'win' }, id: 'pair-1' };
  const winner = captionFor({ ...table, you: 0 });
  const loser = captionFor({ ...table, you: 1 });
  assert.ok(captionLines.general.chess.win.includes(winner));
  assert.ok(captionLines.general.chess.loss.includes(loser));
});

test('missing or old fields never throw and give a general line or an empty string', () => {
  const samples = [
    undefined,
    null,
    {},
    { id: 'x' },
    { id: 'x', game: 'chess' },
    { id: 'x', game: 'chess', result: null },
    { id: 'x', game: 'chess', result: {} },
    { id: 'x', game: 'chess', result: { winners: [0], draw: false, reason: 'win' } },
    { id: 'x', game: 'chess', you: 0, result: { winners: [0], draw: false, reason: 'win' }, view: null },
    { id: 'x', game: 'uno', you: 0, result: { winners: [0], draw: false, reason: 'win' }, view: { counts: 'many' } },
    { id: 'x', game: 'ludo', you: 0, result: { winners: [0], draw: false, reason: 'win' }, view: { tokens: null } },
    { id: 'x', game: 'handcricket', you: 0, result: { winners: [0], draw: false, reason: 'win' }, view: { scores: 'x' } },
    { id: 'x', game: 'penfight', you: 0, result: { winners: [0], draw: false, reason: 'win' }, view: {} },
    { id: 'x', game: 'nope', you: 0, result: { winners: [0], draw: false, reason: 'win' }, view: {} },
  ];
  for (const sample of samples) {
    const line = captionFor(sample);
    assert.equal(typeof line, 'string');
    assert.ok(line === '' || allLines().includes(line), `unexpected line: ${line}`);
  }
  assert.equal(captionFor(undefined), '');
  assert.equal(captionFor({ id: 'x', game: 'chess' }), '');
  assert.equal(captionFor({ id: 'x', game: 'nope', result: { winners: [0] } }), '');
});

test('resign, timeout, forfeit and leaving give only neutral lines', () => {
  const neutral = captionLines.neutral;
  const bases = GAMES.flatMap((game) => ['win', 'loss', 'watching'].map((outcome) => ({
    game,
    view: plainView[game],
    result: { ...plainOutcomes[outcome].result, reason: 'resign' },
    you: plainOutcomes[outcome].you,
  })));
  for (const reason of ['resign', 'timeout', 'forfeit', 'left']) {
    for (const base of bases) {
      for (const id of IDS.slice(0, 40)) {
        const line = captionFor({ ...base, id, result: { ...base.result, reason } });
        assert.ok(neutral.includes(line), `not neutral for ${reason}: ${line}`);
      }
    }
  }
  assertReachesExactly({ ...bases[0] }, neutral);
  for (const line of neutral) {
    assert.ok(!/\b(won|win|wins|winner|lost|lose|loss|beat|beaten|bad)\b/i.test(line), `not neutral: ${line}`);
  }
});

test('special lines never leak into a non-finished or unrelated state', () => {
  const unfinished = { ...chessQuickMate, result: null };
  assert.equal(captionFor(unfinished), '');
  const watchingLastBall = { ...handcricketLastBall, you: null };
  assert.ok(!captionLines.events.handcricket.lastBall.win.includes(captionFor(watchingLastBall)));
  assert.ok(!captionLines.events.handcricket.lastBall.loss.includes(captionFor(watchingLastBall)));
});
