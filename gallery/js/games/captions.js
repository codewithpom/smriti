// Short funny lines for the result panel of a finished match. Pure: no Date, no Math.random.
// The line is picked by a hash of the table id, so a redraw shows the same line and it never flickers.

const NEUTRAL_REASONS = ['resign', 'timeout', 'forfeit', 'left', 'leave'];
const ALL_OUT_LOW = 8;
const LONG_GAME_PLIES = 120;
const QUICK_MATE_PLIES = 8;
const BIG_PILE = 10;
const FIFTY_MOVE_HALFMOVES = 100;
const QUICK_FLICKS = 2;

const NEUTRAL = [
  'Game closed early. Hope to see you at the next table.',
  'Table is done. Thanks for playing!',
  'Ended early, but the fun was real.',
  'Good game so far. Start a new table anytime!',
  'A short game this time. Play again soon!',
  'Thanks for playing. Let us go another round.',
];

const HANDCRICKET_EVENTS = {
  lastBall: {
    win: ['Last ball and you got it! Nerves of steel.', 'Won on the very last ball. What a finish!'],
    loss: ['Lost on the last ball. So close, go again!', 'Last ball heartbreak! Rematch to settle it?'],
  },
  oneWicket: {
    win: ['Won by one wicket! Pure nail-biting stuff.', 'One wicket to spare. Phew!'],
    loss: ['Lost by one wicket. So close, go again!', 'One wicket short. Rematch?'],
  },
  oneRun: {
    win: ['Won by one run! Phew, that was close.', 'One run to spare. Nerves all round!'],
    loss: ['Lost by one run. Heartbreaker, that.', 'Just one run short. Rematch to settle it?'],
  },
  allOutLow: {
    win: ['All out for very little! Bowlers, take a bow.', 'Bowled out cheap. The bowling was on song!'],
    loss: ['Tough pitch today. Let us go again.', 'The bat had no luck today. Next match!'],
  },
};

const UNO_EVENTS = {
  bigPile: {
    win: ['Someone is stuck with a big pile of cards!', 'They are holding a huge pile. Easy win!'],
    loss: ['A big pile in hand at the end. Next deal is yours!', 'Lots of cards left, but the next shuffle is fresh.'],
  },
  oneCard: {
    win: ['Won while someone still had one card. Sneaky!', 'Out first with them one card away. Nice!'],
    loss: ['Just one card left! So close.', 'One card from the win. Go again!'],
  },
};

const CHESS_EVENTS = {
  quickMate: {
    win: ['Checkmate in a flash! Speedy.', 'Quick mate, quick win. Nicely done!'],
    loss: ['Quick checkmate. Revenge at the next board?', 'Over in a flash. Rematch to get even?'],
  },
  longGame: {
    win: ['A long game, and you held on to the end!', 'A marathon on the board. Well earned!'],
    loss: ['A long fight! You made them work for it.', 'A marathon game. Respect from this side!'],
  },
  stuck: {
    draw: ['Stuck board! Neither side could finish it.', 'Nobody could make the final move. Good game!'],
  },
};

const LUDO_EVENTS = {
  allHome: {
    win: ['Four tokens home, and the others have none yet!', 'Home first with the rest still on the way!'],
  },
};

const PENFIGHT_EVENTS = {
  quickFinish: {
    win: ['Blink and you miss it. Lightning hands!', 'Over before the tea got cold!'],
    loss: ['Over in a blink. Rematch with a longer rally?', 'A quick finish. Go again and make it last!'],
  },
};

