// Hand cricket engine: two sides of 1-4, a toss, overs, a chosen number of wickets and a scorecard.
// Each ball the striker and the bowler secretly pick 1..6. Same number: out. Otherwise the striker scores the pick.
// Pure: no Date, no Math.random, inputs are never mutated.

const TURN_MS = 30000;
const OVERS = [1, 2, 5, 10];
const MAX_SIDE = 4;
const MAX_WICKETS = 10;

const illegal = () => {
  throw new Error('illegal');
};
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const active = (state, team) => state.teams
  .map((t, seat) => seat)
  .filter((seat) => state.teams[seat] === team && !state.dropped.includes(seat));

// The next seat of a side at or after `from` in the side's fixed order, skipping dropped seats.
// `from` counts up for ever, so the order goes round again. Returns the seat and its position.
function pickFrom(state, team, from) {
  const side = state.teams.map((t, seat) => seat).filter((seat) => state.teams[seat] === team);
  for (let i = from; i < from + side.length; i += 1) {
    const seat = side[i % side.length];
    if (!state.dropped.includes(seat)) return { seat, at: i };
  }
  return { seat: null, at: from };
}

function nextBatter(state, from) {
  const { seat, at } = pickFrom(state, state.battingTeam, from);
  state.batAt = at;
  state.striker = seat;
}

function nextBowler(state, from) {
  const { seat, at } = pickFrom(state, 1 - state.battingTeam, from);
  state.bowlAt = at;
  state.bowler = seat;
}

function startInnings(state, battingTeam) {
  state.battingTeam = battingTeam;
  state.balls = 0;
  state.picks = { striker: null, bowler: null };
  nextBatter(state, 0);
  nextBowler(state, 0);
  state.card.innings.push({ team: battingTeam, runs: 0, wickets: 0, balls: 0, batting: [], bowling: [], fow: [] });
}

// A batter who is out gets a new row on coming back, so an out row never changes.
function row(list, seat, blank) {
  let found = list.find((r) => r.seat === seat && !r.out);
  if (!found) {
    found = { seat, ...blank };
    list.push(found);
  }
  return found;
}

function mvpOf(card) {
  const points = new Map();
  const add = (seat, n) => points.set(seat, (points.get(seat) ?? 0) + n);
  for (const innings of card.innings) {
    for (const r of innings.batting) add(r.seat, r.runs);
    for (const r of innings.bowling) add(r.seat, 10 * r.wickets);
  }
  let best = null;
  for (const [seat, n] of points) {
    if (best === null || n > points.get(best) || (n === points.get(best) && seat < best)) best = seat;
  }
  return best;
}

function finish(state) {
  const [a, b] = state.scores;
  const winner = a === b ? null : (a > b ? 0 : 1);
  state.phase = 'done';
  state.picks = { striker: null, bowler: null };
  state.card.mvp = mvpOf(state.card);
  state.over = winner === null
    ? { winners: [], draw: true }
    : { winners: state.teams.map((t, seat) => seat).filter((seat) => state.teams[seat] === winner), draw: false };
}

