// Games lobby (#/games) and one table (#/games/<id>). History lives in game-history.js.
import { hub, openTable, playerName, confirmButton } from '../live.js';
import { store } from '../store.js';
import { el } from '../util.js';
import { avatar, flyReaction, REACTIONS, sound, stamp, sticker } from '../games/fx.js';
import * as history from './game-history.js';
import { createVoice } from '../voice.js';
import { art, face, gameName, META, muteButton, TEAM_NAMES } from './game-history.js';

const LOAD = {
  handcricket: () => import('../games/handcricket.js'),
  chess: () => import('../games/chess.js'),
  ludo: () => import('../games/ludo.js'),
  uno: () => import('../games/uno.js'),
  penfight: () => import('../games/penfight.js'),
};
// Seconds per turn, only used to size the countdown ring.
const TURN_SECONDS = { handcricket: 30, chess: 180, ludo: 30, uno: 45, penfight: 45 };
const FINISHED_LINGER_MS = 60000;
const HUB_ERRORS = {
  table_limit: 'You already have a table waiting for players.',
  not_seated: 'Only players at this table can invite.',
};
const TABLE_ERRORS = {
  not_seated: 'You are not seated at this table.',
  not_your_turn: 'It is not your turn.',
  illegal: 'That move is not allowed.',
  full: 'This table is full.',
  private: 'This table is private.',
  not_host: 'Only the host can do that.',
  team_full: 'That side is full.',
  team_empty: 'Both sides need at least one player.',
  bad_message: 'That did not work. Try again.',
};

const hostUid = (host) => host?.uid ?? host;

export function mount(host, ctx) {
  const id = ctx.parts[1];
  if (id === 'history') return history.mount(host, ctx);
  if (id) return mountTable(host, id);
  return mountLobby(host, ctx);
}

// ---- lobby

