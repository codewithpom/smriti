// Hand cricket board: a chalk scoreboard, two hands face to face, a 1-2-3 reveal and six pick buttons.
import { el, plural } from '../util.js';
import { reduced, sound, buzz, burst, shake, moment, confetti, avatar, crowd, heartbeat, quiet, versus, podium } from './fx.js';
import { mountToss } from './toss.js';

const TEAMS = ['Team Pink', 'Team Sky'];
const PICKS = [1, 2, 3, 4, 5, 6];

// The reveal: three pumps of the fists, a short freeze, both hands open, then the score.
const BEAT_MS = 240;
const OPEN_MS = 900;
const SETTLE_MS = 1200;
const STILL_OPEN_MS = 150;
const STILL_SETTLE_MS = 500;
// How long the last ball stays on the pitch once it is scored.
const HOLD_MS = 1700;
const ENDING_MS = 1900;
const BREAK_DELAY_MS = 1200;
const BREAK_MS = 4000;
const WALK_MS = 1800;

const SVG = 'http://www.w3.org/2000/svg';
const shape = (tag, attrs) => {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
};

// A cartoon hand showing 1-6 the way hand cricket counts them (6 is the thumb alone). 0 is a fist.
function hand(n) {
  const svg = shape('svg', { viewBox: '0 0 100 122', class: 'hck-hand', 'aria-hidden': 'true' });
  const box = (x, y, width, height, cls = 'skin', extra = {}) => svg.append(shape('rect', {
    x, y, width, height, rx: Math.min(width, height) / 2.1, class: cls, ...extra,
  }));
  const up = n >= 1 && n <= 5 ? Math.min(n, 4) : 0;
  const lengths = [50, 57, 52, 40];
  lengths.forEach((length, i) => {
    const x = 27 + i * 13.5;
    if (i < up) box(x, 68 - length, 13, length + 8);
    else box(x, 50, 13, 24);
  });
  box(32, 96, 46, 26, 'sleeve', { rx: 6 });
  box(25, 62, 56, 42);
  if (n === 6) box(10, 14, 18, 72);
  else if (n === 5) box(2, 58, 40, 16, 'skin', { transform: 'rotate(32 34 68)' });
  else box(20, 74, 40, 15, 'skin', { transform: 'rotate(12 40 82)' });
  svg.append(shape('path', { d: 'M46 90q14 6 28-2', class: 'crease' }));
  return svg;
}

const overText = (balls) => `${Math.floor(balls / 6)}.${balls % 6}`;
const ballClass = (ball) => (ball.out ? 'out' : `r${ball.bat}`);
const ballChip = (ball) => el('span', { class: `hck-ball ${ballClass(ball)}`, text: ball.out ? 'W' : String(ball.bat) });

// Score and figures after the first `count` balls, so nothing on screen runs ahead of the reveal.
// A batter who comes back after being out starts a new row; the map keeps that last row.
function tally(log, count) {
  const innings = [1, 2].map(() => ({ runs: 0, wickets: 0, balls: 0, batting: new Map(), bowling: new Map() }));
  for (const ball of log.slice(0, count)) {
    const side = innings[ball.innings - 1];
    let bat = side.batting.get(ball.striker);
    if (!bat || bat.out) {
      bat = { runs: 0, balls: 0, out: false };
      side.batting.set(ball.striker, bat);
    }
    const bowl = side.bowling.get(ball.bowler) || { runs: 0, balls: 0, wickets: 0 };
    side.bowling.set(ball.bowler, bowl);
    const runs = ball.out ? 0 : ball.bat;
    side.runs += runs;
    side.balls += 1;
    side.wickets += ball.out ? 1 : 0;
    bat.runs += runs;
    bat.balls += 1;
    bat.out = ball.out;
    bowl.runs += runs;
    bowl.balls += 1;
    bowl.wickets += ball.out ? 1 : 0;
  }
  return innings;
}

