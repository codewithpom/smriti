// Match history (#/games/history[/<id>]), plus the game art and small widgets shared with the lobby.
import { hub, playerName } from '../live.js';
import { el, plural } from '../util.js';
import { avatar, muted, setMuted, sound, sticker } from '../games/fx.js';

// Original drawings, constant strings only: nothing from the network or a user ever reaches innerHTML.
const ART = {
  handcricket: '<g transform="rotate(38 60 60)"><rect x="52" y="8" width="16" height="30" rx="7" fill="#16132b"/><rect x="44" y="34" width="32" height="76" rx="12" fill="#ffd9a0" stroke="#16132b" stroke-width="4"/><path d="M60 46v52" stroke="#c98a3c" stroke-width="4" stroke-linecap="round"/></g><circle cx="92" cy="86" r="20" fill="#e5243b" stroke="#16132b" stroke-width="4"/><path d="M78 73q14 13 28 26" fill="none" stroke="#fff" stroke-width="3" stroke-dasharray="4 4"/>',
  chess: '<path d="M34 104c0-30 30-34 28-52-6 10-18 16-30 14-2-10 8-14 16-26 6-9 8-18 8-26l12 14c26 6 34 34 26 76z" fill="#fff" stroke="#16132b" stroke-width="5" stroke-linejoin="round"/><circle cx="62" cy="42" r="4" fill="#16132b"/><rect x="24" y="100" width="76" height="14" rx="6" fill="#16132b"/>',
  ludo: '<g transform="rotate(-12 46 52)"><rect x="14" y="20" width="64" height="64" rx="14" fill="#fff" stroke="#16132b" stroke-width="5"/><g fill="#16132b"><circle cx="31" cy="37" r="6"/><circle cx="61" cy="37" r="6"/><circle cx="46" cy="52" r="6"/><circle cx="31" cy="67" r="6"/><circle cx="61" cy="67" r="6"/></g></g><g stroke="#16132b" stroke-width="4"><path d="M76 108c0-18 6-24 12-28h8c6 4 12 10 12 28z" fill="#e5243b"/><circle cx="92" cy="72" r="12" fill="#e5243b"/></g>',
  uno: '<g stroke="#16132b" stroke-width="4"><rect x="16" y="30" width="44" height="66" rx="8" fill="#1e88e5" transform="rotate(-22 38 63)"/><rect x="38" y="22" width="44" height="66" rx="8" fill="#ffc400" transform="rotate(-2 60 55)"/><rect x="60" y="30" width="44" height="66" rx="8" fill="#e5243b" transform="rotate(20 82 63)"/></g><ellipse cx="82" cy="63" rx="12" ry="22" fill="#fff" transform="rotate(52 82 63)"/>',
  penfight: '<g stroke="#16132b" stroke-width="4" stroke-linejoin="round"><g transform="rotate(32 60 60)"><rect x="8" y="50" width="80" height="18" rx="6" fill="#1e88e5"/><path d="M88 50l20 9-20 9z" fill="#fff"/></g><g transform="rotate(-32 60 60)"><rect x="32" y="50" width="80" height="18" rx="6" fill="#e5243b"/><path d="M32 50l-20 9 20 9z" fill="#fff"/></g></g><path d="M60 8l5 16 14-8-7 15" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/>',
};

export const META = {
  handcricket: { name: 'Hand cricket', min: 2, max: 8 },
  chess: { name: 'Chess', min: 2, max: 2 },
  ludo: { name: 'Ludo', min: 2, max: 4 },
  uno: { name: 'Uno', min: 2, max: 6 },
  penfight: { name: 'Pen fight', min: 2, max: 2 },
};
export const TEAM_NAMES = ['Team Pink', 'Team Sky'];

export const gameName = (id) => META[id]?.name || id;

export function art(id, cls = 'gm-art') {
  const box = document.createElement('template');
  box.innerHTML = `<svg class="${cls}" viewBox="0 0 120 120" aria-hidden="true">${ART[id] || ART.ludo}</svg>`;
  return box.content.firstElementChild;
}

export function muteButton() {
  const button = el('button', { type: 'button', class: 'lb-icon' });
  const draw = () => {
    const off = muted();
    button.textContent = off ? '🔇' : '🔊';
    button.setAttribute('aria-label', off ? 'Turn sound on' : 'Turn sound off');
    button.setAttribute('aria-pressed', String(off));
  };
  button.addEventListener('click', () => {
    setMuted(!muted());
    sound('pick');
    draw();
  });
  draw();
  return button;
}

// A player's face with their name under it.
export function face(player, size, extra = '') {
  const name = playerName(player);
  return el('span', { class: `lb-face ${extra}`.trim(), title: name },
    avatar(player, size),
    el('span', { class: 'lb-face-name', text: name.split(/\s+/)[0] }));
}

