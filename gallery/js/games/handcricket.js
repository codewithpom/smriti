// Hand cricket board: stadium scoreboard, toss, striker v bowler hand signs, number pads and scorecard.
import { el } from '../util.js';
import { reduced, sound, confetti, stamp, avatar } from './fx.js';
import { mountToss } from './toss.js';

const REVEAL_MS = 2100;
const TEAMS = ['Team Pink', 'Team Sky'];
const CAPTIONS = {
  out: ['Pack your bags!', 'Mind reader on the loose.', 'Read you like a notice board.', 'That walk back is long.', 'Twins! Sadly for the batter.'],
  6: ['Into the hostel roof!', 'Someone go find that ball.', 'Physics has left the chat.', 'Absolute cinema of a swing.'],
  4: ['The grass got a haircut.', 'Fielders only watched.', 'Express delivery to the rope.'],
  run: ['Sneaky runs.', 'Every run is a snack.', 'Calm. Collected. Counting.', 'Tiptoe cricket.'],
};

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
  if (n === 6) box(10, 20, 18, 66);
  else if (n === 5) box(2, 58, 40, 16, 'skin', { transform: 'rotate(32 34 68)' });
  else box(20, 74, 40, 15, 'skin', { transform: 'rotate(12 40 82)' });
  return svg;
}

const overText = (balls) => `${Math.floor(balls / 6)}.${balls % 6}`;
const caption = (ball, index) => {
  const list = CAPTIONS[ball.out ? 'out' : (CAPTIONS[ball.bat] ? ball.bat : 'run')];
  return list[index % list.length];
};
const ballChip = (ball) => el('span', {
  class: `hck-ball${ball.out ? ' out' : ''}${!ball.out && ball.bat >= 4 ? ` b${ball.bat}` : ''}`,
  text: ball.out ? 'W' : String(ball.bat),
});

