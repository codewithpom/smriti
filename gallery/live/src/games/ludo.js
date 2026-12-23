// Ludo engine.
// Token positions: -1 yard, 0..50 steps along the seat's own path on the 52-square ring,
// 51..55 home column, 56 home. Each seat has four tokens.

const RING = 52;
const HOME = 56;
const LAST_RING_STEP = 50;
const SAFE_SQUARES = [0, 8, 13, 21, 26, 34, 39, 47];
const TOKENS = 4;
const LOG_LIMIT = 2000;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// One log entry per roll. Only the newest LOG_LIMIT entries are kept.
function appendLog(state, entry) {
  if (!Array.isArray(state.log)) {
    state.log = [];
  }
  state.log.push(entry);
  if (state.log.length > LOG_LIMIT) {
    state.log.splice(0, state.log.length - LOG_LIMIT);
  }
}

function startsFor(seats) {
  // Two players start opposite each other. Three or four use the four quarter squares.
  if (seats === 2) {
    return [0, 26];
  }
  return [0, 13, 26, 39].slice(0, seats);
}

// Absolute ring square of a token at a ring step (0..50) for the given seat.
function ringSquare(state, seat, position) {
  return (state.starts[seat] + position) % RING;
}

// A token may move by the die when it stays on the path (56 is the exact home roll).
function canMove(state, seat, token) {
  const position = state.tokens[seat][token];
  if (position === HOME) {
    return false;
  }
  if (position === -1) {
    return state.die === 6;
  }
  return position + state.die <= HOME;
}

function movableTokens(state, seat) {
  const tokens = [];
  for (let token = 0; token < TOKENS; token++) {
    if (canMove(state, seat, token)) {
      tokens.push(token);
    }
  }
  return tokens;
}

function mayAct(state, seat) {
  return turn(state).includes(seat);
}

function activeSeats(state) {
  const seats = [];
  for (let seat = 0; seat < state.seats; seat++) {
    if (!state.dropped.includes(seat)) {
      seats.push(seat);
    }
  }
  return seats;
}

// Passes the turn to the next seat that is still in the game.
function passTurn(state) {
  state.sixes = 0;
  state.phase = 'roll';
  for (let step = 1; step <= state.seats; step++) {
    const candidate = (state.current + step) % state.seats;
    if (!state.dropped.includes(candidate)) {
      state.current = candidate;
      return;
    }
  }
}

// Sends opponents' tokens on this ring square back to the yard. Returns the seats that lost a token.
function captureOn(state, seat, square) {
  const seats = [];
  if (SAFE_SQUARES.includes(square)) {
    return seats;
  }
  for (const other of activeSeats(state)) {
    if (other === seat) {
      continue;
    }
    for (let token = 0; token < TOKENS; token++) {
      const position = state.tokens[other][token];
      if (position >= 0 && position <= LAST_RING_STEP && ringSquare(state, other, position) === square) {
        state.tokens[other][token] = -1;
        if (!seats.includes(other)) {
          seats.push(other);
        }
      }
    }
  }
  return seats;
}

function doRoll(state, seat, rng) {
  const die = Math.floor(rng() * 6) + 1;
  state.die = die;
  state.sixes = die === 6 ? state.sixes + 1 : 0;
  appendLog(state, { s: seat, d: die, t: null, to: null, c: [] });

  if (state.sixes === 3) {
    // Third six in a row: the turn ends right after the roll.
    passTurn(state);
    return [{ t: 'roll', seat, die, forfeitedBySixes: true }];
  }
  if (movableTokens(state, seat).length === 0) {
    passTurn(state);
    return [{ t: 'roll', seat, die, moves: false }];
  }
  state.phase = 'move';
  return [{ t: 'roll', seat, die, moves: true }];
}

function doMove(state, seat, token) {
  const die = state.die;
  const from = state.tokens[seat][token];
  const to = from === -1 ? 0 : from + die;
  state.tokens[seat][token] = to;

  let capturedSeats = [];
  if (to >= 0 && to <= LAST_RING_STEP) {
    capturedSeats = captureOn(state, seat, ringSquare(state, seat, to));
  }
  const captured = capturedSeats.length > 0;
  // The move belongs to the roll logged just before it.
  const rollEntry = state.log[state.log.length - 1];
  if (rollEntry) {
    rollEntry.t = token;
    rollEntry.to = to;
    rollEntry.c = [...capturedSeats];
  }
  const reachedHome = to === HOME;
  const events = [{ t: 'move', seat, token, from, to, captured, home: reachedHome }];

  const allHome = state.tokens[seat].every((position) => position === HOME);
  if (allHome) {
    state.over = { winners: [seat], draw: false };
    state.phase = 'roll';
    return events;
  }

  // A six, a capture or reaching home gives another roll.
  if (die === 6 || captured || reachedHome) {
    state.phase = 'roll';
    return events;
  }
  passTurn(state);
  return events;
}