// An ordinary win or draw is already told by the headline.
const REASONS = { win: '', draw: '', resign: 'by resignation', timeout: 'time ran out', forfeit: 'by forfeit' };
const reasonText = (reason) => (reason ? REASONS[reason] ?? String(reason).replace(/_/g, ' ') : '');
const when = (at) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const overs = (balls) => `${Math.floor(balls / 6)}.${balls % 6}`;
const teamClass = (player) => (player?.team === 0 || player?.team === 1 ? `team-${player.team}` : '');

function ordinal(n) {
  if (n % 100 >= 11 && n % 100 <= 13) return `${n}th`;
  return `${n}${{ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'}`;
}

// Old records have no `wickets`, so they show only the overs.
function optionsText(row, details) {
  if (row.game === 'handcricket') {
    return [details.overs ? plural(details.overs, 'over') : '', details.wickets ? plural(details.wickets, 'wicket') : '']
      .filter(Boolean).join(', ');
  }
  if (row.game === 'uno' && details.options) {
    const { stack, rounds } = details.options;
    return [stack ? 'stacking' : '', rounds > 1 ? `first to ${rounds} rounds` : ''].filter(Boolean).join(', ');
  }
  return '';
}

function winnersLine(row) {
  if (row.draw) return 'Draw';
  const seats = row.winners || [];
  if (!seats.length) return 'No winner';
  const team = row.players[seats[0]]?.team;
  if (row.game === 'handcricket' && (team === 0 || team === 1) && seats.length > 1) return `${TEAM_NAMES[team]} won`;
  return `${seats.map((seat) => playerName(row.players[seat])).join(' & ')} won`;
}

function faces(row, size) {
  return el('div', { class: 'lb-faces' }, row.players.map((player, seat) => (player
    ? face(player, size, `${teamClass(player)} ${row.winners?.includes(seat) ? 'is-winner' : ''}`)
    : null)));
}

export function mount(host, ctx) {
  const id = ctx.parts[2];
  const view = id ? detail(host, id) : list(host);
  return { title: 'Match history', unmount: view };
}

// ---- the list