const GENERAL = {
  handcricket: {
    win: [
      'Bat, ball and bragging rights. Yours!',
      'Stumps flying! Victory is yours.',
      'Sixes and smiles all round. Well played.',
      'Great cricket! The scorecard looks good for you.',
      'Winners get the bragging rights till the next match.',
      'Champion of the lunch break. Enjoy it!',
    ],
    loss: [
      'Good innings, and the next one is yours.',
      'Lost this one. Revenge is one toss away.',
      'Both sides gave it a go. Next match!',
      'Tough luck! Call the toss again?',
      'Shake hands, toss again, go again.',
      'Not your day, but your fielding was grand.',
    ],
    draw: [
      'A tie! Both sides matched every ball.',
      'Scores level to the last run. Rematch?',
      'A draw! Both sides get the bragging rights.',
      'Level scores. Rematch to break the tie?',
      'Honours even. Nobody wins this one.',
      'Scores level. Shake hands on a fine game.',
      'Dead heat! Two sides, one scorecard.',
      'Even stevens. Another over to settle it?',
    ],
    watching: [
      'What a finish to watch!',
      'Good cricket from the sidelines.',
      'Bat and ball, lots of drama. Enjoyable!',
      'Watching this one was fun.',
      'Runs, wickets and cheering. Great match!',
      'The scorecard tells a good story.',
    ],
  },
  chess: {
    win: [
      'Checkmate! That was sharp.',
      'Check, check, mate. Nicely done.',
      'The board bowed to you today.',
      'A well-earned win. Shake hands on it.',
      'Good thinking on that board!',
      'Clever moves, clean finish.',
    ],
    loss: [
      'Good game! The next board is yours to win.',
      'Checkmate this time. Rematch, maybe?',
      'You fought well on that board.',
      'The other side got the better of this one.',
      'Learn from that one and come back sharper.',
      'Good try, and the next game is yours.',
    ],
    draw: [
      'A draw. Both sides held their ground.',
      'Nobody cracked the other king. Fair!',
      'Honours even on the board.',
      'Shake hands, it is a draw.',
      'Neither king gave in. Good game!',
      'A fair draw. Rematch for the win?',
    ],
    watching: [
      'What a game to watch on the board!',
      'Lovely game to watch from the sidelines.',
      'Lots of thinking on that board.',
      'Pawns and kings, a lovely game to see.',
      'Watching chess is almost as good as playing.',
      'Nice moves to watch from the sidelines.',
    ],
  },
  ludo: {
    win: [
      'Home safe and sound. The dice were kind!',
      'Four tokens home. Great rolling!',
      'The die loved you today.',
      'Home run! Enjoy the victory dance.',
      'Hops, tumbles and a win. Nicely done.',
      'All tokens home, and the board is yours.',
    ],
    loss: [
      'The die was not your friend today.',
      'Roll again for revenge!',
      'Good hopping. Next roll is yours.',
      'Better luck on the next roll.',
      'The tokens tried hard. Go again!',
      'A great game. Shake the dice and go again.',
    ],
    draw: [
      'Nobody got home first. Roll again!',
      'A level race. Go round once more!',
      'Tied up on the ring. Rematch?',
      'Nobody made it home. Shake the dice!',
      'Even race, even fun. Go again!',
      'No winner this round. Roll for the next one!',
    ],
    watching: [
      'Who will get home first? Lovely to watch.',
      'The die was busy today.',
      'Tokens hopping all over the board.',
      'Tense ring race to watch!',
      'Lots of hops and tumbles to enjoy.',
      'Great dice moments from the sidelines.',
    ],
  },
  uno: {
    win: [
      'Last card played! Shuffle up for a rematch.',
      'Hands empty and grins wide. Well played!',
      'Cards cleared! Your sharp eyes paid off.',
      'You went out first. Top of the pile!',
      'Colour and number, all the way to the finish.',
      'Winner winner, samosa dinner!',
    ],
    loss: [
      'Next deal is yours. Shuffle up!',
      'The draw pile had other plans. Try again!',
      'Cards in hand, but the fun was real.',
      'Ask for a rematch. The cards owe you one.',
      'Better luck with the next shuffle.',
      'You played your cards well. Go again!',
    ],
    draw: [
      'Nobody went out first. Shuffle and go again!',
      'A level finish. Deal another round!',
      'No winner this time. Shuffle up!',
      'Everyone still has cards. Deal again!',
      'A tie on the table. Rematch?',
      'No clear winner. Let us deal once more!',
    ],
    watching: [
      'Who will go out first? What a game to watch!',
      'Lots of drama on that last hand.',
      'Watching from the sidelines is fun too.',
      'Good shuffle, good game!',
      'That was a neat finish to watch.',
      'The pile got tall and the fun got bigger.',
    ],
  },
  penfight: {
    win: [
      'Pens clashed and you came out on top!',
      'A clean flick, a clean win.',
      'Steady hands and a sharp angle!',
      'The table is yours. Lovely flicking.',
      'Pens flew, and the win is yours!',
      'Good aim, good spin, good win.',
    ],
    loss: [
      'Your pen left the table. Next flick!',
      'Tough one! Aim for the centre next time.',
      'Good flicks. The table had other plans.',
      'Rematch with a steadier hand?',
      'Good try, and the next flick could win it.',
      'You kept your pen in play for a while.',
    ],
    draw: [
      'Sixty flicks and nobody fell off!',
      'Sixty flicks, nobody out. Great stamina!',
      'Both pens held on to the end.',
      'A draw on the table. Rematch for a winner?',
      'Nobody got pushed off. Fair fight!',
      'Stalemate on the table. Go again!',
    ],
    watching: [
      'Pens flying all over the table!',
      'A cracking flick to watch.',
      'Lovely spin on those pens.',
      'Edge-of-table drama, great to watch.',
      'Watching the pens was a treat.',
      'Who will stay on the table? Nice to watch.',
    ],
  },
};

// Every line the module can show, for the tests and for anyone reviewing the wording.
export const captionLines = {
  neutral: NEUTRAL,
  general: GENERAL,
  events: {
    handcricket: HANDCRICKET_EVENTS,
    uno: UNO_EVENTS,
    chess: CHESS_EVENTS,
    ludo: LUDO_EVENTS,
    penfight: PENFIGHT_EVENTS,
  },
};

function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pick(lines, key) {
  return lines[hash(key) % lines.length];
}

function numbers(list) {
  return Array.isArray(list) ? list.map((value) => Number(value) || 0) : [];
}

function outcomeOf(table, winners) {
  if (table.result.draw) return 'draw';
  if (!Number.isInteger(table.you)) return 'watching';
  return winners.includes(table.you) ? 'win' : 'loss';
}

