const COLOURS = ['r', 'g', 'b', 'y'];
const HAND_SIZE = 7;
const LOG_MAX = 2000;

function illegal() {
  throw new Error('illegal');
}

function buildDeck() {
  const cards = [];
  for (const c of COLOURS) {
    cards.push({ c, v: '0' });
    for (const v of ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'skip', 'rev', '+2']) {
      cards.push({ c, v });
      cards.push({ c, v });
    }
  }
  for (let i = 0; i < 4; i++) {
    cards.push({ c: 'w', v: 'wild' });
    cards.push({ c: 'w', v: '+4' });
  }
  return cards;
}

function shuffle(cards, rng) {
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

function isNumber(card) {
  return card.v >= '0' && card.v <= '9';
}

// A fresh shuffled deck, 7 cards to every seat still in the game, and a number card turned up.
function deal(seats, dropped, rng) {
  const deck = shuffle(buildDeck(), rng);
  const hands = [];
  for (let seat = 0; seat < seats; seat++) {
    hands.push(dropped.includes(seat) ? [] : deck.splice(deck.length - HAND_SIZE, HAND_SIZE));
  }
  const [first] = deck.splice(deck.findLastIndex(isNumber), 1);
  return { hands, deck, discard: [first], color: first.c };
}

// Tables stored before the UNO call, stacking and rounds have none of these fields.
function withDefaults(state) {
  return {
    options: { stack: false, rounds: 1 },
    called: null,
    exposed: null,
    pending: 0,
    round: 1,
    roundWins: Array(state.seats ?? 0).fill(0),
    lastRound: null,
    ...state,
  };
}

// The top of the deck is the end of the array.
function drawCard(state, seat, rng) {
  if (!state.deck.length && state.discard.length > 1) {
    const top = state.discard.pop();
    state.deck = shuffle(state.discard, rng);
    state.discard = [top];
  }
  if (!state.deck.length) return false;
  state.hands[seat].push(state.deck.pop());
  return true;
}

// Returns how many cards there were to take.
function drawCards(state, seat, wanted, rng) {
  let got = 0;
  while (got < wanted && drawCard(state, seat, rng)) got++;
  return got;
}

function activeCount(state) {
  return state.seats - state.dropped.length;
}

function nextSeat(state, from) {
  let seat = from;
  do {
    seat = (seat + state.dir + state.seats) % state.seats;
  } while (state.dropped.includes(seat));
  return seat;
}

function endTurn(state, seat) {
  state.current = nextSeat(state, seat);
  state.drawn = false;
  state.drawnIndex = -1;
  state.called = null;
}

function turn(state) {
  return state.winner === null ? [state.current] : [];
}

// A lone special card is never played, so the final move is always a number.
function fits(state, seat, index) {
  const hand = state.hands[seat];
  const card = hand[index];
  const top = state.discard[state.discard.length - 1];
  if (hand.length === 1 && !isNumber(card)) return false;
  // A stacked penalty only takes a +2 on a +2, or a +4 on either.
  if (state.pending) return card.v === '+4' || (card.v === '+2' && top.v === '+2');
  if (card.v === '+4') return !hand.some((other) => other.c === state.color);
  if (card.c === 'w') return true;
  return card.c === state.color || card.v === top.v;
}

// A playable drawn card must be the one played; an unplayable one frees the rest of the hand.
function canPlay(state, seat, index) {
  if (!fits(state, seat, index)) return false;
  const mustPlayDrawn = state.drawn && state.drawnIndex >= 0 && fits(state, seat, state.drawnIndex);
  return !mustPlayDrawn || index === state.drawnIndex;
}

function legal(input, seat) {
  const state = withDefaults(input);
  if (!turn(state).includes(seat)) return [];
  const moves = [];
  state.hands[seat].forEach((card, play) => {
    if (!canPlay(state, seat, play)) return;
    if (card.c === 'w') {
      for (const color of COLOURS) moves.push({ play, color });
    } else {
      moves.push({ play });
    }
  });
  moves.push(state.drawn ? { pass: true } : { draw: true });
  return moves;
}

// The hand is empty: either the game is won, or the next round is dealt and the winner starts it.
function winRound(state, seat, rng, events) {
  state.roundWins[seat] += 1;
  state.pending = 0;
  if (state.roundWins[seat] >= state.options.rounds) {
    state.winner = seat;
    endTurn(state, seat);
    return;
  }
  events.push({ type: 'round', seat, round: state.round });
  state.lastRound = { winner: seat, round: state.round };
  state.round += 1;
  Object.assign(state, deal(state.seats, state.dropped, rng));
  state.dir = 1;
  state.current = seat;
  state.drawn = false;
  state.drawnIndex = -1;
  state.called = null;
}

function playCard(state, seat, index, colour, rng, events) {
  const [card] = state.hands[seat].splice(index, 1);
  state.discard.push(card);
  state.color = card.c === 'w' ? colour : card.c;
  state.last = { type: 'play', seat, card: { ...card }, color: state.color };
  events.push(state.last);
  if (!state.hands[seat].length) {
    winRound(state, seat, rng, events);
    return;
  }
  if (state.hands[seat].length === 1 && state.called !== seat) state.exposed = seat;

  let after = seat;
  if (card.v === 'rev') {
    state.dir = -state.dir;
    if (activeCount(state) === 2) after = nextSeat(state, seat);
  } else if (card.v === 'skip') {
    after = nextSeat(state, seat);
  } else if (card.v === '+2' || card.v === '+4') {
    const wanted = card.v === '+2' ? 2 : 4;
    if (state.options.stack) {
      state.pending += wanted;
    } else {
      after = nextSeat(state, seat);
      events.push({ type: 'penalty', seat: after, n: drawCards(state, after, wanted, rng) });
    }
  }
  endTurn(state, after);
}

// Calling UNO and catching someone who forgot are allowed out of turn.
function anytime(input, seat, action) {
  if (!action || input.winner !== null) return false;
  if (!Number.isInteger(seat) || seat < 0 || seat >= input.seats || input.dropped.includes(seat)) return false;
  const state = withDefaults(input);
  if (action.say === true) {
    return state.exposed === seat || (state.current === seat && state.hands[seat].length === 2);
  }
  if (action.catch === true) return state.exposed !== null && state.exposed !== seat;
  return false;
}

function sayUno(state, seat, events) {
  if (state.exposed === seat) {
    state.exposed = null;
  } else {
    state.called = seat;
  }
  events.push({ type: 'say', seat });
}

function catchExposed(state, seat, rng, events) {
  const target = state.exposed;
  state.exposed = null;
  state.last = { type: 'catch', seat, target, n: drawCards(state, target, 2, rng) };
  events.push(state.last);
}

// Log entries for one engine event. Only played cards are named; any cards
// taken (forced +2/+4 draws and catches too) become a `draw` entry with a count.
function logEntries(event) {
  if (event.type === 'play') {
    const entry = { s: event.seat, a: 'play', card: { c: event.card.c, v: event.card.v } };
    if (event.card.c === 'w') entry.color = event.color;
    return [entry];
  }
  if (event.type === 'draw') return [{ s: event.seat, a: 'draw', n: event.n }];
  if (event.type === 'penalty') return event.n ? [{ s: event.seat, a: 'draw', n: event.n }] : [];
  if (event.type === 'catch') return event.n ? [{ s: event.target, a: 'draw', n: event.n }] : [];
  if (event.type === 'pass') return [{ s: event.seat, a: 'pass' }];
  if (event.type === 'round') return [{ s: event.seat, a: 'round' }];
  return [];
}

// A draw, a pass or a card, by the seat to move.
function takeTurn(state, seat, action, rng, events) {
  // Once the game moves on, a forgotten call can no longer be caught.
  state.exposed = null;
  if (action.draw === true) {
    if (state.drawn) illegal();
    const got = drawCards(state, seat, state.pending || 1, rng);
    state.last = { type: 'draw', seat, n: got };
    events.push(state.last);
    if (state.pending) {
      state.pending = 0;
      endTurn(state, seat);
    } else {
      state.drawn = true;
      state.drawnIndex = got ? state.hands[seat].length - 1 : -1;
    }
  } else if (action.pass === true) {
    if (!state.drawn) illegal();
    state.last = { type: 'pass', seat };
    events.push(state.last);
    endTurn(state, seat);
  } else {
    const index = action.play;
    if (!Number.isInteger(index) || index < 0 || index >= state.hands[seat].length) illegal();
    if (!canPlay(state, seat, index)) illegal();
    if (state.hands[seat][index].c === 'w' && !COLOURS.includes(action.color)) illegal();
    playCard(state, seat, index, action.color, rng, events);
  }
}

function move(input, seat, action, rng) {
  if (!Number.isInteger(seat)) illegal();
  if (!action || typeof action !== 'object' || Array.isArray(action)) illegal();
  // Old log entries never change, so only the list is copied, not every entry.
  const { log = [], ...rest } = input;
  const state = structuredClone(withDefaults(rest));
  const events = [];
  if (action.say === true || action.catch === true) {
    if (!anytime(input, seat, action)) illegal();
    if (action.say === true) {
      sayUno(state, seat, events);
    } else {
      catchExposed(state, seat, rng, events);
    }
  } else {
    if (!turn(input).includes(seat)) illegal();
    takeTurn(state, seat, action, rng, events);
  }
  state.log = [...log, ...events.flatMap(logEntries)].slice(-LOG_MAX);
  return { state, events };
}

export function record(state) {
  const log = Array.isArray(state.log) ? state.log : [];
  const turns = log.filter((entry) => entry.a === 'play' || entry.a === 'pass').length;
  const { options, roundWins } = withDefaults(state);
  const details = { kind: 'uno', log: structuredClone(log), options: { ...options } };
  let score = '';
  if (options.rounds > 1) {
    details.roundWins = [...roundWins];
    score = `, rounds ${roundWins.join('-')}`;
  }
  return {
    summary: `${turns} ${turns === 1 ? 'turn' : 'turns'}${score}`,
    details,
  };
}

export default {
  id: 'uno',
  name: 'Uno',
  min: 2,
  max: 6,
  turnMs: 45000,

  create(seats, rng, options = {}) {
    const { stack = false, rounds = 1 } = options;
    if (typeof stack !== 'boolean' || ![1, 2, 3].includes(rounds)) illegal();
    return {
      seats,
      options: { stack, rounds },
      ...deal(seats, [], rng),
      dir: 1,
      current: 0,
      drawn: false,
      drawnIndex: -1,
      called: null,
      exposed: null,
      pending: 0,
      round: 1,
      roundWins: Array(seats).fill(0),
      lastRound: null,
      dropped: [],
      winner: null,
      last: null,
      log: [],
    };
  },

  view(input, seat) {
    const state = withDefaults(input);
    const own = Number.isInteger(seat) ? state.hands[seat] : null;
    return structuredClone({
      hand: own || null,
      counts: state.hands.map((hand) => hand.length),
      top: state.discard[state.discard.length - 1],
      color: state.color,
      dir: state.dir,
      current: state.current,
      drawn: state.drawn,
      deck: state.deck.length,
      dropped: state.dropped,
      last: state.last,
      options: state.options,
      called: state.called,
      exposed: state.exposed,
      pending: state.pending,
      round: state.round,
      roundWins: state.roundWins,
      lastRound: state.lastRound,
    });
  },

  turn,
  legal,
  move,
  anytime,
  record,

  result(state) {
    return state.winner === null ? null : { winners: [state.winner], draw: false };
  },

  timeout(state, seat, rng) {
    if (!turn(state).includes(seat)) return null;
    const drawn = state.drawn ? state : move(state, seat, { draw: true }, rng).state;
    // Taking a stacked penalty has already ended the turn.
    if (!drawn.drawn) return drawn;
    return move(drawn, seat, { pass: true }, rng).state;
  },

  drop(input, seat) {
    const state = structuredClone(withDefaults(input));
    if (state.winner !== null || !Number.isInteger(seat)) return state;
    if (seat < 0 || seat >= state.seats || state.dropped.includes(seat)) return state;
    state.deck.unshift(...state.hands[seat]);
    state.hands[seat] = [];
    state.dropped.push(seat);
    state.last = { type: 'drop', seat };
    if (state.exposed === seat) state.exposed = null;
    if (state.current === seat) {
      // A stacked penalty was aimed at the seat that left, so nobody else takes it.
      state.pending = 0;
      endTurn(state, seat);
    }
    if (activeCount(state) === 1) state.winner = nextSeat(state, seat);
    return state;
  },
};