function list(host) {
  let game = null;
  let mine = false;
  let rows = null;
  let more = false;
  let asked = null;

  const box = el('div', { class: 'lb-history' });
  const note = el('p', { class: 'lb-empty', role: 'status' });
  const moreButton = el('button', { type: 'button', class: 'lb-btn', hidden: true, onclick: () => request(rows?.at(-1)?.at ?? null) }, 'Load more');
  const chips = el('div', { class: 'lb-chips', role: 'group', 'aria-label': 'Game' },
    [[null, 'All'], ...Object.entries(META).map(([key, meta]) => [key, meta.name])].map(([key, text]) => el('button', {
      type: 'button',
      class: 'lb-chip',
      'data-game': key || '',
      'aria-pressed': String(key === game),
      onclick: () => {
        game = key;
        chips.querySelectorAll('[data-game]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.game === (key || ''))));
        reload();
      },
    }, key ? art(key, 'lb-chip-art') : null, text)));
  const mineBox = el('input', { type: 'checkbox', onchange: () => { mine = mineBox.checked; reload(); } });

  host.append(el('div', { class: 'games lb' },
    el('div', { class: 'lb-head' },
      el('a', { class: 'lb-icon', href: '#/games', 'aria-label': 'Back to the lobby' }, '←'),
      el('h1', { text: 'History' }),
      muteButton()),
    chips,
    el('label', { class: 'lb-switch' }, mineBox, el('span', { text: 'Only mine' })),
    note, box, el('div', { class: 'lb-center' }, moreButton)));

  function request(before) {
    asked = { game, mine, before };
    moreButton.disabled = true;
    if (!hub.send({ t: 'history', ...asked })) note.textContent = 'Connecting…';
    else if (!rows) note.textContent = 'Loading…';
  }

  function reload() {
    rows = null;
    more = false;
    draw();
    request(null);
  }

  function draw() {
    moreButton.hidden = !more;
    moreButton.disabled = false;
    if (!rows) {
      box.replaceChildren();
      return;
    }
    note.textContent = rows.length ? '' : 'No matches yet. Go play one!';
    box.replaceChildren(...rows.map((row) => el('a', { class: `lb-match lb-${row.game}`, href: `#/games/history/${encodeURIComponent(row.id)}` },
      el('div', { class: 'lb-match-art' }, art(row.game)),
      el('div', { class: 'lb-match-main' },
        el('b', { class: 'lb-match-win', text: winnersLine(row) }),
        row.summary ? el('span', { text: row.summary }) : null,
        faces(row, 32),
        el('span', { class: 'lb-small', text: [gameName(row.game), reasonText(row.reason), when(row.at)].filter(Boolean).join(' · ') })))));
  }

  const offs = [
    hub.on('hello', () => request(rows?.length ? null : asked?.before ?? null)),
    hub.on('history', (msg) => {
      // A reply for filters that have since changed is ignored.
      if (!asked || (msg.game ?? null) !== asked.game || !!msg.mine !== asked.mine || (msg.before ?? null) !== asked.before) return;
      rows = asked.before == null ? msg.rows || [] : [...(rows || []), ...(msg.rows || [])];
      more = !!msg.more;
      draw();
    }),
  ];
  if (hub.state.status === 'unavailable') note.textContent = 'Games are not switched on yet.';
  else request(null);

  return () => offs.forEach((off) => off());
}

// ---- one match

function detail(host, id) {
  let drawn = false;
  let gone = false;
  let replay = null;

  const note = el('p', { class: 'lb-empty', role: 'status' }, 'Loading…');
  const body = el('div', { class: 'lb-detail' });
  host.append(el('div', { class: 'games lb' },
    el('div', { class: 'lb-head' },
      el('a', { class: 'lb-icon', href: '#/games/history', 'aria-label': 'Back to history' }, '←'),
      el('h1', { text: 'Match' }),
      muteButton()),
    note, body));

  const request = () => {
    if (!drawn) hub.send({ t: 'history.get', id });
  };

  async function draw(row) {
    drawn = true;
    note.textContent = '';
    const details = row.details || {};
    body.replaceChildren(el('section', { class: `lb-hero lb-${row.game}` },
      art(row.game),
      el('div', {},
        el('h2', { text: winnersLine(row) }),
        row.summary ? el('p', { text: row.summary }) : null,
        optionsText(row, details) ? el('p', { class: 'lb-small', text: optionsText(row, details) }) : null,
        el('p', { class: 'lb-small', text: [gameName(row.game), reasonText(row.reason), when(row.at), row.ranked ? '' : 'unranked'].filter(Boolean).join(' · ') })),
      sticker(row.draw ? 'bro' : 'gg')),
    faces(row, 48));

    if (row.game === 'handcricket' && details.card) {
      body.append(...scorecard(row, details));
    } else if (row.game === 'chess' && details.moves) {
      const white = row.players[details.white];
      const black = row.players[details.white === 0 ? 1 : 0];
      const box = el('div', { class: 'lb-replay' });
      body.append(el('p', { class: 'lb-vs' },
        el('span', { text: `♔ ${white ? playerName(white) : 'White'}` }),
        el('b', { text: 'vs' }),
        el('span', { text: `♚ ${black ? playerName(black) : 'Black'}` })), box);
      try {
        const chess = await import('../games/chess.js');
        if (gone) return;
        replay = chess.replay(box, { moves: details.moves, white: details.white });
      } catch {
        box.textContent = 'The replay could not be loaded. Reload the page.';
      }
    } else if (Object.hasOwn(MOVE_LINES, row.game)) {
      body.append(...moveLog(row, details));
    }
  }

  const offs = [
    hub.on('hello', request),
    hub.on('history.row', (msg) => {
      if (msg.row?.id === id && !drawn) draw(msg.row);
    }),
    hub.on('error', (msg) => {
      if (msg.re === 'history.get' && !drawn) note.textContent = 'This match is not in the history.';
    }),
  ];
  if (hub.state.status === 'unavailable') note.textContent = 'Games are not switched on yet.';
  else request();

  return () => {
    gone = true;
    replay?.destroy?.();
    offs.forEach((off) => off());
  };
}

function table(caption, heads, rows) {
  return el('div', { class: 'lb-scroll' }, el('table', { class: 'lb-table' },
    el('caption', { text: caption }),
    el('thead', {}, el('tr', {}, heads.map((text) => el('th', { scope: 'col', text })))),
    el('tbody', {}, rows.map(([name, ...cells]) => el('tr', {},
      el('th', { scope: 'row', text: name }),
      cells.map((cell) => el('td', { text: String(cell) })))))));
}

function ball(entry) {
  const tone = entry.out ? 'is-out' : entry.bat === 6 ? 'is-six' : entry.bat === 4 ? 'is-four' : '';
  return el('span', { class: `lb-ball ${tone}`.trim(), text: entry.out ? 'W' : String(entry.bat) });
}

// A batter who came back has a row of their own; from the second row on the name says so.
function battingRows(batting, nameOf) {
  const times = new Map();
  return batting.map((b) => {
    const count = (times.get(b.seat) || 0) + 1;
    times.set(b.seat, count);
    const name = count > 1 ? `${nameOf(b.seat)} (${ordinal(count)} time)` : nameOf(b.seat);
    return [name, b.runs, b.balls, b.fours, b.sixes, b.out ? 'out' : 'not out'];
  });
}

function scorecard(row, details) {
  const card = details.card;
  const nameOf = (seat) => (row.players[seat] ? playerName(row.players[seat]) : `Seat ${seat + 1}`);
  const out = [];
  if (card.mvp != null) {
    out.push(el('div', { class: 'lb-mvp' },
      el('span', { class: 'lb-crown', 'aria-hidden': 'true', text: '👑' }),
      row.players[card.mvp] ? avatar(row.players[card.mvp], 56) : null,
      el('div', {}, el('b', { text: nameOf(card.mvp) }), el('span', { class: 'lb-small', text: 'Player of the match' }))));
  }
  (card.innings || []).forEach((innings, index) => {
    const balls = (details.log || []).filter((entry) => entry.innings === index + 1);
    out.push(el('section', { class: `lb-innings team-${innings.team}` },
      el('h2', {},
        el('span', { text: TEAM_NAMES[innings.team] || `Innings ${index + 1}` }),
        el('b', { text: `${innings.runs}/${innings.wickets}` }),
        el('span', { class: 'lb-small', text: `${overs(innings.balls)} ov` })),
      table('Batting', ['Batter', 'R', 'B', '4s', '6s', ''], battingRows(innings.batting || [], nameOf)),
      table('Bowling', ['Bowler', 'O', 'R', 'W'], (innings.bowling || []).map((b) => [nameOf(b.seat), overs(b.balls), b.runs, b.wickets])),
      balls.length ? el('div', { class: 'lb-balls', 'aria-label': 'Ball by ball' }, balls.map(ball)) : null,
      innings.fow?.length ? el('p', { class: 'lb-small', text: `Wickets: ${innings.fow.map((f) => `${f.score}/${f.wicket} ${nameOf(f.seat)} (${overs(f.balls)})`).join(', ')}` }) : null));
  });
  return out;
}

const COLOUR_NAMES = { r: 'Red', g: 'Green', b: 'Blue', y: 'Yellow' };
const CARD_NAMES = { skip: 'Skip', rev: 'Reverse' };

// One line of text for each log entry (formats: "Move logs" in live/CONTRACT.md).
const MOVE_LINES = {
  ludo(entry, nameOf) {
    const rolled = `${nameOf(entry.s)} rolled ${entry.d}`;
    if (entry.to === 56) return `${rolled}, brought a token home`;
    if (entry.c?.length) return `${rolled}, captured ${entry.c.map(nameOf).join(' & ')}`;
    return entry.t == null ? rolled : `${rolled}, moved a token`;
  },
  uno(entry, nameOf, round) {
    const name = nameOf(entry.s);
    if (entry.a === 'round') return `${name} won round ${round}`;
    if (entry.a === 'draw') return `${name} drew ${entry.n} ${entry.n === 1 ? 'card' : 'cards'}`;
    if (entry.a === 'pass') return `${name} passed`;
    if (entry.a !== 'play' || !entry.card) return '';
    const { c, v } = entry.card;
    if (c !== 'w') return `${name} played ${COLOUR_NAMES[c]} ${CARD_NAMES[v] || v}`;
    return `${name} played Wild${v === '+4' ? ' +4' : ''}, chose ${COLOUR_NAMES[entry.color]}`;
  },
  penfight(entry, nameOf) {
    const out = entry.out || [];
    const others = out.filter((seat) => seat !== entry.s);
    const fell = [
      others.length ? `knocked ${others.map(nameOf).join(' & ')} off the table` : '',
      out.includes(entry.s) ? 'fell off the table' : '',
    ].filter(Boolean).join(' and ');
    return `${nameOf(entry.s)} flicked at ${Math.round(entry.power * 100)}% power${fell ? `, ${fell}` : ''}`;
  },
};

function moveLog(row, details) {
  if (!details.log?.length) return [el('p', { class: 'lb-empty', text: 'No move log for this match.' })];
  const nameOf = (seat) => (row.players[seat] ? playerName(row.players[seat]) : `Seat ${seat + 1}`);
  let rounds = 0;
  const lines = details.log.map((entry) => {
    if (entry.a === 'round') rounds += 1;
    return MOVE_LINES[row.game](entry, nameOf, rounds);
  }).filter(Boolean);
  return [
    el('h2', { text: 'Moves' }),
    el('ol', { class: 'lb-moves', tabindex: '0', 'aria-label': 'Moves' },
      lines.map((text) => el('li', { text }))),
  ];
}
