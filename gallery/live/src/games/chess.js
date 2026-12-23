// Chess engine on top of chess.js 1.x. Seat 1 calls a coin toss and the winner picks white or black.
// Phases: toss -> choose -> play -> done. `white` is the seat playing white, null until chosen.
// The server's CPU time is limited, so nothing is replayed: `seen` counts the positions since the last pawn move or
// capture (an earlier one can never come back), which is all threefold repetition needs.
import { Chess } from 'chess.js';

// chess.js numbers squares 0..127 in rows of 16, a8 first.
const squareName = (square) => 'abcdefgh'[square & 15] + (8 - (square >> 4));
const PROMOTIONS = ['q', 'r', 'b', 'n'];
const FACES = ['heads', 'tails'];
const COLOURS = ['white', 'black'];
const CALLER = 1;
const SETUP_MS = 30000;
const PLAY_MS = 180000;

const isSetup = (state) => state.phase === 'toss' || state.phase === 'choose';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Two positions are the same when pieces, side to move, castling and en passant match: the first four FEN fields.
const positionKey = (fen) => fen.split(' ').slice(0, 4).join(' ');

function sideToSeat(state) {
  return state.fen.split(' ')[1] === 'w' ? state.white : 1 - state.white;
}

function mayAct(state, seat) {
  return turn(state).includes(seat);
}

function parseMove(input) {
  if (!isPlainObject(input)) {
    throw new Error('illegal');
  }
  if (typeof input.from !== 'string' || typeof input.to !== 'string') {
    throw new Error('illegal');
  }
  if (input.promotion !== undefined && !PROMOTIONS.includes(input.promotion)) {
    throw new Error('illegal');
  }
  const wanted = { from: input.from, to: input.to };
  if (input.promotion !== undefined) {
    wanted.promotion = input.promotion;
  }
  return wanted;
}

export function create(seats) {
  if (seats !== 2) {
    throw new Error('illegal');
  }
  const fen = new Chess().fen();
  const toss = { caller: CALLER, call: null, coin: null, winner: null, choice: null };
  return { phase: 'toss', toss, white: null, fen, seen: { [positionKey(fen)]: 1 }, san: [], last: null, over: null };
}

export function turn(state) {
  if (state.over) {
    return [];
  }
  if (state.phase === 'toss') {
    return [state.toss.caller];
  }
  if (state.phase === 'choose') {
    return [state.toss.winner];
  }
  return [sideToSeat(state)];
}

export function view(state) {
  const game = new Chess(state.fen);
  return {
    fen: state.fen,
    history: [...state.san],
    last: state.last ? { from: state.last.from, to: state.last.to } : null,
    check: game.isCheck(),
    phase: state.phase,
    toss: { ...state.toss },
    white: state.white,
  };
}

export function legal(state, seat) {
  if (!Number.isInteger(seat) || !mayAct(state, seat)) {
    return [];
  }
  if (state.phase === 'toss') {
    return FACES.map((call) => ({ call }));
  }
  if (state.phase === 'choose') {
    return COLOURS.map((choose) => ({ choose }));
  }
  // moves({ verbose: true }) builds a full description of every move and takes tens of milliseconds. The internal
  // generator is far cheaper; chess.js is pinned to an exact version because of it.
  return new Chess(state.fen)._moves().map((m) => {
    const hint = { from: squareName(m.from), to: squareName(m.to) };
    if (m.promotion) {
      hint.promotion = m.promotion;
    }
    return hint;
  });
}

// The toss and the colour choice. `setup: true` keeps them out of the count of real moves.
function setupMove(state, seat, input, rng) {
  if (!isPlainObject(input)) {
    throw new Error('illegal');
  }
  if (state.phase === 'toss') {
    const { call } = input;
    if (!FACES.includes(call)) {
      throw new Error('illegal');
    }
    const coin = rng() < 0.5 ? FACES[0] : FACES[1];
    const winner = call === coin ? seat : 1 - seat;
    const next = { ...state, phase: 'choose', toss: { ...state.toss, call, coin, winner } };
    return { state: next, events: [{ t: 'toss', call, coin, winner }], setup: true };
  }
  const { choose } = input;
  if (!COLOURS.includes(choose)) {
    throw new Error('illegal');
  }
  const white = choose === 'white' ? seat : 1 - seat;
  const next = { ...state, phase: 'play', white, toss: { ...state.toss, choice: choose } };
  return { state: next, events: [{ t: 'choose', seat, choose }], setup: true };
}

export function move(state, seat, input, rng) {
  if (!Number.isInteger(seat) || !mayAct(state, seat)) {
    throw new Error('illegal');
  }
  if (isSetup(state)) {
    return setupMove(state, seat, input, rng);
  }
  const wanted = parseMove(input);
  const game = new Chess(state.fen);
  let played;
  try {
    played = game.move(wanted);
  } catch {
    throw new Error('illegal');
  }
  // chess.js picks a piece itself when none is named, and ignores one that is not needed.
  if (played.promotion !== wanted.promotion) {
    throw new Error('illegal');
  }

  const irreversible = played.piece === 'p' || played.captured !== undefined;
  const fen = game.fen();
  const key = positionKey(fen);
  const seen = irreversible ? {} : { ...state.seen };
  seen[key] = (seen[key] || 0) + 1;
  const next = {
    ...state,
    fen,
    seen,
    san: [...state.san, played.san],
    last: { from: played.from, to: played.to },
    over: null,
  };

  if (game.isCheckmate()) {
    next.over = { winners: [seat], draw: false };
  } else if (game.isStalemate() || game.isInsufficientMaterial() || seen[key] >= 3 || game.isDrawByFiftyMoves()) {
    next.over = { winners: [], draw: true };
  }
  if (next.over) {
    next.phase = 'done';
  }
  return { state: next, events: [{ t: 'move', san: played.san, from: played.from, to: played.to }] };
}

export function result(state) {
  return state.over ? structuredClone(state.over) : null;
}

// A missed toss or colour choice is picked at random. Chess has no automatic move: a timeout in play forfeits.
export function timeout(state, seat, rng) {
  if (!Number.isInteger(seat) || !mayAct(state, seat)) {
    throw new Error('illegal');
  }
  if (!isSetup(state)) {
    return null;
  }
  const options = legal(state, seat);
  return setupMove(state, seat, options[Math.floor(rng() * options.length)], rng).state;
}

export function turnMsFor(state) {
  return isSetup(state) ? SETUP_MS : PLAY_MS;
}

export function record(state) {
  const moves = state.san.length;
  return {
    summary: `${moves} ${moves === 1 ? 'move' : 'moves'}`,
    details: { kind: 'chess', white: state.white, moves: [...state.san], toss: { ...state.toss } },
  };
}

export default {
  id: 'chess',
  name: 'Chess',
  min: 2,
  max: 2,
  turnMs: PLAY_MS,
  turnMsFor,
  create,
  view,
  turn,
  legal,
  move,
  result,
  timeout,
  record,
};