// Up to three kind little prizes, worked out from the scorecard alone.
function awardsFor(card, players) {
  const batting = new Map();
  const bowling = new Map();
  for (const innings of card.innings) {
    for (const row of innings.batting) {
      const total = batting.get(row.seat) || { balls: 0, sixes: 0, golden: row.out && row.balls === 1 };
      total.balls += row.balls;
      total.sixes += row.sixes;
      batting.set(row.seat, total);
    }
    for (const row of innings.bowling) bowling.set(row.seat, (bowling.get(row.seat) || 0) + row.wickets);
  }
  const taken = new Set();
  const awards = [];
  const give = (title, entries, least, line) => {
    const best = [...entries]
      .filter(([seat, value]) => value >= least && !taken.has(seat))
      .sort((a, b) => b[1] - a[1])[0];
    if (!best || awards.length === 3) return;
    taken.add(best[0]);
    awards.push({ title, player: players[best[0]], line: line(best[1]) });
  };
  give('Golden duck', [...batting].map(([seat, t]) => [seat, t.golden ? 1 : 0]), 1, () => 'Out first ball');
  give('Mind reader', bowling, 2, (n) => `${n} wickets`);
  give('Six machine', [...batting].map(([seat, t]) => [seat, t.sixes]), 2, (n) => `${n} sixes`);
  give('The wall', [...batting].map(([seat, t]) => [seat, t.balls]), 4, (n) => `Faced ${n} balls`);
  return awards;
}

