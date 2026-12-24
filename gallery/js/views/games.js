// Games lobby (#/games) and one table (#/games/<id>). History lives in game-history.js.
import { hub, openTable, playerName } from '../live.js';
import { store } from '../store.js';
import { el } from '../util.js';
import { avatar, flyReaction, reduced, REACTIONS, sound, stamp, sticker } from '../games/fx.js';
import * as history from './game-history.js';
import { canFullscreen, closeSheets, enterFullscreen, keepAwake, leaveFullscreen, onFullscreen, openSheet, toggleFullscreen } from '../games/shell.js';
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
const TAGLINES = {
  handcricket: 'Show fingers, score runs',
  chess: 'The long game',
  ludo: 'Race your tokens home',
  uno: 'Empty your hand first',
  penfight: 'Flick them off the desk',
};
const OVERS = [1, 2, 5, 10];
const PRESETS = [
  { name: 'Quick', overs: 2, wickets: 3 },
  { name: 'Classic', overs: 5, wickets: 5 },
  { name: 'Big match', overs: 10, wickets: 10 },
];
const TABS = [['play', 'Play'], ['live', 'Live'], ['ranks', 'Ranks']];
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
  voice_muted: 'You are muted and cannot talk.',
  bad_message: 'That did not work. Try again.',
};

const hostUid = (host) => host?.uid ?? host;

// What the lobby keeps while you are away at a table.
let lastTab = 'play';
let lastGame = 'handcricket';
const chosen = {
  handcricket: { seats: 2, overs: 2, wickets: 3, custom: false },
  chess: { seats: 2 },
  ludo: { seats: 2 },
  uno: { seats: 2, rounds: 1, stack: false },
  penfight: { seats: 2 },
};
let privateTable = false;
// True while the page before the table in the browser history is the lobby, so "back" can simply go back.
let lobbyBehind = false;
const isTableHash = () => /^#\/games\/(?!history)[^/?]+/.test(location.hash);

export function mount(host, ctx) {
  const id = ctx.parts[1];
  if (id === 'history') return history.mount(host, ctx);
  if (id) return mountTable(host, ctx, id);
  return mountLobby(host, ctx);
}

// A row of buttons where exactly one is pressed.
function segmented(label, values, value, pick, text = String) {
  const buttons = values.map((v) => el('button', {
    type: 'button',
    class: 'lb-toggle',
    'aria-pressed': String(v === value),
    'aria-label': `${v} ${label}`,
    onclick: () => {
      buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(values[i] === v)));
      sound('pick');
      pick(v);
    },
  }, text(v)));
  return el('div', { class: 'lb-toggles', role: 'group', 'aria-label': label }, buttons);
}

// A button that stays pressed or not.
function flag(text, value, pick) {
  const button = el('button', {
    type: 'button',
    class: 'lb-toggle lb-flag',
    'aria-pressed': String(value),
    onclick: () => {
      const next = button.getAttribute('aria-pressed') !== 'true';
      button.setAttribute('aria-pressed', String(next));
      sound('pick');
      pick(next);
    },
  }, text);
  return button;
}

function tableOptionsText(table) {
  const options = table.options || {};
  const rounds = options.rounds > 1 ? `first to ${options.rounds}` : '';
  return [options.overs ? `${options.overs} ov` : '', options.wickets ? `${options.wickets} wk` : '', rounds, options.stack ? 'stacking' : ''];
}

// ---- lobby

