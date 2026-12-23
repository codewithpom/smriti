// Hand cricket engine.
// Each ball, both seats secretly pick a number 1..6. Same number means the batter is out.
// Otherwise the batter scores their pick. The second innings chases the first innings total + 1.

const MAX_BALLS = 30;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isPick(move) {
  if (!isPlainObject(move)) return false;
  return Number.isInteger(move.pick) && move.pick >= 1 && move.pick <= 6;
}

function mayAct(state, seat) {
  return turn(state).includes(seat);
}

function finish(state, winners, draw) {
  state.over = { winners, draw };
}

// Called when the innings ends (out or 30 balls). The first innings hands over to the chase.
function endInnings(state) {
  if (state.innings === 1) {
    state.innings = 2;
    state.target = state.scores[state.first] + 1;
    state.batting = 1 - state.first;
    state.balls = 0;
    return;
  }
  const firstTotal = state.scores[state.first];
  const secondTotal = state.scores[1 - state.first];
  if (firstTotal === secondTotal) {
    finish(state, [], true);
  } else {
    finish(state, [firstTotal > secondTotal ? state.first : 1 - state.first], false);
  }
}

// Resolves a ball once both seats have picked. Mutates the given (already cloned) state.
function resolveBall(state) {
  const batter = state.batting;
  const bowler = 1 - batter;
  const batPick = state.picks[batter];
  const bowlPick = state.picks[bowler];
  const out = batPick === bowlPick;

  state.balls += 1;
  if (!out) {
    state.scores[batter] += batPick;
  }
  state.last = { picks: [state.picks[0], state.picks[1]], out };
  state.picks = [null, null];

  if (out) {
    endInnings(state);
    return;
  }
  if (state.innings === 2 && state.scores[batter] >= state.target) {
    finish(state, [batter], false);
    return;
  }
  if (state.balls >= MAX_BALLS) {
    endInnings(state);
  }
}

export function create(seats, rng) {
  if (seats !== 2) {
    throw new Error('illegal');
  }
  const first = rng() < 0.5 ? 0 : 1;
  return {
    innings: 1,
    batting: first,
    first,
    scores: [0, 0],
    balls: 0,
    target: null,
    picks: [null, null],
    last: null,
    over: null,
  };
}

// Seats that still have to pick in this ball. Both seats until they pick.
export function turn(state) {
  if (state.over) {
    return [];
  }
  const seats = [];
  for (const seat of [0, 1]) {
    if (state.picks[seat] === null) {
      seats.push(seat);
    }
  }
  return seats;
}

// Picks are never shown before both are in, so the view is the same for every seat.
export function view(state) {
  return {
    innings: state.innings,
    batting: state.batting,
    scores: [state.scores[0], state.scores[1]],
    target: state.target,
    balls: state.balls,
    picked: [state.picks[0] !== null, state.picks[1] !== null],
    last: state.last ? { picks: [state.last.picks[0], state.last.picks[1]], out: state.last.out } : null,
  };
}

export function legal(state, seat) {
  if (!Number.isInteger(seat) || !mayAct(state, seat)) {
    return [];
  }
  return [1, 2, 3, 4, 5, 6].map((pick) => ({ pick }));
}

export function move(state, seat, input) {
  if (!Number.isInteger(seat) || !mayAct(state, seat)) {
    throw new Error('illegal');
  }
  if (!isPick(input)) {
    throw new Error('illegal');
  }
  const next = structuredClone(state);
  next.picks[seat] = input.pick;

  const events = [];
  if (next.picks[0] === null || next.picks[1] === null) {
    events.push({ t: 'picked', seat });
    return { state: next, events };
  }
  resolveBall(next);
  events.push({ t: 'ball', picks: [next.last.picks[0], next.last.picks[1]], out: next.last.out });
  return { state: next, events };
}

export function result(state) {
  return state.over ? structuredClone(state.over) : null;
}

// A timeout is a random pick for the seat that has not picked yet.
export function timeout(state, seat, rng) {
  if (!Number.isInteger(seat) || !mayAct(state, seat)) {
    throw new Error('illegal');
  }
  const pick = Math.floor(rng() * 6) + 1;
  return move(state, seat, { pick }).state;
}

export default {
  id: 'handcricket',
  name: 'Hand cricket',
  min: 2,
  max: 2,
  turnMs: 30000,
  create,
  view,
  turn,
  legal,
  move,
  result,
  timeout,
};