export function mount(host, { send, nameOf, ui }) {
  let msg = null;
  let shown = 0;          // balls whose result is on the screen
  let reveal = null;      // { index, opened } while the fists are pumping
  let revealTimers = [];
  let holding = false;    // the last ball is still on the pitch
  let holdTimer = null;
  let ending = false;     // the match is over but the last ball is still being enjoyed
  let endTimer = null;
  let breakTimer = null;
  let roarTimer = null;
  let walkTimer = null;
  let mine = null;        // the pick I sent: { ball, pick }
  let phase = null;       // the view's phase at the last message
  let celebrated = false;
  const keys = new Map();

  // Rebuild a section only when what it shows changes, so avatars do not flicker.
  function once(id, key, build) {
    if (keys.get(id) === key) return;
    keys.set(id, key);
    build();
  }

  // Scoreboard
  const battingName = el('span', { class: 'hck-side-name' });
  const overs = el('span', { class: 'hck-overs' });
  const score = el('b', { class: 'hck-score' });
  const chase = el('span', { class: 'hck-chase' });
  const dots = el('span', { class: 'hck-dots', role: 'img' });
  const lamps = el('span', { class: 'hck-lamps', role: 'img' });
  const board = el('div', { class: 'hck-board' },
    el('div', { class: 'hck-board-top' }, battingName, overs),
    el('div', { class: 'hck-board-score' }, score, chase),
    el('div', { class: 'hck-board-foot' }, dots, lamps));

  // Pitch
  const side = (role) => {
    const face = el('span', { class: 'hck-face' });
    const name = el('span', { class: 'hck-name' });
    const figures = el('b', { class: 'hck-figures' });
    const sign = el('div', { class: 'hck-sign' });
    const tag = el('span', { class: 'hck-tag' });
    const node = el('div', { class: `hck-player ${role}` },
      el('div', { class: 'hck-plate' }, face, name, figures), sign, tag);
    return { node, face, name, figures, sign, tag, seat: null, walking: false };
  };
  const batter = side('bat');
  const bowler = side('bowl');
  const mid = el('b', { class: 'hck-mid', 'aria-hidden': 'true' });
  const breakCard = el('button', { type: 'button', class: 'hck-break', hidden: true, onclick: () => closeBreak() });
  const pitch = el('div', { class: 'hck-pitch' }, batter.node, mid, bowler.node, breakCard);

  // Dock: what you are doing, and the six picks (or who everyone is waiting for)
  const prompt = el('p', { class: 'hck-prompt' });
  const buttons = PICKS.map((pick) => el('button', {
    type: 'button',
    class: `g-btn hck-pick p${pick}`,
    'aria-label': `Pick ${pick}`,
    onclick: () => choose(pick),
  }, hand(pick), el('span', { text: String(pick) })));
  const pad = el('div', { class: 'hck-pad', role: 'group', 'aria-label': 'Pick a number' }, buttons);
  const waiting = el('div', { class: 'hck-waiting' });
  const dock = el('div', { class: 'hck-dock' }, prompt, pad, waiting);

  const game = el('div', { class: 'hck-game', hidden: true }, board, pitch, dock);
  const end = el('div', { class: 'hck-end', hidden: true });
  const tossHost = el('div', { class: 'hck-toss' });
  const toss = mountToss(tossHost, { send, nameOf, choices: [{ id: 'bat', label: 'Bat first' }, { id: 'bowl', label: 'Bowl first' }] });
  const spoken = el('p', { class: 'hck-sr', role: 'status' });
  const root = el('div', { class: 'hck' }, tossHost, game, end, spoken);
  host.append(root);

  const cardSheet = el('div', { class: 'hck-sheet' });
  const orderSheet = el('div', { class: 'hck-sheet' });

  const player = (seat) => msg.players[seat];
  const teamOf = (seat) => (msg.view.teams[0].includes(seat) ? 0 : 1);
  const finished = () => msg.view.phase === 'done' || msg.status === 'finished';
  const sideOfInnings = (n) => msg.view.card.innings[n - 1].team;
  // The ball the screen is about: the one being revealed or held, else none.
  const onShow = () => {
    if (reveal) return msg.view.log[reveal.index];
    const last = msg.view.log[shown - 1];
    if (!last) return null;
    return finished() || (holding && !msg.view.picked.length && mine?.ball !== msg.view.log.length) ? last : null;
  };
  const canPick = () => !reveal && !finished() && msg.view.phase === 'play' && msg.you != null
    && msg.turn.includes(msg.you) && !msg.view.picked.includes(msg.you) && mine?.ball !== msg.view.log.length;

  function choose(pick) {
    if (!msg || !canPick()) return;
    mine = { ball: msg.view.log.length, pick };
    closeBreak();
    sound('pick');
    buzz('tap');
    send({ pick });
    render();
  }

  function onKey(event) {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || !PICKS.includes(Number(event.key))) return;
    if (document.querySelector('dialog[open]') || event.target.closest?.('input, textarea, select')) return;
    choose(Number(event.key));
  }

  // ---- drawing

  // Which innings the screen is in: a reveal or a held ball keeps the old one until it is done.
  function screenInnings() {
    return onShow()?.innings ?? msg.view.innings;
  }

  function renderBoard() {
    const { view } = msg;
    const innings = screenInnings();
    const team = sideOfInnings(innings);
    const now = tally(view.log, shown)[innings - 1];
    const total = view.overs * 6;
    board.className = `hck-board t${team}`;
    battingName.textContent = `${TEAMS[team]} batting`;
    overs.textContent = `Overs ${overText(now.balls)} / ${view.overs}`;
    once('score', `${innings}|${now.runs}|${now.wickets}`, () => {
      score.textContent = `${now.runs}/${now.wickets}`;
      score.setAttribute('aria-label', `${plural(now.runs, 'run')}, ${plural(now.wickets, 'wicket')} lost`);
      if (!reduced()) score.animate?.([{ transform: 'scale(1.35)' }, { transform: 'none' }], { duration: 320, easing: 'ease-out' });
    });

    const left = total - now.balls;
    if (innings === 1) {
      chase.textContent = 'Setting a target';
      chase.classList.remove('hot');
    } else {
      const need = view.target - now.runs;
      chase.textContent = need > 0 ? `Need ${need} off ${plural(left, 'ball')}` : 'Target reached';
      chase.classList.add('hot');
    }

    // The over in progress, or the one just bowled while its last ball is still on show.
    const current = Math.floor((!reveal && onShow() ? Math.max(0, now.balls - 1) : now.balls) / 6) * 6;
    once('dots', `${innings}|${current}|${now.balls}`, () => {
      const balls = view.log.slice(0, shown).filter((ball) => ball.innings === innings).slice(current, current + 6);
      dots.replaceChildren(...Array.from({ length: 6 }, (_, i) => (balls[i] ? ballChip(balls[i]) : el('span', { class: 'hck-ball todo' }))));
      dots.setAttribute('aria-label', balls.length ? `This over: ${balls.map((ball) => (ball.out ? 'wicket' : ball.bat)).join(', ')}` : 'New over');
    });
    once('lamps', `${view.wickets}|${now.wickets}`, () => {
      const inHand = view.wickets - now.wickets;
      lamps.replaceChildren(...Array.from({ length: view.wickets }, (_, i) => el('i', { class: i < inHand ? 'lit' : '' })));
      lamps.setAttribute('aria-label', `${plural(inHand, 'wicket')} in hand`);
      lamps.classList.toggle('last', inHand === 1 && view.wickets > 1);
    });
  }

  function walkIn(part) {
    part.walking = true;
    clearTimeout(walkTimer);
    walkTimer = setTimeout(() => {
      batter.walking = false;
      bowler.walking = false;
      render();
    }, WALK_MS);
    if (reduced()) return;
    const from = part === batter ? -110 : 110;
    part.node.animate?.([{ transform: `translateX(${from}%)`, opacity: 0 }, { transform: 'none', opacity: 1 }],
      { duration: 500, easing: 'cubic-bezier(.2, 1.2, .4, 1)' });
  }

  function setSign(part, n, state) {
    once(part === batter ? 'sign-bat' : 'sign-bowl', `${n}|${state}`, () => {
      part.sign.className = `hck-sign ${state}`;
      part.sign.replaceChildren(hand(n));
    });
  }

  function renderPlayer(part, seat, figures, spokenFigures) {
    const { view } = msg;
    const changed = part.seat !== null && part.seat !== seat;
    part.seat = seat;
    part.node.classList.toggle('t0', teamOf(seat) === 0);
    part.node.classList.toggle('t1', teamOf(seat) === 1);
    once(part === batter ? 'face-bat' : 'face-bowl', `${seat}|${player(seat)?.uid}|${msg.you}`, () => {
      part.face.replaceChildren(avatar(player(seat), 34));
      part.name.textContent = msg.you === seat ? 'You' : nameOf(seat);
    });
    part.figures.textContent = figures;
    part.figures.setAttribute('aria-label', spokenFigures);
    if (changed && !onShow() && view.log.length) walkIn(part);
  }

  function renderPitch() {
    const { view } = msg;
    const ball = onShow();
    const innings = screenInnings();
    const now = tally(view.log, shown)[innings - 1];
    const seats = ball ? [ball.striker, ball.bowler] : [view.striker, view.bowler];
    if (seats[0] == null) return;
    const bat = now.batting.get(seats[0]);
    const fresh = bat?.out && (!ball || !!reveal);
    const runs = fresh ? 0 : (bat?.runs ?? 0);
    const faced = fresh ? 0 : (bat?.balls ?? 0);
    const bowl = now.bowling.get(seats[1]) || { runs: 0, wickets: 0 };
    renderPlayer(batter, seats[0], `${runs} (${faced})`, `${plural(runs, 'run')} off ${plural(faced, 'ball')}`);
    renderPlayer(bowler, seats[1], `${bowl.wickets}-${bowl.runs}`, `${plural(bowl.wickets, 'wicket')} for ${plural(bowl.runs, 'run')}`);

    const open = ball && (!reveal || reveal.opened);
    pitch.classList.toggle('is-revealing', !!reveal);
    pitch.classList.toggle('is-out', !!open && ball.out);
    for (const [part, seat, role] of [[batter, seats[0], 'Batting'], [bowler, seats[1], 'Bowling']]) {
      const locked = !ball && view.picked.includes(seat);
      const own = !ball && msg.you === seat && mine?.ball === view.log.length ? mine.pick : 0;
      if (open) setSign(part, part === batter ? ball.bat : ball.bowl, 'open');
      else if (reveal) setSign(part, 0, 'pump');
      else setSign(part, own, own ? 'own' : (locked ? 'ready' : 'idle'));
      let tag = role;
      if (open) tag = String(part === batter ? ball.bat : ball.bowl);
      else if (reveal) tag = '...';
      else if (locked || own) tag = 'Ready ✓';
      else if (part.walking) tag = part === batter ? 'New batter' : 'New bowler';
      part.tag.textContent = tag;
      part.tag.className = `hck-tag${open ? ' number' : ''}${locked || own ? ' ready' : ''}${part.walking && !ball ? ' walk' : ''}`;
    }
    if (open) {
      mid.textContent = ball.out ? 'OUT' : `+${ball.bat}`;
      mid.className = `hck-mid verdict ${ball.out ? 'out' : ''}`;
    } else if (!reveal) {
      mid.textContent = 'VS';
      mid.className = 'hck-mid';
    }
  }

  function renderDock() {
    const { view, you } = msg;
    // The room is kept at the end, so the pitch does not jump while the last ball is on show.
    dock.style.visibility = finished() && !reveal ? 'hidden' : '';
    // While the fists pump, the roles are still those of the ball in the air.
    const [striker, bowlerSeat] = reveal ? [onShow().striker, onShow().bowler] : [view.striker, view.bowler];
    const batting = you != null && you === striker;
    const inBall = you != null && (batting || you === bowlerSeat);
    pad.hidden = !inBall;
    waiting.hidden = inBall;
    dock.className = `hck-dock${inBall ? (batting ? ' bat' : ' bowl') : ''}`;
    const sent = mine?.ball === view.log.length ? mine.pick : 0;
    const open = canPick();
    buttons.forEach((button, i) => {
      button.disabled = !open;
      button.setAttribute('aria-pressed', String(sent === i + 1));
    });
    if (inBall) {
      const role = batting ? 'You bat' : 'You bowl';
      let todo = batting ? 'Pick your runs' : 'Guess their number';
      if (reveal) todo = 'One, two, three...';
      else if (sent || view.picked.includes(you)) todo = `Waiting for ${nameOf(batting ? bowlerSeat : striker)}`;
      prompt.replaceChildren(el('b', { text: role }), el('span', { text: todo }));
      return;
    }
    const pending = [striker, bowlerSeat].filter((seat) => seat != null && !view.picked.includes(seat));
    prompt.replaceChildren(el('span', {
      text: you == null ? 'You are watching' : (teamOf(you) === sideOfInnings(screenInnings()) ? 'Cheer! You may bat soon' : 'Cheer on your bowler'),
    }));
    once('waiting', `${pending.join()}|${!!reveal}`, () => {
      waiting.replaceChildren(
        ...(reveal ? [] : pending.map((seat) => avatar(player(seat), 30))),
        el('span', { text: reveal || !pending.length ? 'Here it comes...' : `Waiting for ${pending.map(nameOf).join(' and ')}` }));
    });
  }

  // ---- sheets

  function renderSheets() {
    if (!ui || !msg.view.card.innings.length) return;
    const { view } = msg;
    // They catch up once the ball is scored, so an open sheet cannot give it away.
    if (reveal) return;
    once('card', `${shown}|${view.phase}|${msg.players.map((p) => p?.uid).join()}`, () => {
      cardSheet.replaceChildren(...view.card.innings.map((innings, i) => inningsSection(innings, i + 1)));
    });
    once('order', `${shown}|${view.striker}|${view.phase}|${view.dropped.join()}`, () => {
      orderSheet.replaceChildren(...[0, 1].map(orderList));
    });
    ui.sheet('card', { icon: '📋', label: 'Scorecard', content: cardSheet });
    ui.sheet('order', { icon: '🏏', label: 'Batting order', content: orderSheet });
  }

  const table = (heads, rows) => el('table', {},
    el('thead', {}, el('tr', {}, heads.map((head) => el('th', { scope: 'col', text: head })))),
    el('tbody', {}, rows.map(([first, ...rest]) => el('tr', {},
      el('th', { scope: 'row', text: first }), rest.map((value) => el('td', { text: String(value) }))))));

  function inningsSection(innings, number) {
    const balls = msg.view.log.filter((ball) => ball.innings === number);
    const overRows = [];
    for (let i = 0; i < balls.length; i += 6) {
      overRows.push(el('li', {}, el('span', { text: `Over ${i / 6 + 1}` }), balls.slice(i, i + 6).map(ballChip)));
    }
    return el('section', { class: `t${innings.team}` },
      el('h3', { text: `${TEAMS[innings.team]} ${innings.runs}/${innings.wickets} (${overText(innings.balls)} ov)` }),
      table(['Batting', 'R', 'B', '4s', '6s'], innings.batting.map((row) => [
        `${nameOf(row.seat)}${row.out ? '' : ' *'}`, row.runs, row.balls, row.fours, row.sixes])),
      table(['Bowling', 'O', 'R', 'W'], innings.bowling.map((row) => [nameOf(row.seat), overText(row.balls), row.runs, row.wickets])),
      innings.fow.length ? el('p', { class: 'hck-fow' }, el('b', { text: 'Fall of wickets: ' }),
        innings.fow.map((f) => `${f.score}/${f.wicket} ${nameOf(f.seat)} (${overText(f.balls)})`).join(', ')) : null,
      el('ol', { class: 'hck-overlist', 'aria-label': 'Ball by ball' }, overRows.reverse()));
  }

  function orderList(team) {
    const { view } = msg;
    const seats = view.teams[team];
    const batting = !finished() && view.battingTeam === team;
    const rows = view.card.innings.find((innings) => innings.team === team)?.batting ?? [];
    const at = seats.indexOf(view.striker);
    const next = batting && [...seats.slice(at + 1), ...seats.slice(0, at)].find((seat) => !view.dropped.includes(seat));
    return el('section', { class: `t${team}` },
      el('h3', { text: batting ? `${TEAMS[team]} (batting)` : TEAMS[team] }),
      el('ol', { class: 'hck-order' }, seats.map((seat) => {
        const own = rows.filter((row) => row.seat === seat);
        let state = '';
        if (view.dropped.includes(seat)) state = 'Left';
        else if (batting && seat === view.striker) state = 'Batting';
        else if (seat === next) state = 'Next';
        else if (own.at(-1)?.out) state = 'Out';
        return el('li', { class: state.toLowerCase() }, avatar(player(seat), 28),
          el('span', { text: msg.you === seat ? `${nameOf(seat)} (you)` : nameOf(seat) }),
          own.length ? el('b', { text: own.map((row) => `${row.runs} (${row.balls})`).join(', ') }) : null,
          state ? el('i', { text: state }) : null);
      })));
  }

  // ---- the end

  function winningTeam() {
    const seats = msg.result?.winners;
    if (seats?.length) return teamOf(seats[0]);
    const [a, b] = msg.view.scores;
    return msg.result?.draw || a === b ? null : (a > b ? 0 : 1);
  }

  function resultText() {
    const { view } = msg;
    const team = winningTeam();
    if (team === null) return 'It is a tie!';
    const name = `${TEAMS[team]} won`;
    if (view.phase !== 'done') return name;
    const chasing = sideOfInnings(2);
    if (team === chasing) return `${name} by ${plural(view.wickets - view.wkts[chasing], 'wicket')}`;
    return `${name} by ${plural(view.scores[team] - view.scores[chasing], 'run')}`;
  }

  function renderEnd() {
    const { view } = msg;
    once('end', `${msg.status}|${view.phase}|${msg.players.map((p) => p?.uid).join()}|${msg.you}`, () => {
      const points = new Map();
      for (const innings of view.card.innings) {
        for (const row of innings.batting) {
          const total = points.get(row.seat) || { runs: 0, wickets: 0 };
          total.runs += row.runs;
          points.set(row.seat, total);
        }
        for (const row of innings.bowling) {
          const total = points.get(row.seat) || { runs: 0, wickets: 0 };
          total.wickets += row.wickets;
          points.set(row.seat, total);
        }
      }
      const value = (total) => total.runs + 10 * total.wickets;
      // One against one the winner stands on top; in a team match the best players do.
      const duel = points.size === 2;
      const won = (seat) => Number(duel && msg.players[seat]?.team === winningTeam());
      const places = [...points]
        .sort((a, b) => won(b[0]) - won(a[0]) || value(b[1]) - value(a[1]) || a[0] - b[0])
        .slice(0, 3)
        .map(([seat, total], i) => ({
          player: player(seat),
          rank: i + 1,
          line: [total.runs || !total.wickets ? plural(total.runs, 'run') : '', total.wickets ? plural(total.wickets, 'wkt') : ''].filter(Boolean).join(', '),
        }));
      const team = winningTeam();
      end.className = `hck-end${team === null ? '' : ` t${team}`}`;
      end.replaceChildren(
        podium({ title: resultText(), places, awards: awardsFor(view.card, msg.players) }),
        el('p', { class: 'hck-finals' }, view.card.innings.map((innings) => el('span', {
          class: `t${innings.team}`, text: `${TEAMS[innings.team]} ${innings.runs}/${innings.wickets} (${overText(innings.balls)})`,
        }))));
    });
  }

  function render() {
    const { view } = msg;
    const tossing = (view.phase === 'toss' || view.phase === 'choose') && !finished();
    const over = finished() && !reveal && !ending;
    tossHost.hidden = !tossing;
    game.hidden = tossing || over || view.battingTeam == null;
    end.hidden = !over;
    root.classList.toggle('is-revealing', !!reveal);
    if (!game.hidden) {
      renderBoard();
      renderPitch();
      renderDock();
    }
    if (over) renderEnd();
    renderSheets();
    mood();
  }

  // ---- sound and moments

  // The crowd follows the tension; the heart only beats when the chase is nearly settled.
  function tension() {
    const { view } = msg;
    const innings = screenInnings();
    const now = tally(view.log, shown)[innings - 1];
    const total = view.overs * 6;
    const gone = now.balls / total;
    if (innings === 1) return { level: .15 + .25 * gone, beat: false };
    const need = view.target - now.runs;
    const left = total - now.balls;
    const open = need > 0 && need <= left * 6;
    const lastWicket = view.wickets > 1 && view.wickets - now.wickets === 1;
    return { level: .3 + .4 * gone + (need <= 12 ? .25 : 0), beat: open && (left <= 6 || lastWicket) };
  }

  function mood() {
    if (msg.view.phase === 'toss' || msg.view.phase === 'choose' || (finished() && !reveal)) {
      quiet();
      return;
    }
    const { level, beat } = tension();
    if (!roarTimer) crowd(level);
    heartbeat(beat);
  }

  function roar() {
    clearTimeout(roarTimer);
    crowd(1);
    roarTimer = setTimeout(() => {
      roarTimer = null;
      if (msg.status === 'playing' && !finished()) crowd(tension().level);
    }, 1600);
  }

  function announce(ball) {
    const { view } = msg;
    const now = tally(view.log, shown)[ball.innings - 1];
    const what = ball.out
      ? `Both picked ${ball.bat}. ${nameOf(ball.striker)} is out.`
      : `${nameOf(ball.striker)} ${ball.bat}, ${nameOf(ball.bowler)} ${ball.bowl}. ${plural(ball.bat, 'run')}.`;
    spoken.textContent = `${what} ${TEAMS[sideOfInnings(ball.innings)]} ${now.runs} for ${now.wickets}.${finished() ? ` ${resultText()}` : ''}`;
  }

  // The moments of the ball that has just been scored.
  function celebrateBall(ball) {
    const { view, you } = msg;
    const now = tally(view.log, shown)[ball.innings - 1];
    const row = now.batting.get(ball.striker);
    const last = view.log.slice(0, shown).filter((b) => b.innings === ball.innings);
    const theirs = last.filter((b) => b.bowler === ball.bowler).slice(-3);
    const hatTrick = ball.out && theirs.length === 3 && theirs.every((b) => b.out);
    const maiden = last.length % 6 === 0 && last.slice(-6).every((b) => b.out);
    const passed = (mark) => !ball.out && row.runs >= mark && row.runs - ball.bat < mark;
    const rootingAgainst = you == null || teamOf(you) === teamOf(ball.striker);

    let finale = '';
    if (finished() && view.phase === 'done' && ball.innings === 2 && winningTeam() !== null) {
      if (now.balls === view.overs * 6) finale = 'LAST BALL!';
      else if (winningTeam() === sideOfInnings(2) && view.wickets > 1 && view.wickets - now.wickets === 1) finale = 'LAST WICKET!';
    }

    if (ball.out) {
      sound('stumps');
      sound(rootingAgainst ? 'groan' : 'react-gg');
      buzz(rootingAgainst ? 'bad' : 'good');
      shake(pitch, .7);
      burst(pitch, { kind: 'dust' });
    } else if (ball.bat >= 4) {
      sound('bat-hard');
      sound(ball.bat === 6 ? 'six' : 'four');
      buzz('good');
      roar();
      burst(pitch, { kind: ball.bat === 6 ? 'star' : 'spark' });
      if (ball.bat === 6) shake(pitch, .5);
    } else {
      sound('bat-soft');
      buzz('tap');
    }

    const huge = finale || (hatTrick && 'HAT-TRICK!') || (passed(100) && 'HUNDRED!');
    if (huge) {
      sound('fanfare');
      buzz('huge');
      roar();
      moment(root, huge, { level: 'huge', tone: 'gold' });
    } else if (ball.out) {
      moment(pitch, row.runs === 0 ? 'DUCK!' : 'OUT!', { level: 'medium', tone: 'bad' });
      if (row.runs === 0) sound('react-duck');
    } else if (passed(50)) {
      moment(pitch, 'FIFTY!', { level: 'medium', tone: 'gold' });
    } else if (ball.bat >= 4) {
      moment(pitch, ball.bat === 6 ? 'SIX!' : 'FOUR!', { level: 'medium', tone: ball.bat === 6 ? 'gold' : 'good' });
    } else {
      moment(pitch, `+${ball.bat}`, { level: 'small', tone: 'good' });
    }
    if (maiden) moment(pitch, 'MAIDEN!', { level: 'medium', tone: 'good' });
  }

  function celebrateResult() {
    if (celebrated) return;
    celebrated = true;
    const team = winningTeam();
    quiet();
    if (team === null) return;
    if (msg.you != null) sound(teamOf(msg.you) === team ? 'win' : 'lose');
    confetti(root);
  }

  function showBreak() {
    const { view } = msg;
    const chasing = sideOfInnings(2);
    breakCard.className = `hck-break t${chasing}`;
    breakCard.replaceChildren(
      el('span', { class: 'hck-break-title', text: 'Innings break' }),
      el('span', { text: `${TEAMS[chasing]} need` }),
      el('b', { text: String(view.target) }),
      el('span', { text: `from ${plural(view.overs * 6, 'ball')}` }));
    breakCard.hidden = false;
    sound('turn');
    clearTimeout(breakTimer);
    breakTimer = setTimeout(closeBreak, BREAK_MS);
  }

  function closeBreak() {
    clearTimeout(breakTimer);
    breakCard.hidden = true;
  }

  // ---- the reveal

  function stopReveal() {
    revealTimers.forEach(clearTimeout);
    revealTimers = [];
  }

  function startReveal() {
    const index = msg.view.log.length - 1;
    shown = index;
    reveal = { index, opened: false };
    holding = false;
    clearTimeout(holdTimer);
    closeBreak();
    stopReveal();
    const later = (ms, run) => revealTimers.push(setTimeout(run, ms));
    const still = reduced();
    if (still) {
      mid.textContent = '...';
    } else {
      ['1', '2', '3'].forEach((count, i) => later(i * BEAT_MS, () => {
        mid.textContent = count;
        mid.className = 'hck-mid count';
        mid.animate?.([{ transform: 'scale(1.7)' }, { transform: 'none' }], { duration: 180, easing: 'ease-out' });
        sound('tap');
        buzz('tap');
      }));
    }
    later(still ? STILL_OPEN_MS : OPEN_MS, () => {
      reveal.opened = true;
      sound('hit');
      renderPitch();
    });
    later(still ? STILL_SETTLE_MS : SETTLE_MS, settle);
  }

  // The score catches up with the hands.
  function settle() {
    if (!reveal) return;
    stopReveal();
    shown = reveal.index + 1;
    reveal = null;
    const ball = msg.view.log[shown - 1];
    holding = true;
    holdTimer = setTimeout(() => {
      holding = false;
      render();
    }, HOLD_MS);
    if (finished()) {
      ending = true;
      endTimer = setTimeout(() => {
        ending = false;
        render();
        celebrateResult();
      }, ENDING_MS);
    }
    render();
    announce(ball);
    celebrateBall(ball);
    if (!finished() && ball.innings !== msg.view.innings) breakTimer = setTimeout(showBreak, BREAK_DELAY_MS);
    // Balls that arrived during the reveal are shown next, not lost.
    if (msg.view.log.length > shown) {
      if (document.hidden) catchUp();
      else startReveal();
      render();
    }
  }

  function catchUp() {
    stopReveal();
    clearTimeout(holdTimer);
    clearTimeout(endTimer);
    reveal = null;
    holding = false;
    ending = false;
    shown = msg.view.log.length;
  }

  function onHidden() {
    if (!document.hidden || !msg || !reveal) return;
    catchUp();
    render();
  }

  function intro() {
    const { view } = msg;
    versus(root, view.teams.map((seats, team) => ({ name: TEAMS[team], players: seats.map(player) })),
      `${plural(view.overs, 'over')}, ${plural(view.wickets, 'wicket')}`);
  }

  function update(next) {
    if (!next?.view?.teams) return;
    const first = msg === null;
    msg = next;
    const { view } = msg;
    toss.update(msg);
    // A state with no events is a fresh start after a lost connection: a pick that never arrived may be sent again.
    if (!msg.events?.length && !view.picked.includes(msg.you)) mine = null;
    const total = view.log.length;
    if (first) {
      shown = total;
      celebrated = finished();
    } else if (total > shown && !reveal) {
      if (document.hidden) catchUp();
      else startReveal();
    }
    const started = !first && phase !== 'play' && view.phase === 'play' && total === 0;
    phase = view.phase;
    render();
    if (started && !document.hidden) intro();
    // Over without a last ball to reveal: someone resigned or left.
    if (finished() && !reveal && !ending) celebrateResult();
  }

  document.addEventListener('keydown', onKey);
  document.addEventListener('visibilitychange', onHidden);

  return {
    update,
    destroy() {
      stopReveal();
      for (const timer of [holdTimer, endTimer, breakTimer, roarTimer, walkTimer]) clearTimeout(timer);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onHidden);
      quiet();
      toss.destroy();
      root.remove();
    },
  };
}