function resolveBall(state) {
  const { striker, bowler, battingTeam } = state;
  const bat = state.picks.striker;
  const bowl = state.picks.bowler;
  const out = bat === bowl;
  const runs = out ? 0 : bat;
  const innings = state.card.innings[state.card.innings.length - 1];
  const batRow = row(innings.batting, striker, { runs: 0, balls: 0, fours: 0, sixes: 0, out: false });
  const bowlRow = row(innings.bowling, bowler, { balls: 0, runs: 0, wickets: 0 });

  state.balls += 1;
  state.scores[battingTeam] += runs;
  innings.balls += 1;
  innings.runs += runs;
  batRow.balls += 1;
  batRow.runs += runs;
  batRow.out = out;
  if (runs === 4) batRow.fours += 1;
  if (runs === 6) batRow.sixes += 1;
  bowlRow.balls += 1;
  bowlRow.runs += runs;

  const entry = { innings: state.innings, striker, bowler, bat, bowl, out };
  state.last = { striker, bowler, bat, bowl, out };
  state.log.push(entry);
  state.picks = { striker: null, bowler: null };

  if (out) {
    state.wkts[battingTeam] += 1;
    innings.wickets += 1;
    bowlRow.wickets += 1;
    innings.fow.push({ wicket: innings.wickets, score: innings.runs, balls: innings.balls, seat: striker });
  }

  const chased = state.innings === 2 && state.scores[battingTeam] >= state.target;
  const closed = state.wkts[battingTeam] >= state.wickets || state.balls >= state.overs * 6;
  if (chased || (closed && state.innings === 2)) {
    finish(state);
    return;
  }
  if (closed) {
    state.target = state.scores[battingTeam] + 1;
    state.innings = 2;
    startInnings(state, 1 - battingTeam);
    return;
  }
  if (out) nextBatter(state, state.batAt + 1);
  if (state.balls % 6 === 0) nextBowler(state, state.bowlAt + 1);
}

export function create(seats, rng, options = {}) {
  const opts = isObject(options) ? options : {};
  if (!Number.isInteger(seats) || seats < 2 || seats > 8) illegal();
  const overs = opts.overs === undefined ? 2 : opts.overs;
  if (!OVERS.includes(overs)) illegal();
  const teams = opts.teams === undefined ? Array.from({ length: seats }, (_, i) => i % 2) : opts.teams;
  if (!Array.isArray(teams) || teams.length !== seats || !teams.every((t) => t === 0 || t === 1)) illegal();
  const sizes = [0, 1].map((team) => teams.filter((t) => t === team).length);
  if (sizes.some((n) => n < 1 || n > MAX_SIDE)) illegal();
  const wickets = opts.wickets === undefined ? Math.max(...sizes) : opts.wickets;
  if (!Number.isInteger(wickets) || wickets < 1 || wickets > MAX_WICKETS) illegal();
  return {
    phase: 'toss',
    overs,
    teams: [...teams],
    wickets,
    toss: { caller: teams.indexOf(1), call: null, coin: null, winner: null, choice: null },
    innings: 1,
    battingTeam: null,
    striker: null,
    bowler: null,
    batAt: 0,
    bowlAt: 0,
    scores: [0, 0],
    wkts: [0, 0],
    balls: 0,
    target: null,
    picks: { striker: null, bowler: null },
    last: null,
    log: [],
    card: { innings: [], mvp: null },
    dropped: [],
    over: null,
  };
}

export function turn(state) {
  if (state.phase === 'toss') return [state.toss.caller];
  if (state.phase === 'choose') return [state.toss.winner];
  if (state.phase !== 'play') return [];
  const seats = [];
  if (state.picks.striker === null) seats.push(state.striker);
  if (state.picks.bowler === null) seats.push(state.bowler);
  return seats;
}

const moves = (state) => {
  if (state.phase === 'toss') return [{ call: 'heads' }, { call: 'tails' }];
  if (state.phase === 'choose') return [{ choose: 'bat' }, { choose: 'bowl' }];
  return [1, 2, 3, 4, 5, 6].map((pick) => ({ pick }));
};

export function legal(state, seat) {
  return turn(state).includes(seat) ? moves(state) : [];
}

export function view(state) {
  const picked = [];
  if (state.picks.striker !== null) picked.push(state.striker);
  if (state.picks.bowler !== null) picked.push(state.bowler);
  const playing = state.phase === 'play';
  return structuredClone({
    phase: state.phase,
    toss: state.toss,
    overs: state.overs,
    teams: [0, 1].map((team) => state.teams.map((t, seat) => seat).filter((seat) => state.teams[seat] === team)),
    wickets: state.wickets,
    innings: state.innings,
    battingTeam: state.battingTeam,
    striker: playing ? state.striker : null,
    bowler: playing ? state.bowler : null,
    scores: state.scores,
    wkts: state.wkts,
    balls: state.balls,
    target: state.target,
    picked,
    last: state.last,
    log: state.log,
    card: state.card,
    dropped: state.dropped,
  });
}