function mountLobby(host, ctx) {
  const offs = [];
  let creating = false;
  let ready = false;
  let board = 'overall';
  let rows = null;
  let settle = null;
  let tab = TABS.some(([key]) => key === ctx.query.get('tab')) ? ctx.query.get('tab') : 'play';
  let game = lastGame;

  const notice = el('p', { class: 'lb-empty', role: 'status' });
  const retry = el('button', { type: 'button', class: 'lb-btn', onclick: () => hub.retry() }, 'Try again');
  const error = el('p', { class: 'small lb-error', role: 'alert' });

  // ---- play: a swipeable row of games, the options of the one in the middle, and Play

  const keys = Object.keys(META);
  const cards = keys.map((key) => el('button', {
    type: 'button',
    class: `lb-game lb-${key}`,
    role: 'radio',
    'data-game': key,
    onclick: () => select(key, true),
  }, art(key), el('span', { class: 'lb-game-name', text: META[key].name }), el('span', { class: 'lb-game-line', text: TAGLINES[key] })));
  const deck = el('div', { class: 'lb-deck', role: 'radiogroup', 'aria-label': 'Game' }, cards);
  const dots = el('div', { class: 'lb-dots', 'aria-hidden': 'true' }, keys.map(() => el('i')));
  const optionPanels = keys.map(gameOptions);
  const options = el('div', { class: 'lb-options' }, optionPanels);
  const playButton = el('button', { type: 'button', class: 'lb-btn is-big lb-go', onclick: newTable }, 'Play ▶');
  const playBar = el('div', { class: 'lb-playbar' },
    flag('🔒 Private', privateTable, (value) => { privateTable = value; }),
    playButton);

  function handCricketPresets() {
    const mine = chosen.handcricket;
    const buttons = [...PRESETS, { name: 'Custom' }].map((preset) => el('button', {
      type: 'button',
      class: 'lb-toggle lb-preset',
      onclick: () => {
        sound('pick');
        mine.custom = !preset.overs;
        if (preset.overs) Object.assign(mine, { overs: preset.overs, wickets: preset.wickets });
        draw();
        if (mine.custom) customSheet(draw);
      },
    }, el('b', { text: preset.name }), el('span', {})));
    function draw() {
      buttons.forEach((button, i) => {
        const preset = PRESETS[i];
        const on = preset ? !mine.custom && mine.overs === preset.overs && mine.wickets === preset.wickets : mine.custom;
        button.setAttribute('aria-pressed', String(on));
        const set = preset || (mine.custom ? mine : null);
        button.lastElementChild.textContent = set ? `${set.overs} ov · ${set.wickets} wk` : 'Your own';
      });
    }
    draw();
    return el('div', { class: 'lb-toggles', role: 'group', 'aria-label': 'Match length' }, buttons);
  }

  function customSheet(changed) {
    const mine = chosen.handcricket;
    const set = (name) => (value) => {
      mine[name] = value;
      changed();
    };
    const wickets = Array.from({ length: 10 }, (_, i) => i + 1);
    const sheet = openSheet({
      title: 'Custom match',
      content: el('div', { class: 'lb-custom' },
        el('h3', { text: 'Overs' }),
        segmented('overs', OVERS, mine.overs, set('overs')),
        el('h3', { text: 'Wickets' }),
        segmented('wickets', wickets, mine.wickets, set('wickets')),
        el('button', { type: 'button', class: 'lb-btn is-big', onclick: () => sheet.close() }, 'Done')),
    });
  }

  function gameOptions(key) {
    const meta = META[key];
    const mine = chosen[key];
    const rows = [];
    if (meta.max > meta.min) {
      const range = Array.from({ length: meta.max - meta.min + 1 }, (_, i) => meta.min + i);
      rows.push(el('span', { class: 'lb-caption', 'aria-hidden': 'true', text: 'Players' }),
        segmented('players', range, mine.seats, (value) => { mine.seats = value; }));
    } else {
      rows.push(el('p', { class: 'lb-caption', text: 'Two players, one on one' }));
    }
    if (key === 'handcricket') rows.push(handCricketPresets());
    if (key === 'uno') {
      rows.push(el('div', { class: 'lb-row' },
        el('span', { class: 'lb-caption', 'aria-hidden': 'true', text: 'Round wins' }),
        segmented('round wins to take the game', [1, 2, 3], mine.rounds, (value) => { mine.rounds = value; }),
        flag('Stacking', mine.stack, (value) => { mine.stack = value; })));
    }
    return el('div', { class: 'lb-option-set', 'data-game': key, hidden: true }, rows);
  }

  function newTable() {
    error.textContent = '';
    const mine = chosen[game];
    const message = { t: 'table.new', game, seats: mine.seats, private: privateTable };
    if (game === 'handcricket') message.options = { overs: mine.overs, wickets: mine.wickets };
    if (game === 'uno') message.options = { stack: mine.stack, rounds: mine.rounds };
    enterFullscreen();
    creating = hub.send(message);
    if (!creating) error.textContent = 'Not connected. Try again in a moment.';
  }

  function centre(smooth) {
    const card = cards[keys.indexOf(game)];
    deck.scrollTo({ left: card.offsetLeft - (deck.clientWidth - card.offsetWidth) / 2, behavior: smooth && !reduced() ? 'smooth' : 'auto' });
  }

  function select(key, scroll) {
    game = lastGame = key;
    error.textContent = '';
    cards.forEach((card, i) => {
      card.setAttribute('aria-checked', String(keys[i] === key));
      card.tabIndex = keys[i] === key ? 0 : -1;
      optionPanels[i].hidden = keys[i] !== key;
      dots.children[i].classList.toggle('is-on', keys[i] === key);
    });
    if (scroll) centre(true);
  }

  // After a swipe the card nearest the middle is the chosen one.
  deck.addEventListener('scroll', () => {
    clearTimeout(settle);
    settle = setTimeout(() => {
      if (!deck.clientWidth) return;
      const middle = deck.scrollLeft + deck.clientWidth / 2;
      const distance = (card) => Math.abs(card.offsetLeft + card.offsetWidth / 2 - middle);
      const nearest = cards.reduce((best, card) => (distance(card) < distance(best) ? card : best));
      if (nearest.dataset.game !== game) select(nearest.dataset.game, false);
    }, 120);
  }, { passive: true });
  deck.addEventListener('keydown', (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    select(keys[(keys.indexOf(game) + step + keys.length) % keys.length], true);
    cards[keys.indexOf(game)].focus({ preventScroll: true });
  });
  // The first layout and every rotation put the chosen card back in the middle.
  const resize = new ResizeObserver(() => {
    if (deck.clientWidth) centre(false);
  });
  resize.observe(deck);

  // ---- live: invites, tables and who is around

  const tables = el('div', { class: 'lb-scrollbox' });

  function tableCard(table, action, extra) {
    const players = (table.players || []).filter(Boolean);
    const chairs = [];
    for (const player of players) chairs.push(face(player, 40, player.team === 0 || player.team === 1 ? `team-${player.team}` : ''));
    for (let i = players.length; i < table.seats; i += 1) chairs.push(el('span', { class: 'lb-chair', 'aria-hidden': 'true', text: '+' }));
    const facts = [`${players.length}/${table.seats}`, ...tableOptionsText(table), table.private ? '🔒' : '', table.from ? `from ${playerName(table.from)}` : ''];
    return el('article', { class: `lb-table-card lb-${table.game}` },
      el('div', { class: 'lb-table-top' },
        art(table.game, 'lb-mini-art'),
        el('div', {},
          el('b', { text: gameName(table.game) }),
          el('span', { class: 'lb-small', text: facts.filter(Boolean).join(' · ') })),
        table.status === 'playing' ? el('span', { class: 'lb-live', text: 'LIVE' }) : null),
      el('div', { class: 'lb-faces' }, chairs),
      el('div', { class: 'lb-actions' },
        el('a', { class: 'lb-btn', href: `#/games/${encodeURIComponent(table.id)}`, onclick: action === 'Join' ? enterFullscreen : null }, action),
        extra));
  }

  function group(title, items, emptyText) {
    return el('section', { class: 'lb-group' },
      el('h2', { text: title }),
      items.length ? el('div', { class: 'lb-tables' }, items) : el('p', { class: 'lb-empty', text: emptyText }));
  }

  function renderTables() {
    const dismiss = (invite) => el('button', {
      type: 'button',
      class: 'lb-icon',
      'aria-label': 'Dismiss invite',
      onclick: () => {
        hub.dismissInvite(invite.id);
        renderTables();
      },
    }, '✕');
    const invites = hub.state.invites.map((invite) => tableCard(invite, 'Join', dismiss(invite)));
    const byStatus = (status, action) => hub.state.tables.filter((t) => t.status === status).map((t) => tableCard(t, action));
    const me = hub.state.me?.pid;
    const online = hub.state.online.filter((pid) => pid !== me).map((pid) => face({ pid }, 40));
    tables.replaceChildren(...[
      invites.length ? group('💌 You are invited', invites, '') : null,
      group('🟢 Open tables', byStatus('waiting', 'Join'), 'No open tables. Start one in Play.'),
      group('🔴 Live now', byStatus('playing', '👀 Watch'), 'Nothing live.'),
      el('section', { class: 'lb-group' },
        el('h2', { text: '🙋 Online now' }),
        online.length ? el('div', { class: 'lb-faces' }, online) : el('p', { class: 'lb-empty', text: 'Nobody else right now.' })),
    ].filter(Boolean));
    inviteCount.textContent = invites.length || '';
  }

  // ---- ranks

  const coins = el('b', { class: 'lb-coins' });
  const ranks = el('div', { class: 'lb-scrollbox lb-ranks' });
  const chips = el('div', { class: 'lb-chips', role: 'group', 'aria-label': 'Leaderboard' },
    [['overall', 'Overall'], ['coins', '🪙 Coins'], ...Object.entries(META).map(([key, meta]) => [key, meta.name])].map(([key, text]) => el('button', {
      type: 'button',
      class: 'lb-chip',
      'data-board': key,
      'aria-pressed': String(key === board),
      onclick: () => selectBoard(key),
    }, text)));

  function renderBoard() {
    if (!rows || !rows.length) {
      ranks.replaceChildren(el('p', { class: 'lb-empty', text: rows ? 'Empty throne. Claim it. 👑' : 'Loading…' }));
      return;
    }
    const me = hub.state.me?.uid;
    const name = (row) => (row.uid === me ? `${playerName(row)} (you)` : playerName(row));
    const score = (row) => (board === 'coins' ? `🪙 ${row.coins ?? 0}` : `${row.wins ?? 0} W`);
    const rest = (row) => (board === 'coins' ? '' : `${row.losses ?? 0} L · ${row.draws ?? 0} D · 🪙 ${row.coins ?? 0}`);
    const podium = el('ol', { class: 'lb-podium' }, rows.slice(0, 3).map((row, i) => el('li', { class: `lb-step place-${i + 1}` },
      el('span', { class: 'lb-medal', 'aria-hidden': 'true', text: ['👑', '🥈', '🥉'][i] }),
      avatar(row, i ? 40 : 48),
      el('b', { text: name(row) }),
      el('span', { class: 'lb-score', text: score(row) }),
      el('span', { class: 'lb-block', text: String(i + 1) }))));
    const list = el('ol', { class: 'lb-list', start: '4' }, rows.slice(3).map((row, i) => el('li', { class: row.uid === me ? 'is-me' : '' },
      el('span', { class: 'lb-rank', text: String(i + 4) }),
      avatar(row, 32),
      el('span', { class: 'lb-list-name' }, el('b', { text: name(row) }), el('span', { class: 'lb-small', text: rest(row) })),
      el('span', { class: 'lb-score', text: score(row) }))));
    ranks.replaceChildren(podium, list);
  }

  function renderCoins() {
    coins.textContent = `🪙 ${hub.state.me?.coins ?? 0} coins`;
  }

  function requestBoard() {
    if (board === 'coins') hub.send({ t: 'coins.board' });
    else hub.send({ t: 'board', game: board === 'overall' ? null : board });
  }

  function selectBoard(key) {
    board = key;
    rows = null;
    chips.querySelectorAll('[data-board]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.board === key)));
    renderBoard();
    requestBoard();
  }

  function onBoard(msg) {
    const wanted = board === 'coins' ? msg.t === 'coins.board' || msg.game === 'coins' || msg.game == null : (msg.game ?? 'overall') === board;
    if (!wanted) return;
    rows = msg.rows || [];
    renderBoard();
  }

  // ---- tabs

  const inviteCount = el('span', { class: 'lb-badge' });
  const panelContent = {
    play: [deck, dots, options, error, playBar],
    live: [tables],
    ranks: [
      el('div', { class: 'lb-wallet' }, coins, el('a', { class: 'lb-btn is-plain', href: '#/games/history' }, '📜 History')),
      chips,
      ranks,
    ],
  };
  const panels = TABS.map(([key]) => el('div', { class: `lb-panel lb-panel-${key}`, id: `lb-panel-${key}`, role: 'tabpanel', 'aria-labelledby': `lb-tab-${key}` }, panelContent[key]));
  const tabButtons = TABS.map(([key, text]) => el('button', {
    type: 'button',
    class: 'lb-tab',
    role: 'tab',
    id: `lb-tab-${key}`,
    'aria-controls': `lb-panel-${key}`,
    onclick: () => selectTab(key),
  }, text, key === 'live' ? inviteCount : null));
  const tabList = el('div', { class: 'lb-tabs', role: 'tablist', 'aria-label': 'Games' }, tabButtons);
  tabList.addEventListener('keydown', (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    const next = (TABS.findIndex(([key]) => key === tab) + step + TABS.length) % TABS.length;
    selectTab(TABS[next][0]);
    tabButtons[next].focus();
  });

  // The tab is part of the address, so coming back from a table or from history lands on it again.
  function selectTab(key) {
    tab = lastTab = key;
    TABS.forEach(([name], i) => {
      tabButtons[i].setAttribute('aria-selected', String(name === key));
      tabButtons[i].tabIndex = name === key ? 0 : -1;
      panels[i].hidden = name !== key;
    });
    ctx.setHash(key === 'play' ? '#/games' : `#/games?tab=${key}`, true);
  }

  const content = el('div', { class: 'lb-panels' }, panels);
  host.append(el('div', { class: 'games lb gm-lobby' },
    el('h1', { class: 'sr-only', text: 'Games' }),
    el('div', { class: 'lb-top' }, tabList, muteButton()),
    el('div', { class: 'live-notice' }, notice, retry),
    content));

  function renderStatus() {
    const status = hub.state.status;
    ready = status === 'open' && !!hub.state.me;
    if (status === 'unavailable') notice.textContent = 'Games are not switched on yet.';
    else if (ready) notice.textContent = '';
    else notice.textContent = 'Connecting…';
    retry.hidden = status !== 'unavailable' || hub.disabled;
    content.hidden = !hub.state.me || status === 'unavailable';
    tabList.hidden = content.hidden;
    playButton.disabled = !ready;
  }

  offs.push(
    hub.on('status', renderStatus),
    hub.on('hello', () => {
      renderStatus();
      renderTables();
      renderCoins();
      requestBoard();
    }),
    hub.on('tables', renderTables),
    hub.on('invite', renderTables),
    hub.on('online', renderTables),
    hub.on('coins', renderCoins),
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
      leaveFullscreen();
    }));

  select(game, false);
  selectTab(tab);
  renderStatus();
  renderTables();
  renderCoins();
  renderBoard();
  if (hub.state.me) requestBoard();

  return {
    title: 'Games',
    unmount() {
      offs.forEach((off) => off());
      clearTimeout(settle);
      resize.disconnect();
      closeSheets();
      lobbyBehind = isTableHash();
    },
  };
}

