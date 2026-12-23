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
}

function turn(state) {
  return state.winner === null ? [state.current] : [];
}

function canPlay(state, seat, index) {
  const hand = state.hands[seat];
  const card = hand[index];
  if (state.drawn && index !== state.drawnIndex) return false;
  if (card.v === '+4') return !hand.some((other) => other.c === state.color);
  if (card.c === 'w') return true;
  return card.c === state.color || card.v === state.discard[state.discard.length - 1].v;
}

function legal(state, seat) {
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

function playCard(state, seat, index, colour, rng, events) {
  const [card] = state.hands[seat].splice(index, 1);
  state.discard.push(card);
  state.color = card.c === 'w' ? colour : card.c;
  state.last = { type: 'play', seat, card: { ...card }, color: state.color };
  events.push(state.last);
  if (!state.hands[seat].length) state.winner = seat;

  let after = seat;
  if (card.v === 'rev') {
    state.dir = -state.dir;
    if (activeCount(state) === 2) after = nextSeat(state, seat);
  } else if (card.v === 'skip') {
    after = nextSeat(state, seat);
  } else if (card.v === '+2' || card.v === '+4') {
    after = nextSeat(state, seat);
    const wanted = card.v === '+2' ? 2 : 4;
    let got = 0;
    while (got < wanted && drawCard(state, after, rng)) got++;
    events.push({ type: 'penalty', seat: after, n: got });
  }
  endTurn(state, after);
}

// Log entries for one engine event. Only played cards are named; any cards
// taken (including forced +2/+4 draws) become a `draw` entry with a count.
function logEntries(event) {
  if (event.type === 'play') {
    const entry = { s: event.seat, a: 'play', card: { c: event.card.c, v: event.card.v } };
    if (event.card.c === 'w') entry.color = event.color;
    return [entry];
  }
  if (event.type === 'draw') return [{ s: event.seat, a: 'draw', n: event.n }];
  if (event.type === 'penalty') return event.n ? [{ s: event.seat, a: 'draw', n: event.n }] : [];
  if (event.type === 'pass') return [{ s: event.seat, a: 'pass' }];
  return [];
}

function move(input, seat, action, rng) {
  if (!Number.isInteger(seat) || !turn(input).includes(seat)) illegal();
  if (!action || typeof action !== 'object' || Array.isArray(action)) illegal();
  // Old log entries never change, so only the list is copied, not every entry.
  const { log = [], ...rest } = input;
  const state = structuredClone(rest);
  const events = [];
  if (action.draw === true) {
    if (state.drawn) illegal();
    const got = drawCard(state, seat, rng);
    state.drawn = true;
    state.drawnIndex = got ? state.hands[seat].length - 1 : -1;
    state.last = { type: 'draw', seat, n: got ? 1 : 0 };
    events.push(state.last);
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
  state.log = [...log, ...events.flatMap(logEntries)].slice(-LOG_MAX);
  return { state, events };
}

export function record(state) {
  const log = Array.isArray(state.log) ? state.log : [];
  const turns = log.filter((entry) => entry.a === 'play' || entry.a === 'pass').length;
  return {
    summary: `${turns} ${turns === 1 ? 'turn' : 'turns'}`,
    details: { kind: 'uno', log: structuredClone(log) },
  };
}

export default {
  id: 'uno',
  name: 'Uno',
  min: 2,
  max: 6,
  turnMs: 45000,

  create(seats, rng) {
    const deck = shuffle(buildDeck(), rng);
    const hands = [];
    for (let seat = 0; seat < seats; seat++) hands.push(deck.splice(deck.length - HAND_SIZE, HAND_SIZE));
    const [first] = deck.splice(deck.findLastIndex(isNumber), 1);
    return {
      seats,
      hands,
      deck,
      discard: [first],
      color: first.c,
      dir: 1,
      current: 0,
      drawn: false,
      drawnIndex: -1,
      dropped: [],
      winner: null,
      last: null,
      log: [],
    };
  },

  view(state, seat) {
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
    });
  },

  turn,
  legal,
  move,
  record,

  result(state) {
    return state.winner === null ? null : { winners: [state.winner], draw: false };
  },

  timeout(state, seat, rng) {
    if (!turn(state).includes(seat)) return null;
    const drawn = state.drawn ? state : move(state, seat, { draw: true }, rng).state;
    return move(drawn, seat, { pass: true }, rng).state;
  },

  drop(input, seat) {
    const state = structuredClone(input);
    if (state.winner !== null || !Number.isInteger(seat)) return state;
    if (seat < 0 || seat >= state.seats || state.dropped.includes(seat)) return state;
    state.deck.unshift(...state.hands[seat]);
    state.hands[seat] = [];
    state.dropped.push(seat);
    state.last = { type: 'drop', seat };
    if (state.current === seat) endTurn(state, seat);
    if (activeCount(state) === 1) state.winner = nextSeat(state, seat);
    return state;
  },
};