function handcricketEvent(view, winners) {
  const scores = numbers(view.scores);
  const wkts = numbers(view.wkts);
  const wickets = Number(view.wickets) || 0;
  const teams = Array.isArray(view.teams) ? view.teams : [];
  const winnerTeam = teams.findIndex((seats) => Array.isArray(seats) && seats.includes(winners[0]));
  if (winnerTeam < 0) return null;
  const chased = winnerTeam === view.battingTeam && view.innings === 2;
  if (chased && view.balls >= (Number(view.overs) || 0) * 6) return 'lastBall';
  if (chased && wickets - wkts[winnerTeam] === 1) return 'oneWicket';
  if (!chased && scores[winnerTeam] - scores[1 - winnerTeam] === 1) return 'oneRun';
  const allOut = scores.some((runs, team) => runs <= ALL_OUT_LOW && wkts[team] >= wickets && wickets > 0);
  return allOut ? 'allOutLow' : null;
}

function handcricketLines(view, winners, outcome) {
  if (outcome === 'watching' || outcome === 'draw') return [];
  const event = handcricketEvent(view, winners);
  return event ? HANDCRICKET_EVENTS[event][outcome] : [];
}

function unoEvent(view, winners, outcome, you) {
  const counts = numbers(view.counts);
  const dropped = Array.isArray(view.dropped) ? view.dropped : [];
  const winner = winners[0];
  if (outcome === 'win') {
    const others = counts.filter((n, seat) => seat !== winner && !dropped.includes(seat));
    if (others.some((n) => n >= BIG_PILE)) return 'bigPile';
    if (others.includes(1)) return 'oneCard';
    return null;
  }
  if (outcome === 'loss') {
    if (counts[you] >= BIG_PILE) return 'bigPile';
    if (counts[you] === 1) return 'oneCard';
  }
  return null;
}

function unoLines(view, winners, outcome, you) {
  if (outcome === 'draw' || outcome === 'watching') return [];
  const event = unoEvent(view, winners, outcome, you);
  return event ? UNO_EVENTS[event][outcome] : [];
}

function insufficientMaterial(fen) {
  const board = fen.split(' ')[0].replace(/[^A-Za-z]/g, '').replace(/[kK]/g, '');
  return !/[pPrRqQ]/.test(board) && board.length <= 1;
}

function chessLines(view, winners, outcome) {
  const history = Array.isArray(view.history) ? view.history : [];
  const plies = history.length;
  const fen = typeof view.fen === 'string' ? view.fen : '';
  const mated = plies > 0 && String(history[plies - 1]).endsWith('#');
  if (outcome === 'draw') {
    const halfmoves = Number(fen.split(' ')[4]) || 0;
    const stuck = !view.check && halfmoves < FIFTY_MOVE_HALFMOVES && !insufficientMaterial(fen);
    return stuck ? CHESS_EVENTS.stuck.draw : [];
  }
  if (outcome === 'watching') return [];
  if (mated && plies <= QUICK_MATE_PLIES) return CHESS_EVENTS.quickMate[outcome];
  if (plies >= LONG_GAME_PLIES) return CHESS_EVENTS.longGame[outcome];
  return [];
}

function ludoLines(view, winners, outcome) {
  if (outcome !== 'win') return [];
  const tokens = Array.isArray(view.tokens) ? view.tokens : [];
  const dropped = Array.isArray(view.dropped) ? view.dropped : [];
  const homeCount = (seat) => (Array.isArray(tokens[seat]) ? tokens[seat].filter((pos) => pos === 56).length : 0);
  const others = tokens.map((row, seat) => seat).filter((seat) => seat !== winners[0] && !dropped.includes(seat));
  return others.every((seat) => homeCount(seat) === 0) ? LUDO_EVENTS.allHome.win : [];
}

function penfightLines(view, outcome) {
  if (outcome === 'watching' || outcome === 'draw') return [];
  const flicks = Number(view.flicks) || 0;
  return flicks > 0 && flicks <= QUICK_FLICKS ? PENFIGHT_EVENTS.quickFinish[outcome] : [];
}

const SPECIAL = {
  handcricket: handcricketLines,
  uno: unoLines,
  chess: chessLines,
  ludo: ludoLines,
  penfight: (view, winners, outcome) => penfightLines(view, outcome),
};

// The caption for the result panel: a special line when the match shows one, else a general line.
// Returns '' when there is no finished result or the game is not known. Never throws on old or missing fields.
export function captionFor(table) {
  try {
    if (!table || typeof table !== 'object') return '';
    const result = table.result;
    if (!result || typeof result !== 'object') return '';
    const id = String(table.id ?? '');
    if (NEUTRAL_REASONS.includes(result.reason)) return pick(NEUTRAL, id);
    const game = GENERAL[table.game] ? table.game : null;
    if (!game) return '';
    const winners = Array.isArray(result.winners) ? result.winners : [];
    const outcome = outcomeOf(table, winners);
    const view = table.view && typeof table.view === 'object' ? table.view : {};
    const special = SPECIAL[game](view, winners, outcome, table.you);
    const lines = special.length ? special : GENERAL[game][outcome];
    return pick(lines, id);
  } catch {
    return '';
  }
}