// ---- voice at a table: the list of who is talking and the buttons, shown in a sheet

function tableVoice({ send, onChange }) {
  let gone = false;
  let drawn = null;
  const panel = el('div', { class: 'lb-voice', role: 'group', 'aria-label': 'Voice' });
  const voice = createVoice({ send, uid: () => hub.state.me?.uid, onChange: () => render() });
  const button = (text, onclick, plain) => el('button', { type: 'button', class: plain ? 'lb-btn is-plain' : 'lb-btn', onclick }, text);

  function note() {
    if (voice.error === 'mic') return 'Allow the microphone to join voice.';
    if (voice.error === 'unsupported') return 'This device cannot use voice.';
    if (voice.error === 'full') return 'Voice is full.';
    const lost = voice.peers.filter((peer) => voice.failed.has(peer.uid)).map((peer) => playerName(peer));
    if (voice.joined && lost.length) return `Could not connect to ${lost.join(', ')}.`;
    if (voice.joined && voice.peers.length < 2) return 'Only you so far.';
    return '';
  }

  function render() {
    if (gone) return;
    const me = hub.state.me?.uid;
    const text = note();
    // Rebuilt only when something other than who is talking changes, so a tap is never lost to a redraw.
    const key = JSON.stringify([voice.joined, voice.muted, voice.peers.map((peer) => [peer.uid, peer.muted, playerName(peer)]), text]);
    if (key !== drawn) {
      drawn = key;
      const actions = voice.joined
        ? [button(voice.muted ? 'Unmute' : 'Mute', () => voice.setMuted(!voice.muted)), button('Leave voice', () => voice.leave(), true)]
        : [button('Join voice', () => voice.join())];
      const people = voice.peers.map((peer) => el('span', { class: 'lb-voice-peer', 'data-uid': peer.uid },
        peer.uid === me ? 'You' : playerName(peer), peer.muted ? el('span', { role: 'img', 'aria-label': 'Muted', text: ' 🔇' }) : null));
      panel.replaceChildren(...actions, ...people, text ? el('span', { class: 'lb-small', role: 'status', text }) : '');
      onChange();
    }
    const talking = voice.speaking;
    for (const chip of panel.querySelectorAll('[data-uid]')) chip.classList.toggle('is-speaking', talking.has(chip.dataset.uid));
  }

  return {
    panel,
    render,
    get joined() { return voice.joined; },
    get count() { return voice.peers.length; },
    handle: (msg) => voice.handle(msg),
    reconnected: () => voice.reconnected(),
    leave: () => voice.leave(),
    destroy() {
      gone = true;
      voice.destroy();
    },
  };
}