export function create(seats, rng) {
  if (!Number.isInteger(seats) || seats < 2 || seats > 4) {
    throw new Error('illegal');
  }
  return {
    seats,
    starts: startsFor(seats),
    tokens: Array.from({ length: seats }, () => [-1, -1, -1, -1]),
    die: null,
    phase: 'roll',
    current: Math.floor(rng() * seats),
    sixes: 0,
    dropped: [],
    last: null,
    log: [],
    over: null,
  };
}

// The seat that acts now, in both phases. Empty when the game is over.
export function turn(state) {
  if (state.over) {
    return [];
  }
  return [state.current];
}

export function view(state) {
  return {
    seats: state.seats,
    starts: [...state.starts],
    tokens: state.tokens.map((row) => [...row]),
    die: state.die,
    phase: state.phase,
    current: state.over ? null : state.current,
    dropped: [...state.dropped],
    last: state.last ? structuredClone(state.last) : null,
  };
}

export function legal(state, seat) {
  if (!Number.isInteger(seat) || !mayAct(state, seat)) {
    return [];
  }
  if (state.phase === 'roll') {
    return [{ roll: true }];
  }
  return movableTokens(state, seat).map((token) => ({ token }));
}

export function move(state, seat, input, rng) {
  if (!Number.isInteger(seat) || !mayAct(state, seat)) {
    throw new Error('illegal');
  }
  if (!isPlainObject(input)) {
    throw new Error('illegal');
  }
  const next = structuredClone(state);
  if (!Array.isArray(next.log)) {
    next.log = [];
  }
  let events;

  if (next.phase === 'roll') {
    if (input.roll !== true) {
      throw new Error('illegal');
    }
    events = doRoll(next, seat, rng);
  } else {
    if (!Number.isInteger(input.token) || input.token < 0 || input.token >= TOKENS) {
      throw new Error('illegal');
    }
    if (!canMove(next, seat, input.token)) {
      throw new Error('illegal');
    }
    events = doMove(next, seat, input.token);
  }

  next.last = events[0];
  return { state: next, events };
}

export function result(state) {
  return state.over ? structuredClone(state.over) : null;
}

export function record(state) {
  const log = Array.isArray(state.log) ? state.log : [];
  const rolls = log.length;
  return {
    summary: `${rolls} ${rolls === 1 ? 'roll' : 'rolls'}`,
    details: {
      kind: 'ludo',
      log: log.map((entry) => ({ s: entry.s, d: entry.d, t: entry.t, to: entry.to, c: [...entry.c] })),
    },
  };
}

// Timeout rolls for the seat, or moves its first legal token.
export function timeout(state, seat, rng) {
  if (!Number.isInteger(seat) || !mayAct(state, seat)) {
    throw new Error('illegal');
  }
  if (state.phase === 'roll') {
    return move(state, seat, { roll: true }, rng).state;
  }
  const first = legal(state, seat)[0];
  if (!first) {
    return null;
  }
  return move(state, seat, first, rng).state;
}

// Removes a seat from the game. Its tokens leave the ring and play goes on.
export function drop(state, seat) {
  if (!Number.isInteger(seat) || seat < 0 || seat >= state.seats) {
    throw new Error('illegal');
  }
  if (state.dropped.includes(seat)) {
    throw new Error('illegal');
  }
  const next = structuredClone(state);
  if (next.over) {
    return next;
  }
  next.dropped.push(seat);
  next.dropped.sort((a, b) => a - b);
  next.tokens[seat] = [-1, -1, -1, -1];
  if (next.current === seat) {
    passTurn(next);
  }
  const remaining = activeSeats(next);
  if (remaining.length === 1) {
    next.over = { winners: [remaining[0]], draw: false };
  }
  return next;
}

export default {
  id: 'ludo',
  name: 'Ludo',
  min: 2,
  max: 4,
  turnMs: 30000,
  create,
  view,
  turn,
  legal,
  move,
  result,
  record,
  timeout,
  drop,
};