function mountLobby(host, ctx) {
  const offs = [];
  const creators = [];
  let creating = false;
  let tab = 'overall';
  let rows = null;

  const notice = el('p', { class: 'lb-empty', role: 'status' });
  const retry = el('button', { type: 'button', class: 'lb-btn', onclick: () => hub.retry() }, 'Try again');
  const error = el('p', { class: 'small', role: 'alert' });

  // A row of chunky radio buttons; returns the node and a getter for the chosen number.
  function toggles(name, label, values, chosen, suffix) {
    let value = chosen;
    const buttons = values.map((v) => el('button', {
      type: 'button',
      class: 'lb-toggle',
      'aria-pressed': String(v === value),
      'aria-label': `${v} ${name}`,
      onclick: () => {
        value = v;
        buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(values[i] === v)));
        sound('pick');
      },
    }, `${v}${suffix}`));
    return {
      node: el('div', { class: 'lb-toggles', role: 'group', 'aria-label': name }, el('span', { class: 'lb-toggle-label', 'aria-hidden': 'true', text: label }), buttons),
      value: () => value,
    };
  }

  function gameCard(key) {
    const meta = META[key];
    const range = Array.from({ length: meta.max - meta.min + 1 }, (_, i) => meta.min + i);
    const seats = range.length > 1 ? toggles('players', '👥', range, meta.min, '') : null;
    const overs = key === 'handcricket' ? toggles('overs', '🏏', [1, 2, 5], 2, ' ov') : null;
    const privateBox = el('input', { type: 'checkbox' });
    const go = () => {
      error.textContent = '';
      const message = { t: 'table.new', game: key, seats: seats ? seats.value() : meta.min, private: privateBox.checked };
      if (overs) message.options = { overs: overs.value() };
      creating = hub.send(message);
      if (!creating) error.textContent = 'Not connected. Try again in a moment.';
    };
    const play = el('button', { type: 'button', class: 'lb-play', onclick: go, 'aria-label': `New ${meta.name} table` },
      art(key), el('span', { class: 'lb-game-name', text: meta.name }), el('span', { class: 'lb-go', text: 'Play ▶' }));
    creators.push(play);
    return el('div', { class: `lb-game lb-${key}` },
      play,
      el('div', { class: 'lb-options' },
        seats?.node,
        overs?.node,
        el('label', { class: 'lb-switch' }, privateBox, el('span', { text: '🔒 Private' }))));
  }

  const picker = el('div', { class: 'lb-grid' }, Object.keys(META).map(gameCard));
  const invites = el('div', { class: 'lb-tables' });
  const section = (title, ...kids) => el('section', { class: 'lb-section' }, el('h2', { text: title }), ...kids);
  const invitesSection = section('💌 You are invited', invites);
  const open = el('div', { class: 'lb-tables' });
  const playing = el('div', { class: 'lb-tables' });
  const board = el('div', { class: 'lb-ranks' });
  const tabs = el('div', { class: 'lb-chips', role: 'group', 'aria-label': 'Leaderboard' },
    [['overall', 'Overall'], ...Object.entries(META).map(([key, game]) => [key, game.name]), ['coins', '🪙 Coins']].map(([key, text]) => el('button', {
      type: 'button',
      class: 'lb-chip',
      'data-tab': key,
      'aria-pressed': String(key === tab),
      onclick: () => selectTab(key),
    }, text)));
  const content = el('div', {}, error, invitesSection, picker,
    section('🟢 Open tables', open),
    section('🔴 Live now', playing),
    section('🏆 Leaderboard', tabs, board));

  host.append(el('div', { class: 'games lb' },
    el('div', { class: 'lb-head' },
      el('h1', { text: 'Games' }),
      el('a', { class: 'lb-btn', href: '#/games/history' }, '📜 History'),
      muteButton()),
    el('div', { class: 'live-notice' }, notice, retry),
    content));

  function tableCard(table, action, extra) {
    const players = (table.players || []).filter(Boolean);
    const chairs = [];
    for (const player of players) chairs.push(face(player, 40, player.team === 0 || player.team === 1 ? `team-${player.team}` : ''));
    for (let i = players.length; i < table.seats; i += 1) chairs.push(el('span', { class: 'lb-chair', 'aria-hidden': 'true', text: '+' }));
    return el('article', { class: `lb-table-card lb-${table.game}` },
      el('div', { class: 'lb-table-top' },
        art(table.game, 'lb-mini-art'),
        el('div', {},
          el('b', { text: gameName(table.game) }),
          el('span', { class: 'lb-small', text: [`${players.length}/${table.seats}`, table.options?.overs ? `${table.options.overs} ov` : '', table.private ? '🔒' : '', table.from ? `from ${playerName(table.from)}` : ''].filter(Boolean).join(' · ') })),
        table.status === 'playing' ? el('span', { class: 'lb-live', text: 'LIVE' }) : null),
      el('div', { class: 'lb-faces' }, chairs),
      el('div', { class: 'lb-actions' }, el('a', { class: 'lb-btn', href: `#/games/${encodeURIComponent(table.id)}` }, action), extra));
  }

  function fill(box, items, emptyText, action) {
    box.replaceChildren(...(items.length ? items.map((table) => tableCard(table, action)) : [el('p', { class: 'lb-empty', text: emptyText })]));
  }

  function renderTables() {
    fill(open, hub.state.tables.filter((t) => t.status === 'waiting'), 'No open tables. Start one! 👆', 'Join');
    fill(playing, hub.state.tables.filter((t) => t.status === 'playing'), 'Nothing live. 😴', '👀 Watch');
    invitesSection.hidden = !hub.state.invites.length;
    invites.replaceChildren(...hub.state.invites.map((invite) => tableCard(invite, 'Join',
      el('button', {
        type: 'button',
        class: 'lb-icon',
        'aria-label': 'Dismiss invite',
        onclick: () => {
          hub.dismissInvite(invite.id);
          renderTables();
        },
      }, '✕'))));
  }

  function renderBoard() {
    if (!rows || !rows.length) {
      board.replaceChildren(el('p', { class: 'lb-empty', text: rows ? 'Empty throne. Claim it. 👑' : 'Loading…' }));
      return;
    }
    const me = hub.state.me?.uid;
    const name = (row) => (row.uid === me ? `${playerName(row)} (you)` : playerName(row));
    const score = (row) => (tab === 'coins' ? `🪙 ${row.coins ?? 0}` : `${row.wins ?? 0} W`);
    const rest = (row) => (tab === 'coins' ? '' : `${row.losses ?? 0} L · ${row.draws ?? 0} D · 🪙 ${row.coins ?? 0}`);
    const podium = el('ol', { class: 'lb-podium' }, rows.slice(0, 3).map((row, i) => el('li', { class: `lb-step place-${i + 1}` },
      el('span', { class: 'lb-medal', 'aria-hidden': 'true', text: ['👑', '🥈', '🥉'][i] }),
      avatar(row, i ? 48 : 64),
      el('b', { text: name(row) }),
      el('span', { class: 'lb-score', text: score(row) }),
      el('span', { class: 'lb-block', text: String(i + 1) }))));
    const list = el('ol', { class: 'lb-list', start: '4' }, rows.slice(3).map((row, i) => el('li', { class: row.uid === me ? 'is-me' : '' },
      el('span', { class: 'lb-rank', text: String(i + 4) }),
      avatar(row, 32),
      el('span', { class: 'lb-list-name' }, el('b', { text: name(row) }), el('span', { class: 'lb-small', text: rest(row) })),
      el('span', { class: 'lb-score', text: score(row) }))));
    board.replaceChildren(podium, list);
  }

  function requestBoard() {
    if (tab === 'coins') hub.send({ t: 'coins.board' });
    else hub.send({ t: 'board', game: tab === 'overall' ? null : tab });
  }

  function selectTab(key) {
    tab = key;
    rows = null;
    tabs.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tab === key)));
    renderBoard();
    requestBoard();
  }

  function onBoard(msg) {
    const wanted = tab === 'coins' ? msg.t === 'coins.board' || msg.game === 'coins' || msg.game == null : (msg.game ?? 'overall') === tab;
    if (!wanted) return;
    rows = msg.rows || [];
    renderBoard();
  }

  function renderStatus() {
    const status = hub.state.status;
    const ready = status === 'open' && !!hub.state.me;
    if (status === 'unavailable') notice.textContent = 'Games are not switched on yet.';
    else if (ready) notice.textContent = '';
    else notice.textContent = 'Connecting…';
    retry.hidden = status !== 'unavailable' || hub.disabled;
    content.hidden = !hub.state.me || status === 'unavailable';
    creators.forEach((button) => { button.disabled = !ready; });
  }

  offs.push(
    hub.on('status', renderStatus),
    hub.on('hello', () => {
      renderStatus();
      renderTables();
      requestBoard();
    }),
    hub.on('tables', renderTables),
    hub.on('invite', renderTables),
    hub.on('board', onBoard),
    hub.on('coins.board', onBoard),
    hub.on('table.new', (msg) => {
      if (!creating) return;
      creating = false;
      ctx.go(`#/games/${encodeURIComponent(msg.id)}`);
    }),
    hub.on('error', (msg) => {
      const text = HUB_ERRORS[msg.code] || (msg.re === 'table.new' ? 'The table could not be made. Try again.' : null);
      if (!text) return;
      creating = false;
      error.textContent = text;
    }));

  renderStatus();
  renderTables();
  renderBoard();
  if (hub.state.me) requestBoard();

  return {
    title: 'Games',
    unmount() {
      offs.forEach((off) => off());
    },
  };
}