// ---- one table: top bar, turn strip, the board filling what is left, and the thumb row

function mountTable(host, ctx, id) {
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
  let lingerOver = false;
  let closed = false;
  let reactionsOn = true;
  let confirming = false;
  let invited = new Set();
  let controlsKey = '';
  let resultKey = '';
  let span = { deadline: null, total: 1 };
  const openPanels = new Map(); // title -> sheet

  const title = el('h1', { text: 'Game table' });
  const icon = el('span', { class: 'lb-head-art' });
  const notice = el('p', { class: 'lb-empty', role: 'status' });
  const retry = el('button', { type: 'button', class: 'lb-btn', onclick: () => socket.retry() }, 'Try again');
  const replayLink = el('a', { class: 'lb-btn', href: `#/games/history/${encodeURIComponent(id)}`, hidden: true }, '📜 See the match');
  const error = el('p', { class: 'small', role: 'alert' });
  const turnLine = el('p', { class: 'lb-turn', role: 'status' });
  const ring = el('span', { class: 'lb-ring', hidden: true });
  ring.innerHTML = '<svg viewBox="0 0 44 44" aria-hidden="true"><circle class="lb-ring-track" cx="22" cy="22" r="19"/><circle class="lb-ring-left" cx="22" cy="22" r="19" pathLength="100"/></svg>';
  const ringLeft = ring.querySelector('.lb-ring-left');
  const ringText = el('b', {});
  ring.append(ringText);
  const strip = el('div', { class: 'lb-bar', hidden: true }, turnLine, ring);
  const seats = el('div', { class: 'lb-seats', 'aria-label': 'Seats', role: 'group', hidden: true });
  const boardHost = el('div', { class: 'gm-play' });
  const stage = el('div', { class: 'lb-stage' }, seats, boardHost,
    el('div', { class: 'gm-notes' }, el('div', { class: 'live-notice' }, notice, retry, replayLink), error));
  const banner = el('div', { class: 'lb-result', role: 'status', hidden: true });
  const controls = el('div', { class: 'lb-actions lb-center' });
  const thumb = el('div', { class: 'gm-thumb' }, banner, controls);

  // ---- sheets

  function showSheet(name, content, onClose) {
    openPanels.get(name)?.close();
    const sheet = openSheet({
      title: name,
      content,
      onClose: () => {
        openPanels.delete(name);
        onClose?.();
      },
    });
    openPanels.set(name, sheet);
  }

  // A button that sits in the top bar while there is room, and as a row in the "more" sheet after that.
  function tool(glyph, label, run) {
    const mark = el('span', { class: 'lb-tool-glyph', 'aria-hidden': 'true', text: glyph });
    const name = el('span', { class: 'lb-tool-label', text: label });
    const count = el('span', { class: 'lb-badge' });
    const button = el('button', {
      type: 'button',
      class: 'lb-icon',
      'aria-label': label,
      onclick: () => {
        openPanels.get('More')?.close();
        item.run();
      },
    }, mark, name, count);
    const item = {
      button,
      run,
      set(next) {
        if (next.glyph !== undefined) mark.textContent = next.glyph;
        if (next.label !== undefined) name.textContent = next.label;
        if (next.badge !== undefined) count.textContent = next.badge || '';
        button.setAttribute('aria-label', count.textContent ? `${name.textContent}, ${count.textContent}` : name.textContent);
      },
    };
    return item;
  }

  const boardTools = new Map(); // what the board asked for through ui.sheet
  const reactions = el('div', { class: 'lb-reactions', role: 'group', 'aria-label': 'Reactions' },
    REACTIONS.map((reaction) => el('button', {
      type: 'button',
      class: 'lb-react',
      'aria-label': reaction.label,
      onclick: () => react(reaction.id),
    }, el('span', { class: 'lb-react-face', 'aria-hidden': 'true' }, reaction.face instanceof Node ? reaction.face.cloneNode(true) : reaction.face), el('span', { text: reaction.label }))));
  const reactTool = tool('😀', 'Reactions', () => showSheet('Reactions', reactions));
  const voice = tableVoice({ send: (obj) => socket.send(obj), onChange: () => {
    drawVoiceTool();
    closeWhenIdle();
  } });
  const voiceTool = tool('🎙️', 'Voice', () => showSheet('Voice', voice.panel));
  const fullTool = tool('⛶', 'Full screen', toggleFullscreen);
  const moreTool = tool('⋯', 'More', () => {
    confirming = false;
    renderMore();
    showSheet('More', more);
  });

  const tools = el('div', { class: 'gm-tools' });
  const overflow = el('div', { class: 'gm-rows' });
  const watching = el('p', { class: 'lb-small' });
  const resignBox = el('div', { class: 'lb-actions' });
  const linkNote = el('p', { class: 'lb-small', role: 'status' });
  const copy = el('button', { type: 'button', class: 'lb-btn is-plain', onclick: () => copyLink(linkNote) }, '🔗 Copy link');
  const matchLink = el('a', { class: 'lb-btn is-plain', href: `#/games/history/${encodeURIComponent(id)}`, hidden: true }, '📜 See the match');
  const more = el('div', { class: 'gm-more' },
    overflow, watching,
    el('div', { class: 'lb-actions' }, copy, matchLink, el('a', { class: 'lb-btn is-plain', href: '#/games/history' }, 'All matches'), muteButton()),
    linkNote, resignBox);

  async function copyLink(note) {
    try {
      await navigator.clipboard.writeText(location.href);
      note.textContent = 'Link copied.';
    } catch {
      note.textContent = location.href;
    }
  }

  const wide = matchMedia('(min-width: 400px)');
  let toolsKey = '';
  function layoutTools() {
    const items = [...boardTools.values()].map((entry) => entry.item);
    if (reactionsOn) items.push(reactTool);
    if (!closed) items.push(voiceTool);
    if (canFullscreen) items.push(fullTool);
    const room = wide.matches ? 4 : 3;
    const key = `${room}:${items.map((item) => item.button.getAttribute('aria-label').split(',')[0]).join()}`;
    if (key === toolsKey) return;
    toolsKey = key;
    tools.replaceChildren(...items.slice(0, room).map((item) => item.button), moreTool.button);
    overflow.replaceChildren(...items.slice(room).map((item) => item.button));
  }

  function drawVoiceTool() {
    voiceTool.button.classList.toggle('is-on', voice.joined);
    voiceTool.set({ badge: voice.count });
  }

  // For the board renderer: extra sheets and their badges.
  const ui = {
    sheet(name, { icon: glyph, label, content }) {
      let entry = boardTools.get(name);
      if (!entry) {
        entry = { item: tool(glyph, label, () => showSheet(entry.label, entry.content)) };
        boardTools.set(name, entry);
      }
      if (entry.content && entry.content !== content && openPanels.has(entry.label)) entry.content.replaceWith(content);
      entry.label = label;
      entry.content = content;
      entry.item.set({ glyph, label });
      layoutTools();
    },
    badge(name, text) {
      boardTools.get(name)?.item.set({ badge: text });
    },
  };

  const search = el('input', { type: 'search', class: 'input', placeholder: 'Name or registration number', 'aria-label': 'Invite a student', autocomplete: 'off' });
  const results = el('ul', { class: 'lb-found' });
  const inviteNote = el('p', { class: 'lb-small', role: 'status' });
  const invitePanel = el('div', { class: 'lb-invite' },
    el('button', { type: 'button', class: 'lb-btn is-plain', onclick: () => copyLink(inviteNote) }, '🔗 Copy link'),
    search, inviteNote, results);

  const back = el('a', {
    class: 'lb-icon',
    href: lastTab === 'play' ? '#/games' : `#/games?tab=${lastTab}`,
    'aria-label': 'Back to games',
    onclick: (event) => {
      if (!lobbyBehind) return;
      event.preventDefault();
      window.history.back();
    },
  }, '←');
  const root = el('div', { class: 'games lb gm-table' },
    el('div', { class: 'lb-head' }, back, icon, title, tools),
    strip, stage, thumb);
  host.append(root);

  const nameOf = (who) => playerName(typeof who === 'number' ? table?.players[who] : who);
  const isHost = () => !!hub.state.me && hostUid(table.host) === hub.state.me.uid;

  function send(obj) {
    error.textContent = '';
    if (!socket.send(obj)) error.textContent = 'Not connected. Try again in a moment.';
  }

  // The server allows one reaction per two seconds, so the buttons rest for that long.
  function react(r) {
    openPanels.get('Reactions')?.close();
    if (cooling || !socket.send({ t: 'react', r })) return;
    reactions.classList.add('is-cooling');
    cooling = setTimeout(() => {
      cooling = null;
      reactions.classList.remove('is-cooling');
    }, 2000);
  }

  function showReactions(show) {
    reactionsOn = show;
    if (!show) openPanels.get('Reactions')?.close();
    layoutTools();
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
    const classes = ['lb-seat', !player.online && 'is-away', table.you === seat && 'is-me'].filter(Boolean).join(' ');
    return el('div', { class: classes },
      avatar(player, 36),
      el('span', { class: 'lb-seat-text' },
        el('b', { text: table.you === seat ? 'You' : playerName(player) }),
        el('span', { class: 'lb-small', text: player.online ? '● online' : '○ away' })));
  }

  function teamColumn(team, seated) {
    const max = Math.min(4, table.seats - 1);
    const members = [];
    for (let seat = 0; seat < table.seats; seat += 1) if (table.players[seat]?.team === team) members.push(seat);
    const free = table.seats - table.players.filter(Boolean).length;
    const mine = table.you == null ? null : table.players[table.you]?.team;
    let action = null;
    if (!seated && free > 0 && members.length < max) {
      action = el('button', {
        type: 'button',
        class: 'lb-btn',
        onclick: () => {
          enterFullscreen();
          send({ t: 'sit', team });
        },
      }, 'Join');
    } else if (seated && mine !== team && members.length < max) {
      action = el('button', { type: 'button', class: 'lb-btn', onclick: () => send({ t: 'team', team }) }, 'Switch here');
    }
    return el('div', { class: `lb-team team-${team}` },
      el('h2', { text: TEAM_NAMES[team] }),
      members.map(chair),
      free > 0 && members.length < max ? el('span', { class: 'lb-small', text: 'Room for more' }) : null,
      action);
  }

  // Every board shows its own players, so the seats are only for the waiting room.
  function renderSeats() {
    const waiting = table.status === 'waiting';
    seats.hidden = !waiting;
    boardHost.hidden = waiting;
    if (!waiting) return;
    const teams = table.players.some((player) => player && (player.team === 0 || player.team === 1));
    seats.classList.toggle('is-teams', teams);
    if (teams) {
      const seated = table.you != null;
      seats.replaceChildren(teamColumn(0, seated), el('span', { class: 'lb-vs-badge', text: 'VS' }), teamColumn(1, seated));
    } else {
      seats.replaceChildren(...Array.from({ length: table.seats }, (_, seat) => chair(seat)));
    }
  }

  // Rebuilt only when the available actions change, so focus stays put across state updates.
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
      invite: waiting && (seated || isHost()),
    };
    const key = JSON.stringify(wanted);
    if (key === controlsKey) return;
    controlsKey = key;
    const button = (text, message, cls = 'lb-btn is-big', disabled = false) => el('button', {
      type: 'button',
      class: cls,
      disabled,
      onclick: () => {
        if (message.t !== 'leave') enterFullscreen();
        send(message);
      },
    }, text);
    controls.replaceChildren(...[
      wanted.sit ? button('🪑 Sit', { t: 'sit' }) : null,
      wanted.start ? button('🚀 Start', { t: 'start' }, 'lb-btn is-big', wanted.lopsided) : null,
      wanted.invite ? el('button', { type: 'button', class: 'lb-btn', onclick: () => showSheet('Invite', invitePanel) }, '💌 Invite') : null,
      wanted.leave ? button('Leave', { t: 'leave' }, 'lb-btn is-plain') : null,
      wanted.start && wanted.lopsided ? el('span', { class: 'lb-small', text: 'Both sides need a player.' }) : null,
    ].filter(Boolean));
    if (!wanted.invite) openPanels.get('Invite')?.close();
  }

  // Resigning asks once more, inside the sheet.
  function renderMore() {
    const count = Number(table?.spectators) || 0;
    watching.textContent = `${table?.you == null ? 'You are watching. ' : ''}👀 ${count} watching`;
    matchLink.hidden = table?.status !== 'finished';
    const canResign = table?.status === 'playing' && table.you != null;
    if (!canResign) confirming = false;
    const key = `${canResign}${confirming}`;
    if (resignBox.dataset.key === key) return;
    resignBox.dataset.key = key;
    const ask = (value) => () => {
      confirming = value;
      renderMore();
      resignBox.querySelector('button')?.focus();
    };
    if (!canResign) {
      resignBox.replaceChildren();
    } else if (!confirming) {
      resignBox.replaceChildren(el('button', { type: 'button', class: 'lb-btn is-plain', onclick: ask(true) }, '🏳️ Resign'));
    } else {
      resignBox.replaceChildren(
        el('p', { text: 'Resign this game?' }),
        el('button', { type: 'button', class: 'lb-btn is-plain', onclick: ask(false) }, 'Keep playing'),
        el('button', {
          type: 'button',
          class: 'lb-btn',
          onclick: () => {
            send({ t: 'resign' });
            openPanels.get('More')?.close();
          },
        }, 'Yes, resign'));
    }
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

  // Someone has asked for a rematch and it can still happen: somebody here has yet to answer, or two or more
  // have said yes and the new table is on its way.
  function voteOpen() {
    const votes = table?.rematch ?? [];
    if (!votes.length) return false;
    const here = table.players.map((player, seat) => (player?.online ? seat : null)).filter((seat) => seat !== null);
    return here.some((seat) => !votes.includes(seat)) || here.filter((seat) => votes.includes(seat)).length > 1;
  }

  function renderResult() {
    const result = table.status === 'finished' ? table.result : null;
    banner.hidden = !result;
    if (!result) return;
    const votes = table.rematch ?? [];
    const voted = table.you != null && votes.includes(table.you);
    const canVote = table.you != null && !closed;
    const names = votes.map((seat) => (seat === table.you ? 'You' : nameOf(seat)));
    const key = JSON.stringify([canVote, voted, names]);
    const end = outcome(result);
    if (key !== resultKey) {
      resultKey = key;
      banner.replaceChildren(
        sticker(end.meme),
        el('div', { class: 'lb-result-text' },
          el('h2', { text: end.text }),
          result.reason ? el('p', { class: 'lb-small', text: String(result.reason).replace(/_/g, ' ') }) : null),
        names.length ? el('p', { class: 'lb-voters', text: `Wants a rematch: ${names.join(', ')}` }) : '',
        el('div', { class: 'lb-actions lb-center' },
          canVote ? el('button', {
            type: 'button',
            class: 'lb-btn is-big',
            disabled: voted,
            onclick: () => {
              enterFullscreen();
              send({ t: 'rematch' });
            },
          }, voted ? 'Waiting…' : '🔁 Rematch') : '',
          el('a', { class: 'lb-btn is-plain', href: '#/games' }, 'Lobby')));
    }
    if (celebrated) return;
    celebrated = true;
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
      renderer = module.mount(boardHost, { send: (move) => send({ t: 'move', move }), nameOf, ui });
      renderer.update(table);
    } catch {
      error.textContent = 'The game board could not be loaded. Reload the page.';
    } finally {
      loading = false;
    }
  }

  function turnText(mine) {
    const current = table.turn || [];
    if (table.status === 'waiting') return `⏳ Waiting for players · ${table.players.filter(Boolean).length}/${table.seats}`;
    if (mine) return '⚡ Your turn!';
    const names = `🤔 ${current.map(nameOf).join(' & ')}`;
    return table.you == null ? `Watching · ${names}` : names;
  }

  function render() {
    if (title.textContent !== gameName(table.game)) {
      title.textContent = gameName(table.game);
      icon.replaceChildren(art(table.game, 'lb-mini-art'));
      root.classList.add(`lb-on-${table.game}`);
    }
    const mine = table.status === 'playing' && table.you != null && (table.turn || []).includes(table.you);
    // The result takes the strip's place once the game is over.
    strip.hidden = table.status === 'finished';
    if (!strip.hidden) turnLine.textContent = turnText(mine);
    root.classList.toggle('is-my-turn', mine);
    root.classList.toggle('is-playing', table.status === 'playing');
    keepAwake(table.status !== 'finished');
    renderSeats();
    renderControls();
    renderResult();
    renderMore();
    syncTicker();
    renderBoard();
  }

  // A finished table stays open briefly for the GG reactions, then its socket is closed to save requests.
  // People still talking, or a rematch still being decided, keep it open.
  function closeWhenIdle() {
    if (lingerOver && !closed && !voice.joined && !voteOpen()) closeTable();
  }

  function linger() {
    finished = true;
    lingering ||= setTimeout(() => {
      lingerOver = true;
      if (!voteOpen()) showReactions(false);
      closeWhenIdle();
    }, FINISHED_LINGER_MS);
  }

  function closeTable() {
    closed = true;
    voice.leave();
    socket.close();
    openPanels.get('Voice')?.close();
    showReactions(false);
    renderResult();
  }

  function onMessage(msg) {
    if (msg.t === 'voice' || msg.t === 'voice.signal' || (msg.t === 'error' && msg.code === 'voice_full')) {
      voice.handle(msg);
      closeWhenIdle();
    } else if (msg.t === 'state') {
      table = msg;
      error.textContent = '';
      if (table.you != null && hub.state.invites.some((invite) => invite.id === id)) hub.dismissInvite(id);
      render();
      if (table.status === 'finished') {
        linger();
        closeWhenIdle();
      }
    } else if (msg.t === 'rematch') {
      ctx.go(`#/games/${encodeURIComponent(msg.id)}`, true);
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
  voice.render();
  layoutTools();
  wide.addEventListener('change', layoutTools);
  offs.push(onFullscreen((on) => {
    fullTool.set({ label: on ? 'Leave full screen' : 'Full screen' });
    layoutTools();
  }));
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
      wide.removeEventListener('change', layoutTools);
      offs.forEach((off) => off());
      voice.destroy();
      socket.close();
      renderer?.destroy();
      closeSheets();
      keepAwake(false);
      // A rematch goes straight to the next table and stays full screen.
      if (!isTableHash()) {
        lobbyBehind = false;
        leaveFullscreen();
      }
    },
  };
}
