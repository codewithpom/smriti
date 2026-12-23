// Chess engine on top of chess.js 1.x. Seat 0 plays white, seat 1 plays black.
// The server's CPU time is limited, so nothing is replayed: `seen` counts the positions since the last pawn move or
// capture (an earlier one can never come back), which is all threefold repetition needs.
import { Chess } from 'chess.js';

// chess.js numbers squares 0..127 in rows of 16, a8 first.
const squareName = (square) => 'abcdefgh'[square & 15] + (8 - (square >> 4));
const PROMOTIONS = ['q', 'r', 'b', 'n'];

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Two positions are the same when pieces, side to move, castling and en passant match: the first four FEN fields.
const positionKey = (fen) => fen.split(' ').slice(0, 4).join(' ');

function sideToSeat(fen) {
  return fen.split(' ')[1] === 'w' ? 0 : 1;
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
  return { fen, seen: { [positionKey(fen)]: 1 }, san: [], last: null, over: null };
}

export function turn(state) {
  if (state.over) {
    return [];
  }
  return [sideToSeat(state.fen)];
}

export function view(state) {
  const game = new Chess(state.fen);
  return {
    fen: state.fen,
    history: [...state.san],
    last: state.last ? { from: state.last.from, to: state.last.to } : null,
    check: game.isCheck(),
  };
}

export function legal(state, seat) {
  if (!Number.isInteger(seat) || !mayAct(state, seat)) {
    return [];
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

export function move(state, seat, input) {
  if (!Number.isInteger(seat) || !mayAct(state, seat)) {
    throw new Error('illegal');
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
  return { state: next, events: [{ t: 'move', san: played.san, from: played.from, to: played.to }] };
}

export function result(state) {
  return state.over ? structuredClone(state.over) : null;
}

// Chess has no automatic move: a timeout forfeits.
export function timeout(state, seat) {
  if (!Number.isInteger(seat) || !mayAct(state, seat)) {
    throw new Error('illegal');
  }
  return null;
}

export default {
  id: 'chess',
  name: 'Chess',
  min: 2,
  max: 2,
  turnMs: 180000,
  create,
  view,
  turn,
  legal,
  move,
  result,
  timeout,
};