// ---- one table

function mountTable(host, id) {
  const offs = [];
  let table = null;
  let renderer = null;
  let loading = false;
  let gone = false;
  let finished = false;
  let celebrated = false;
  let ticker = null;
  let lingering = null;
  let cooling = null;
  let invited = new Set();
  let controlsKey = '';
  let voiceOpen = null; // null follows who is in voice; the header button overrides it
  let lingerOver = false;
  let voiceKey = '';
  let span = { deadline: null, total: 1 };

  const title = el('h1', { text: 'Game table' });
  const icon = el('span', { class: 'lb-head-art' });
  const notice = el('p', { class: 'lb-empty', role: 'status' });
  const retry = el('button', { type: 'button', class: 'lb-btn', onclick: () => socket.retry() }, 'Try again');
  const replayLink = el('a', { class: 'lb-btn', href: `#/games/history/${encodeURIComponent(id)}`, hidden: true }, '📜 See the match');
  const error = el('p', { class: 'small', role: 'alert' });
  const banner = el('div', { class: 'lb-result', role: 'status', hidden: true });
  const turnLine = el('p', { class: 'lb-turn', role: 'status' });
  const ring = el('span', { class: 'lb-ring', hidden: true });
  ring.innerHTML = '<svg viewBox="0 0 44 44" aria-hidden="true"><circle class="lb-ring-track" cx="22" cy="22" r="19"/><circle class="lb-ring-left" cx="22" cy="22" r="19" pathLength="100"/></svg>';
  const ringLeft = ring.querySelector('.lb-ring-left');
  const ringText = el('b', {});
  ring.append(ringText);
  const watching = el('p', { class: 'lb-small' });
  const seats = el('div', { class: 'lb-seats', 'aria-label': 'Seats', role: 'group' });
  const controls = el('div', { class: 'lb-actions lb-center' });
  const boardHost = el('div', { class: 'gm-play' });
  const reactions = el('div', { class: 'lb-reactions', role: 'group', 'aria-label': 'Reactions', hidden: true },
    REACTIONS.map((reaction) => el('button', {
      type: 'button',
      class: 'lb-react',
      'aria-label': reaction.label,
      onclick: () => react(reaction.id),
    }, el('span', { class: 'lb-react-face', 'aria-hidden': 'true' }, reaction.face instanceof Node ? reaction.face.cloneNode(true) : reaction.face), el('span', { text: reaction.label }))));

  // On a phone the reactions wait behind this button, so they never cover the board.
  const reactToggle = el('button', {
    type: 'button',
    class: 'lb-icon lb-react-toggle',
    'aria-label': 'Reactions',
    'aria-expanded': 'false',
    hidden: true,
    onclick: () => openReactions(!reactions.classList.contains('is-open')),
  }, '😀');
  function openReactions(open) {
    reactions.classList.toggle('is-open', open);
    reactToggle.setAttribute('aria-expanded', String(open));
  }
  function showReactions(show) {
    reactions.hidden = !show;
    reactToggle.hidden = !show;
    if (!show) openReactions(false);
  }
  const onOutside = (event) => {
    if (!reactions.contains(event.target) && !reactToggle.contains(event.target)) openReactions(false);
  };
  const onEscape = (event) => {
    if (event.key !== 'Escape' || !reactions.classList.contains('is-open')) return;
    openReactions(false);
    reactToggle.focus();
  };
  document.addEventListener('pointerdown', onOutside);
  document.addEventListener('keydown', onEscape);

  const search = el('input', { type: 'search', class: 'input', placeholder: 'Name or registration number', 'aria-label': 'Invite a student', autocomplete: 'off' });
  const results = el('ul', { class: 'lb-found' });
  const inviteNote = el('p', { class: 'lb-small', role: 'status' });
  const invitePanel = el('section', { class: 'lb-section lb-invite', hidden: true },
    el('h2', { text: '💌 Invite' }), search, results, inviteNote);

  const copy = el('button', {
    type: 'button',
    class: 'lb-icon',
    'aria-label': 'Copy link',
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(location.href);
        copy.textContent = '✅';
        inviteNote.textContent = 'Link copied.';
      } catch {
        error.textContent = location.href;
      }
    },
  }, '🔗');

  // Voice: the microphone button in the header opens a small bar; it also shows while anyone is talking.
  const voiceBar = el('div', { class: 'lb-voice', role: 'group', 'aria-label': 'Voice', hidden: true });
  const voiceToggle = el('button', {
    type: 'button',
    class: 'lb-icon',
    'aria-label': 'Voice',
    'aria-expanded': 'false',
    onclick: () => {
      voiceOpen = voiceBar.hidden;
      renderVoice();
    },
  }, '🎙️');
  const voice = createVoice({
    send: (obj) => socket.send(obj),
    uid: () => hub.state.me?.uid,
    onChange: () => renderVoice(),
  });

  const voiceButton = (text, onclick, plain) => el('button', { type: 'button', class: plain ? 'lb-btn is-plain' : 'lb-btn', onclick }, text);

  function voiceNote() {
    if (voice.error === 'mic') return 'Allow the microphone to join voice.';
    if (voice.error === 'unsupported') return 'This device cannot use voice.';
    if (voice.error === 'full') return 'Voice is full.';
    const lost = voice.peers.filter((peer) => voice.failed.has(peer.uid)).map((peer) => playerName(peer));
    if (voice.joined && lost.length) return `Could not connect to ${lost.join(', ')}.`;
    if (voice.joined && voice.peers.length < 2) return 'Only you so far.';
    return '';
  }

  function renderVoice() {
    if (gone) return;
    const me = hub.state.me?.uid;
    const show = voiceOpen ?? (voice.joined || voice.peers.length > 0);
    voiceBar.hidden = !show;
    voiceToggle.setAttribute('aria-expanded', String(show));
    voiceToggle.classList.toggle('is-on', voice.joined);
    const note = voiceNote();
    // Rebuilt only when something other than who is talking changes, so a tap is never lost to a redraw.
    const key = JSON.stringify([voice.joined, voice.muted, voice.peers.map((peer) => [peer.uid, peer.muted, playerName(peer)]), note]);
    if (key !== voiceKey) {
      voiceKey = key;
      const actions = voice.joined
        ? [voiceButton(voice.muted ? 'Unmute' : 'Mute', () => voice.setMuted(!voice.muted)),
          voiceButton('Leave voice', () => {
            voiceOpen = null;
            voice.leave();
            if (finished && lingerOver) closeTable();
          }, true)]
        : [voiceButton('Join voice', () => {
          voiceOpen = true; // keeps a refusal message in sight
          voice.join();
        })];
      const people = voice.peers.map((peer) => el('span', { class: 'lb-voice-peer', 'data-uid': peer.uid },
        peer.uid === me ? 'You' : playerName(peer), peer.muted ? el('span', { role: 'img', 'aria-label': 'Muted', text: ' 🔇' }) : null));
      voiceBar.replaceChildren(...actions, ...people, note ? el('span', { class: 'lb-small', role: 'status', text: note }) : '');
    }
    const talking = voice.speaking;
    for (const chip of voiceBar.querySelectorAll('[data-uid]')) chip.classList.toggle('is-speaking', talking.has(chip.dataset.uid));
  }

  const stage = el('div', { class: 'lb-stage' },
    el('div', { class: 'lb-bar' }, turnLine, ring),
    seats, watching, controls, boardHost);
  const root = el('div', { class: 'games lb gm-table' },
    el('div', { class: 'lb-head' },
      el('a', { class: 'lb-icon', href: '#/games', 'aria-label': 'All games' }, '←'),
      icon, title, reactToggle, voiceToggle, copy, muteButton()),
    el('div', { class: 'live-notice' }, notice, retry, replayLink),
    voiceBar, banner, error, stage, reactions, invitePanel);
  host.append(root);

  const nameOf = (who) => playerName(typeof who === 'number' ? table?.players[who] : who);
  const isHost = () => !!hub.state.me && hostUid(table.host) === hub.state.me.uid;

  function send(obj) {
    error.textContent = '';
    if (!socket.send(obj)) error.textContent = 'Not connected. Try again in a moment.';
  }

  // The server allows one reaction per two seconds, so the bar rests for that long.
  function react(r) {
    openReactions(false);
    if (cooling || !socket.send({ t: 'react', r })) return;
    reactions.classList.add('is-cooling');
    cooling = setTimeout(() => {
      cooling = null;
      reactions.classList.remove('is-cooling');
    }, 2000);
  }

  function tick() {
    const live = table?.status === 'playing' && !!table.deadline;
    ring.hidden = !live;
    if (!live) return;
    const ms = Math.max(0, table.deadline - Date.now());
    const left = Math.ceil(ms / 1000);
    ringLeft.style.strokeDashoffset = String(100 - Math.min(100, (ms / span.total) * 100));
    ringText.textContent = left >= 60 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : String(left);
    ring.classList.toggle('is-low', left <= 10);
    ring.setAttribute('aria-label', `${left} seconds left`);
  }

  function syncTicker() {
    if (table?.deadline && table.deadline !== span.deadline) {
      const phase = table.view?.phase;
      const usual = (phase === 'toss' || phase === 'choose' ? 30 : TURN_SECONDS[table.game] || 30) * 1000;
      span = { deadline: table.deadline, total: Math.max(usual, table.deadline - Date.now()) };
    }
    const needed = table?.status === 'playing' && !!table.deadline && !document.hidden;
    if (needed && !ticker) ticker = setInterval(tick, 1000);
    if (!needed && ticker) {
      clearInterval(ticker);
      ticker = null;
    }
    tick();
  }

  function chair(seat) {
    const player = table.players[seat];
    if (!player) {
      return el('div', { class: 'lb-seat is-empty' }, el('span', { class: 'lb-chair', 'aria-hidden': 'true', text: '+' }), el('span', { class: 'lb-small', text: 'Empty' }));
    }
    const turn = table.status === 'playing' && table.turn?.includes(seat);
    const won = table.status === 'finished' && table.result?.winners?.includes(seat);
    const classes = ['lb-seat', turn && 'is-turn', won && 'is-winner', !player.online && 'is-away', table.you === seat && 'is-me'].filter(Boolean).join(' ');
    return el('div', { class: classes },
      avatar(player, 56),
      el('b', { text: table.you === seat ? 'You' : playerName(player) }),
      el('span', { class: 'lb-small', text: turn ? 'Turn' : player.online ? '● online' : '○ away' }));
  }

  function teamColumn(team, seated) {
    const max = Math.min(4, table.seats - 1);
    const members = [];
    for (let seat = 0; seat < table.seats; seat += 1) if (table.players[seat]?.team === team) members.push(seat);
    const free = table.seats - table.players.filter(Boolean).length;
    const mine = table.you == null ? null : table.players[table.you]?.team;
    const waiting = table.status === 'waiting';
    let action = null;
    if (waiting && !seated && free > 0 && members.length < max) {
      action = el('button', { type: 'button', class: 'lb-btn', onclick: () => send({ t: 'sit', team }) }, 'Join');
    } else if (waiting && seated && mine !== team && members.length < max) {
      action = el('button', { type: 'button', class: 'lb-btn', onclick: () => send({ t: 'team', team }) }, 'Switch here');
    }
    return el('div', { class: `lb-team team-${team}` },
      el('h2', { text: TEAM_NAMES[team] }),
      members.map(chair),
      waiting && free > 0 && members.length < max ? el('span', { class: 'lb-small', text: 'Room for more' }) : null,
      action);
  }

  function renderSeats() {
    // Every board shows its own players, so the seats make room for it once play starts.
    seats.hidden = table.status !== 'waiting';
    const teams = table.players.some((player) => player && (player.team === 0 || player.team === 1));
    seats.classList.toggle('is-teams', teams);
    if (teams) {
      const seated = table.you != null;
      seats.replaceChildren(teamColumn(0, seated), el('span', { class: 'lb-vs-badge', text: 'VS' }), teamColumn(1, seated));
    } else {
      seats.replaceChildren(...Array.from({ length: table.seats }, (_, seat) => chair(seat)));
    }
  }

  // Rebuilt only when the available actions change, so a pending "Confirm resign" survives state updates.
  function renderControls() {
    const seated = table.you != null;
    const waiting = table.status === 'waiting';
    const players = table.players.filter(Boolean);
    const min = META[table.game]?.min || 2;
    const teams = players.some((p) => p.team === 0 || p.team === 1);
    const wanted = {
      sit: waiting && !seated && !teams && players.length < table.seats,
      start: waiting && seated && isHost() && players.length >= min,
      lopsided: teams && !(players.some((p) => p.team === 0) && players.some((p) => p.team === 1)),
      leave: waiting && seated,
      resign: table.status === 'playing' && seated,
    };
    const key = JSON.stringify(wanted);
    if (key === controlsKey) return;
    controlsKey = key;
    controls.replaceChildren();
    if (wanted.sit) controls.append(el('button', { type: 'button', class: 'lb-btn is-big', onclick: () => send({ t: 'sit' }) }, '🪑 Sit'));
    if (wanted.start) controls.append(el('button', { type: 'button', class: 'lb-btn is-big', disabled: wanted.lopsided, onclick: () => send({ t: 'start' }) }, '🚀 Start'));
    if (wanted.start && wanted.lopsided) controls.append(el('span', { class: 'lb-small', text: 'Both sides need a player.' }));
    if (wanted.leave) controls.append(el('button', { type: 'button', class: 'lb-btn is-plain', onclick: () => send({ t: 'leave' }) }, 'Leave'));
    if (wanted.resign) controls.append(confirmButton('🏳️ Resign', 'Confirm resign', () => send({ t: 'resign' }), 'lb-btn is-plain'));
  }

  function outcome(result) {
    const winners = result.winners || [];
    if (result.draw) return { text: 'Draw!', word: 'DEAD HEAT', tone: 'gold', meme: 'bro' };
    if (table.you != null && winners.includes(table.you)) return { text: 'You won! 🎉', word: 'HUGE W', tone: 'good', meme: 'clutch' };
    const names = winners.map(nameOf).join(' & ');
    const text = names ? `${names} won` : 'Game over';
    if (table.you != null && names) return { text, word: 'BIG L', tone: 'bad', meme: 'rip' };
    return { text, word: 'GG', tone: 'gold', meme: 'gg' };
  }

  function renderResult() {
    const result = table.status === 'finished' ? table.result : null;
    banner.hidden = !result;
    if (!result || celebrated) return;
    celebrated = true;
    const end = outcome(result);
    banner.replaceChildren(
      sticker(end.meme),
      el('div', {},
        el('h2', { text: end.text }),
        result.reason ? el('p', { class: 'lb-small', text: String(result.reason).replace(/_/g, ' ') }) : null),
      el('div', { class: 'lb-actions' },
        el('a', { class: 'lb-btn', href: '#/games' }, 'Play again'),
        el('a', { class: 'lb-btn is-plain', href: `#/games/history/${encodeURIComponent(id)}` }, '📜 Match')));
    // Each board plays the win or lose sound and confetti itself; chess and ludo also stamp the result.
    if (!['chess', 'ludo'].includes(table.game)) stamp(stage, end.word, end.tone);
  }

  function renderResults() {
    const q = search.value.trim().toLowerCase();
    results.replaceChildren();
    if (q.length < 2) return;
    // People with the app open come first.
    const online = new Set(hub.state.online);
    const found = store.people
      .filter((p) => p.kind === 'student' && (p.name.toLowerCase().includes(q) || String(p.reg_no || p.id).toLowerCase().includes(q)))
      .sort((a, b) => online.has(b.id) - online.has(a.id))
      .slice(0, 8);
    if (!found.length) results.append(el('li', { class: 'lb-small', text: 'No student matches.' }));
    for (const person of found) {
      const button = el('button', {
        type: 'button',
        class: 'lb-btn',
        disabled: invited.has(person.id),
        onclick: () => {
          if (!hub.send({ t: 'invite', table: id, pid: person.id })) {
            inviteNote.textContent = 'Not connected. Try again in a moment.';
            return;
          }
          invited.add(person.id);
          button.textContent = 'Invited';
          button.disabled = true;
          inviteNote.textContent = `Invite sent to ${person.name}.`;
        },
      }, invited.has(person.id) ? 'Invited' : 'Invite');
      results.append(el('li', {},
        el('span', { class: 'lb-dot-host' }, avatar({ pid: person.id }, 36),
          online.has(person.id) ? el('span', { class: 'lb-online-dot', role: 'img', 'aria-label': 'Online', title: 'Online now' }) : null),
        el('span', { class: 'lb-list-name' }, el('b', { text: person.name }), person.reg_no ? el('span', { class: 'lb-small', text: `Reg ${person.reg_no}` }) : null),
        button));
    }
  }

  async function renderBoard() {
    if (table.status === 'waiting' || !table.view) return;
    if (renderer) {
      renderer.update(table);
      return;
    }
    if (loading || !LOAD[table.game]) return;
    loading = true;
    try {
      const module = await LOAD[table.game]();
      if (gone) return;
      renderer = module.mount(boardHost, { send: (move) => send({ t: 'move', move }), nameOf });
      renderer.update(table);
    } catch {
      error.textContent = 'The game board could not be loaded. Reload the page.';
    } finally {
      loading = false;
    }
  }

  function render() {
    if (title.textContent !== gameName(table.game)) {
      title.textContent = gameName(table.game);
      icon.replaceChildren(art(table.game, 'lb-mini-art'));
      root.classList.add(`lb-on-${table.game}`);
    }
    const current = table.turn || [];
    const mine = table.status === 'playing' && table.you != null && current.includes(table.you);
    if (table.status === 'waiting') turnLine.textContent = '⏳ Waiting for players';
    else if (table.status !== 'playing') turnLine.textContent = '🏁 Finished';
    else if (mine) turnLine.textContent = '⚡ Your turn!';
    else turnLine.textContent = `🤔 ${current.map(nameOf).join(' & ')}`;
    root.classList.toggle('is-my-turn', mine);
    const count = Number(table.spectators) || 0;
    watching.textContent = `${table.you == null ? 'You are watching · ' : ''}👀 ${count}`;
    root.classList.toggle('is-playing', table.status === 'playing');
    showReactions(true);
    renderSeats();
    renderControls();
    renderResult();
    invitePanel.hidden = table.status !== 'waiting' || (table.you == null && !isHost());
    syncTicker();
    renderBoard();
  }

  // A finished table stays open briefly for the GG reactions, then its socket is closed to save requests.
  function linger() {
    finished = true;
    lingering ||= setTimeout(() => {
      lingerOver = true;
      showReactions(false);
      // People still talking keep the table open until they leave voice.
      if (!voice.joined) closeTable();
    }, FINISHED_LINGER_MS);
  }

  function closeTable() {
    voice.leave();
    socket.close();
    voiceToggle.hidden = true;
    voiceBar.hidden = true;
  }

  function onMessage(msg) {
    if (msg.t === 'voice' || msg.t === 'voice.signal' || (msg.t === 'error' && msg.code === 'voice_full')) {
      voice.handle(msg);
    } else if (msg.t === 'state') {
      table = msg;
      error.textContent = '';
      if (table.you != null && hub.state.invites.some((invite) => invite.id === id)) hub.dismissInvite(id);
      render();
      if (table.status === 'finished') linger();
    } else if (msg.t === 'react') {
      flyReaction(stage, msg.r, playerName(msg.by));
    } else if (msg.t === 'error') {
      error.textContent = TABLE_ERRORS[msg.code] || TABLE_ERRORS.bad_message;
    }
  }

  function onStatus(status) {
    replayLink.hidden = true;
    if (status === 'open') voice.reconnected();
    else if (status === 'private' || status === 'unavailable') voice.leave();
    if (finished) {
      notice.textContent = '';
      retry.hidden = true;
      if (status !== 'open') showReactions(false);
      return;
    }
    if (status === 'open') notice.textContent = '';
    else if (status === 'private') notice.textContent = 'This table is private.';
    else if (status === 'unavailable') {
      notice.textContent = 'This table could not be opened. It may have ended, or games are not switched on yet.';
      replayLink.hidden = hub.disabled;
    } else notice.textContent = table ? 'Reconnecting…' : 'Connecting…';
    retry.hidden = status !== 'unavailable' || hub.disabled;
  }

  search.addEventListener('input', renderResults);
  renderVoice();
  const onVisible = () => syncTicker();
  document.addEventListener('visibilitychange', onVisible);
  offs.push(
    hub.on('hello', () => {
      if (table) render();
      renderResults();
    }),
    hub.on('online', () => renderResults()),
    hub.on('error', (msg) => {
      if (msg.re !== 'invite') return;
      inviteNote.textContent = HUB_ERRORS[msg.code] || 'The invite could not be sent.';
      invited = new Set();
      renderResults();
    }));

  retry.hidden = true;
  notice.textContent = 'Connecting…';
  const socket = openTable(id, onMessage, onStatus);

  return {
    title: 'Games',
    unmount() {
      gone = true;
      clearInterval(ticker);
      clearTimeout(lingering);
      clearTimeout(cooling);
      document.removeEventListener('visibilitychange', onVisible);
      document.removeEventListener('pointerdown', onOutside);
      document.removeEventListener('keydown', onEscape);
      offs.forEach((off) => off());
      voice.destroy();
      socket.close();
      renderer?.destroy();
    },
  };
}