export function mount(host, { send, nameOf }) {
  let msg = null;
  let seen = null;      // number of balls already shown
  let innings = 1;
  let revealing = false;
  let timer = null;
  let mine = null;      // my secret pick for the ball in progress
  let ended = null;     // null until the first state, then whether the match was over
  const keys = new Map();

  const teams = [0, 1].map((t) => {
    const runs = el('b', { class: 'hck-runs', text: '0' });
    const overs = el('span', { class: 'hck-overs' });
    const faces = el('div', { class: 'hck-faces' });
    const tag = el('span', { class: 'hck-tag' });
    const card = el('div', { class: `hck-team t${t}` },
      el('span', { class: 'hck-team-name', text: TEAMS[t] }), tag, runs, overs, faces);
    return { card, runs, overs, faces, tag };
  });
  const board = el('div', { class: 'hck-board' }, teams[0].card, teams[1].card);
  const need = el('p', { class: 'hck-need', role: 'status', hidden: true });
  const tossHost = el('div', {});
  const toss = mountToss(tossHost, { send, nameOf, choices: [{ id: 'bat', label: 'Bat first' }, { id: 'bowl', label: 'Bowl first' }] });

  const side = (role) => {
    const who = el('div', { class: 'hck-who' });
    const sign = el('div', { class: 'hck-sign' });
    const num = el('b', { class: 'hck-num' });
    return { node: el('div', { class: `hck-player ${role}` }, who, sign, num), who, sign, num };
  };
  const bat = side('bat');
  const bowl = side('bowl');
  const mid = el('b', { class: 'hck-mid' });
  const quip = el('p', { class: 'hck-quip', role: 'status' });
  const stage = el('div', { class: 'hck-stage' },
    el('div', { class: 'hck-crowd', 'aria-hidden': 'true' }),
    el('div', { class: 'hck-pitch' }, bat.node, mid, bowl.node),
    quip);

  const hint = el('p', { class: 'hck-hint', role: 'status' });
  const buttons = [1, 2, 3, 4, 5, 6].map((pick) => el('button', {
    type: 'button',
    class: `g-btn hck-pick p${pick}`,
    'aria-label': `Pick ${pick}`,
    onclick: () => {
      mine = { ball: msg.view.log.length, pick };
      buttons.forEach((b) => { b.disabled = true; });
      sound('pick');
      send({ pick });
    },
  }, hand(pick), el('span', { text: String(pick) })));
  const pad = el('div', { class: 'hck-pad', role: 'group', 'aria-label': 'Pick a number' }, buttons);

  const strip = el('div', { class: 'hck-strip', 'aria-label': 'Ball by ball' });
  const order = el('ol', { class: 'hck-order', 'aria-label': 'Batting order' });
  const winner = el('div', { class: 'hck-winner g-card', role: 'status', hidden: true });
  const sheets = el('div', { class: 'hck-sheets' });
  const scorecard = el('details', { class: 'hck-card g-card' }, el('summary', { text: 'Scorecard' }), sheets);

  const root = el('div', { class: 'hck' }, winner, board, need, tossHost, stage, hint, pad, strip, order, scorecard);
  host.append(root);

  // Rebuild a section only when what it shows changes, so avatars do not flicker.
  function once(id, key, build) {
    if (keys.get(id) === key) return;
    keys.set(id, key);
    build();
  }

  const player = (seat) => msg.players[seat];
  const label = (seat) => `${nameOf(seat)}${msg.you === seat ? ' (you)' : ''}`;
  const face = (seat, size) => avatar(player(seat), size);
  const teamOf = (seat) => (msg.view.teams[0].includes(seat) ? 0 : 1);

  function renderBoard() {
    const { view } = msg;
    teams.forEach((team, t) => {
      const batted = view.card.innings.find((i) => i.team === t);
      const batting = view.phase === 'play' && view.battingTeam === t;
      team.card.classList.toggle('is-batting', batting);
      team.runs.textContent = batted ? `${view.scores[t]}/${view.wkts[t]}` : '-';
      team.overs.textContent = batted ? `${overText(batted.balls)} / ${view.overs} ov` : `${view.overs} ov`;
      team.tag.textContent = view.phase === 'play' ? (batting ? 'BAT' : 'BOWL') : '';
      once(`faces${t}`, `${view.teams[t].map((s) => player(s)?.uid).join()}|${view.dropped.join()}`, () => {
        team.faces.replaceChildren(...view.teams[t].map((seat) => {
          const node = face(seat, 28);
          if (view.dropped.includes(seat)) node.classList.add('gone');
          return node;
        }));
      });
    });
    const chasing = view.phase === 'play' && view.innings === 2;
    need.hidden = !chasing;
    if (chasing) {
      need.textContent = `Need ${view.target - view.scores[view.battingTeam]} off ${view.overs * 6 - view.balls}`;
    }
  }

  function renderSide(part, seat, pick, state, role) {
    once(`who-${role}`, `${seat}|${player(seat)?.uid}|${msg.you}`, () => {
      part.who.replaceChildren(face(seat, 44), el('span', { class: 'hck-name', text: label(seat) }),
        el('span', { class: 'hck-role', text: role === 'bat' ? 'Striker' : 'Bowler' }));
    });
    part.node.classList.toggle('t0', teamOf(seat) === 0);
    part.node.classList.toggle('t1', teamOf(seat) === 1);
    once(`sign-${role}`, `${pick}|${state}`, () => {
      part.sign.className = `hck-sign ${state}`;
      part.sign.replaceChildren(hand(pick));
      part.num.textContent = state === 'ready' ? 'Locked' : (pick ? String(pick) : '?');
    });
  }

  function renderStage() {
    const { view } = msg;
    const last = view.log[view.log.length - 1];
    const showLast = last && (view.phase === 'done' || msg.status !== 'playing' || (revealing && !view.picked.length));
    stage.hidden = view.battingTeam == null;
    if (stage.hidden) return;
    stage.classList.toggle('is-out', !!showLast && last.out);
    if (showLast) {
      const n = view.log.length;
      renderSide(bat, last.striker, last.bat, `shown-${n}`, 'bat');
      renderSide(bowl, last.bowler, last.bowl, `shown-${n}`, 'bowl');
      mid.textContent = last.out ? 'OUT' : `+${last.bat}`;
      quip.textContent = caption(last, n);
      return;
    }
    for (const [part, seat, role] of [[bat, view.striker, 'bat'], [bowl, view.bowler, 'bowl']]) {
      const locked = view.picked.includes(seat);
      const own = locked && msg.you === seat && mine?.ball === view.log.length ? mine.pick : 0;
      renderSide(part, seat, own, own ? 'own' : (locked ? 'ready' : 'shake'), role);
    }
    mid.textContent = 'VS';
    quip.textContent = view.picked.length === 1 ? 'One hand is locked in...' : 'Show your hands!';
  }

  function renderPad() {
    const { view, you } = msg;
    const live = msg.status === 'playing' && view.phase === 'play';
    const batting = you === view.striker;
    const inBall = live && you != null && (batting || you === view.bowler);
    pad.hidden = !inBall;
    const canPick = inBall && msg.turn.includes(you) && !view.picked.includes(you);
    buttons.forEach((b) => { b.disabled = !canPick; });
    hint.hidden = !live;
    hint.classList.toggle('go', canPick);
    if (!live) return;
    if (canPick) hint.textContent = batting ? 'You bat! Pick your runs' : 'You bowl! Match their number';
    else if (inBall) hint.textContent = 'Locked in. Waiting...';
    else if (you == null) hint.textContent = 'You are in the stands';
    else hint.textContent = teamOf(you) === view.battingTeam ? 'Cheer! Your turn to bat may come' : 'Cheer on your bowler!';
  }

  function renderStrip() {
    const { view } = msg;
    const balls = view.log.filter((b) => b.innings === view.innings);
    strip.hidden = !balls.length;
    once('strip', `${view.innings}|${balls.length}`, () => {
      const overs = [];
      for (let i = 0; i < balls.length; i += 6) {
        overs.push(el('div', { class: 'hck-over' },
          el('span', { class: 'hck-over-no', text: `Ov ${i / 6 + 1}` }),
          balls.slice(i, i + 6).map(ballChip)));
      }
      strip.replaceChildren(...overs);
      strip.scrollLeft = strip.scrollWidth;
    });
  }

  function renderOrder() {
    const { view } = msg;
    order.hidden = view.phase !== 'play' || msg.status !== 'playing';
    if (order.hidden) return;
    const sideSeats = view.teams[view.battingTeam];
    const rows = view.card.innings[view.card.innings.length - 1].batting;
    once('order', `${view.battingTeam}|${view.striker}|${view.dropped.join()}|${rows.map((r) => `${r.seat}${r.out}${r.runs}`)}`, () => {
      const at = sideSeats.indexOf(view.striker);
      const next = [...sideSeats.slice(at + 1), ...sideSeats.slice(0, at)].find((s) => !view.dropped.includes(s));
      order.replaceChildren(...sideSeats.map((seat) => {
        const row = rows.find((r) => r.seat === seat);
        let state = '';
        if (view.dropped.includes(seat)) state = 'gone';
        else if (seat === view.striker) state = 'on';
        else if (seat === next) state = 'next';
        else if (row?.out) state = 'out';
        const word = { gone: 'Left', on: 'Batting', next: 'Next', out: 'Out', '': '' }[state];
        return el('li', { class: state }, face(seat, 28), el('span', { text: label(seat) }),
          row ? el('b', { text: `${row.runs} (${row.balls})` }) : null,
          word ? el('i', { text: word }) : null);
      }));
    });
  }

  const table = (heads, rows) => el('table', {},
    el('thead', {}, el('tr', {}, heads.map((h) => el('th', { scope: 'col', text: h })))),
    el('tbody', {}, rows.map(([first, ...rest]) => el('tr', {},
      el('th', { scope: 'row', text: first }), rest.map((v) => el('td', { text: String(v) }))))));

  function renderScorecard() {
    const { view } = msg;
    scorecard.hidden = !view.card.innings.length;
    once('card', `${view.log.length}|${view.phase}|${msg.players.map((p) => p?.uid).join()}`, () => {
      const parts = view.card.innings.map((i) => el('section', { class: `hck-innings t${i.team}` },
        el('h3', { text: `${TEAMS[i.team]}  ${i.runs}/${i.wickets}  (${overText(i.balls)} ov)` }),
        table(['Batting', 'R', 'B', '4s', '6s'], i.batting.map((r) => [
          `${nameOf(r.seat)}${r.out ? '' : ' *'}`, r.runs, r.balls, r.fours, r.sixes])),
        table(['Bowling', 'O', 'R', 'W'], i.bowling.map((r) => [nameOf(r.seat), overText(r.balls), r.runs, r.wickets])),
        i.fow.length ? el('p', { class: 'hck-fow' }, el('b', { text: 'Fall of wickets: ' }),
          i.fow.map((f) => `${f.score}/${f.wicket} ${nameOf(f.seat)} (${overText(f.balls)})`).join(', ')) : null));
      sheets.replaceChildren(...parts);
    });
  }

  // The winning side once the match is over, null for a tie or while it runs.
  function winningTeam() {
    const seats = msg.result?.winners;
    if (seats?.length) return teamOf(seats[0]);
    const [a, b] = msg.view.scores;
    return msg.result?.draw || a === b ? null : (a > b ? 0 : 1);
  }

  function renderWinner() {
    const { view } = msg;
    const over = view.phase === 'done' || msg.status === 'finished';
    winner.hidden = !over;
    if (!over) return;
    const team = winningTeam();
    once('winner', `${team}|${view.card.mvp}`, () => {
      const mvp = view.card.mvp;
      winner.className = `hck-winner g-card ${team === null ? '' : `t${team}`}`;
      winner.replaceChildren(
        el('b', { class: 'hck-champ', text: team === null ? 'It is a tie!' : `${TEAMS[team]} win!` }),
        mvp == null ? '' : el('div', { class: 'hck-mvp' }, face(mvp, 56),
          el('span', { text: 'Player of the match' }), el('b', { text: label(mvp) })));
    });
  }

  function flyRuns(runs, team) {
    if (reduced() || stage.hidden) return;
    const from = mid.getBoundingClientRect();
    const to = teams[team].runs.getBoundingClientRect();
    const base = root.getBoundingClientRect();
    const node = el('b', { class: 'hck-fly', 'aria-hidden': 'true', text: `+${runs}` });
    node.style.left = `${from.left - base.left}px`;
    node.style.top = `${from.top - base.top}px`;
    root.append(node);
    const move = `translate(${to.left - from.left}px, ${to.top - from.top}px)`;
    const flight = node.animate?.([
      { transform: 'translate(0, 0) scale(.6)' },
      { transform: 'translate(0, -24px) scale(1.8)', offset: .3 },
      { transform: `${move} scale(.8)`, opacity: .4 },
    ], { duration: 1100, easing: 'ease-in', fill: 'forwards' });
    if (flight) flight.onfinish = () => node.remove();
    else node.remove();
  }

  function render() {
    renderBoard();
    renderStage();
    renderPad();
    renderStrip();
    renderOrder();
    renderScorecard();
    renderWinner();
  }

  function celebrate(ball) {
    const team = teamOf(ball.striker);
    if (ball.out) {
      sound('out');
      stamp(stage, 'OUT!', 'bad');
      return;
    }
    if (ball.bat === 6) {
      sound('six');
      stamp(stage, 'SIX!', 'gold');
      confetti(root);
    } else if (ball.bat === 4) {
      sound('four');
      stamp(stage, 'FOUR!', 'good');
    } else sound('run');
    flyRuns(ball.bat, team);
  }

  function update(next) {
    if (!next?.view?.teams) return;
    msg = next;
    const { view } = msg;
    toss.update(msg);
    tossHost.hidden = msg.status === 'finished' && view.toss?.choice == null;
    const balls = view.log.length;
    const fresh = seen !== null && balls > seen;
    const switched = seen !== null && view.innings !== innings;
    seen = balls;
    innings = view.innings;
    if (fresh) {
      revealing = true;
      clearTimeout(timer);
      timer = setTimeout(() => {
        revealing = false;
        render();
        if (switched && msg.view.phase === 'play') stamp(stage, 'SWITCH!', 'gold');
      }, REVEAL_MS);
    }
    render();
    if (fresh) celebrate(view.log[balls - 1]);

    const over = view.phase === 'done' || msg.status === 'finished';
    if (over && ended !== true) {
      scorecard.open = true;
      if (ended === false) {
        const team = winningTeam();
        const won = msg.you != null && team === teamOf(msg.you);
        if (msg.you != null && team !== null) sound(won ? 'win' : 'lose');
        if (team !== null) confetti(root);
      }
    }
    ended = over;
  }

  return {
    update,
    destroy() {
      clearTimeout(timer);
      toss.destroy();
      root.remove();
    },
  };
}