export function move(state, seat, input, rng) {
  if (!Number.isInteger(seat) || !turn(state).includes(seat) || !isObject(input)) illegal();
  const next = structuredClone(state);
  const { toss } = next;

  if (next.phase === 'toss') {
    if (input.call !== 'heads' && input.call !== 'tails') illegal();
    toss.call = input.call;
    toss.coin = rng() < 0.5 ? 'heads' : 'tails';
    toss.winner = toss.coin === toss.call ? toss.caller : active(next, 1 - next.teams[toss.caller])[0];
    next.phase = 'choose';
    return { state: next, events: [{ t: 'toss', call: toss.call, coin: toss.coin, winner: toss.winner }], setup: true };
  }

  if (next.phase === 'choose') {
    if (input.choose !== 'bat' && input.choose !== 'bowl') illegal();
    toss.choice = input.choose;
    next.phase = 'play';
    const team = next.teams[seat];
    startInnings(next, input.choose === 'bat' ? team : 1 - team);
    return { state: next, events: [{ t: 'choose', seat, choose: input.choose }], setup: true };
  }

  const { pick } = input;
  if (!Number.isInteger(pick) || pick < 1 || pick > 6) illegal();
  next.picks[seat === next.striker ? 'striker' : 'bowler'] = pick;
  if (next.picks.striker === null || next.picks.bowler === null) {
    return { state: next, events: [{ t: 'picked', seat }] };
  }
  resolveBall(next);
  const { striker, bowler, bat, bowl, out } = next.last;
  return { state: next, events: [{ t: 'ball', striker, bowler, bat, bowl, out }] };
}

export function result(state) {
  return state.over ? structuredClone(state.over) : null;
}

// A random accepted move: a timeout never forfeits by itself.
export function timeout(state, seat, rng) {
  const options = legal(state, seat);
  if (!options.length) illegal();
  return move(state, seat, options[Math.floor(rng() * options.length)], rng).state;
}

// Removes a seat whose side still has someone left.
export function drop(state, seat) {
  if (!Number.isInteger(seat) || seat < 0 || seat >= state.teams.length) illegal();
  if (state.phase === 'done' || state.dropped.includes(seat)) illegal();
  const team = state.teams[seat];
  if (active(state, team).length < 2) illegal();
  const next = structuredClone(state);
  next.dropped.push(seat);
  const captain = active(next, team)[0];
  if (next.phase === 'toss' && next.toss.caller === seat) next.toss.caller = captain;
  if (next.phase === 'choose' && next.toss.winner === seat) next.toss.winner = captain;
  if (next.phase === 'play' && next.striker === seat) {
    next.picks.striker = null;
    nextBatter(next, next.batAt + 1);
  }
  if (next.phase === 'play' && next.bowler === seat) {
    next.picks.bowler = null;
    nextBowler(next, next.bowlAt + 1);
  }
  return next;
}

const overText = (balls) => `${Math.floor(balls / 6)}.${balls % 6}`;

export function record(state) {
  const summary = state.card.innings.length
    ? state.card.innings.map((i) => `${i.runs}/${i.wickets} (${overText(i.balls)} ov)`).join(' v ')
    : 'No balls bowled';
  return {
    summary,
    details: structuredClone({
      kind: 'handcricket',
      overs: state.overs,
      teams: [0, 1].map((team) => state.teams.map((t, seat) => seat).filter((seat) => state.teams[seat] === team)),
      wickets: state.wickets,
      toss: state.toss,
      card: state.card,
      log: state.log,
    }),
  };
}

export default {
  id: 'handcricket',
  name: 'Hand cricket',
  min: 2,
  max: 8,
  teams: true,
  turnMs: TURN_MS,
  turnMsFor: () => TURN_MS,
  create,
  view,
  turn,
  legal,
  move,
  result,
  timeout,
  drop,
  record,
};
