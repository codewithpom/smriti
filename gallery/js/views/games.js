// Games lobby (#/games) and one table (#/games/<id>). History lives in game-history.js.
import { hub, openTable, playerName } from '../live.js';
import { store } from '../store.js';
import { el } from '../util.js';
import { avatar, buzz, duck, flyReaction, quiet, reduced, REACTIONS, setVersusNote, sound, sticker } from '../games/fx.js';
import { rankRivals, rivalLine } from '../games/rivals.js';
import { captionFor } from '../games/captions.js';
import * as history from './game-history.js';
import { canFullscreen, closeSheets, enterFullscreen, keepAwake, leaveFullscreen, onFullscreen, openSheet, toggleFullscreen } from '../games/shell.js';
import { openVoice } from '../voice.js';
import { inLounge, joinLounge, lounge, loungeCard, voiceControls } from '../voice-lounge.js';
import { onlineList } from '../online-list.js';
import { leaveMusicForTable } from '../music.js';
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
// The least the result panel waits, so it never tells the end before the board has shown the last move.
const END_DELAY_MS = { handcricket: 2800, chess: 1200, ludo: 1800, uno: 1200, penfight: 1500 };
const STILL_END_DELAY_MS = { handcricket: 900, chess: 400, ludo: 500, uno: 400, penfight: 500 };
// After that it also waits while the board is marked `.is-revealing`, up to this long.
const REVEAL_LIMIT_MS = 8000;
const REVEAL_CHECK_MS = 200;
const REASONS = { resign: 'by resignation', timeout: 'time ran out', forfeit: 'by forfeit' };
const LAST_SECONDS = 5;
// A rematch that everyone here asked for and that has not started after this long can be asked for again.
const REMATCH_WAIT_MS = 5000;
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
  bad_message: 'That did not work. Try again.',
};

const hostUid = (host) => host?.uid ?? host;

// The way back after a game table took the voice place. `tableVoiceInUse()` hides it while the table still has it.
function backToRoom(tableVoiceInUse = () => false) {
  const node = el('div', { class: 'lb-actions lb-center lb-back-room' },
    el('button', { type: 'button', class: 'lb-btn is-plain', onclick: () => lounge.returnFromTable() }, 'Back to the voice room'));
  const draw = () => {
    node.hidden = !lounge.canReturn || tableVoiceInUse();
  };
  draw();
  return { node, draw, off: lounge.onChange(draw) };
}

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
  if (id) {
    leaveMusicForTable();
    return mountTable(host, ctx, id);
  }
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
    live: [loungeCard(), tables],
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
  const back = backToRoom();
  offs.push(back.off);
  host.append(el('div', { class: 'games lb gm-lobby' },
    el('h1', { class: 'sr-only', text: 'Games' }),
    el('div', { class: 'lb-top' }, tabList, muteButton()),
    el('div', { class: 'live-notice' }, notice, retry),
    back.node,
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

// ---- one table: top bar, turn strip, the board filling what is left, and the thumb row

function mountTable(host, ctx, id) {
  const offs = [];
  let table = null;
  let renderer = null;
  let loading = false;
  let gone = false;
  let finished = false;
  let resultHeld = false; // the panel waits for the board to show the end
  let holding = null;
  let voteStuck = false;
  let stuckTimer = null;
  let wasMine = null;
  let plainTitle = null; // the tab's own title while it says it is your turn
  let tickedSecond = 0;
  let joiningVoice = false;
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
  const rivalry = el('div', { class: 'lb-rivals', hidden: true });
  let rivals = []; // your record against each person on the other side
  let rivalsAsked = '';
  const stage = el('div', { class: 'lb-stage' }, seats, boardHost,
    el('div', { class: 'gm-notes' }, el('div', { class: 'live-notice' }, notice, retry, replayLink), error));
  const banner = el('div', { class: 'lb-result', role: 'status', hidden: true });
  const controls = el('div', { class: 'lb-actions lb-center' });
  const shareNote = el('p', { class: 'lb-small lb-share-note', role: 'status' });
  const shareButton = el('button', { type: 'button', class: 'lb-btn is-plain', onclick: share }, 'Share');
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
      id: label,
      button,
      run,
      set(next) {
        if (next.glyph !== undefined) mark.replaceChildren(next.glyph);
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

  // ---- voice

  const talk = openVoice({ send: (obj) => socket.send(obj), uid: () => hub.state.me?.uid, onChange: voiceChanged });
  // Only one voice place is used at a time, so the common room is left before the table's voice is joined.
  const joinTalk = talk.join;
  talk.join = () => {
    lounge.pauseForTable();
    joiningVoice = true;
    backRoom.draw();
    return joinTalk().finally(() => {
      joiningVoice = false;
      voiceChanged();
    });
  };
  const voicePanel = voiceControls(talk, { players: () => table?.players.filter(Boolean) ?? [] });
  // Switch between this table's voice and the common room; keeps the mute state.
  const gameVoiceBtn = el('button', { type: 'button', class: 'lb-btn', onclick: () => switchVoice('game') }, '🎮 Game voice');
  const globalVoiceBtn = el('button', { type: 'button', class: 'lb-btn', onclick: () => switchVoice('global') }, '🌐 Voice room');
  const switchRow = el('div', { class: 'lb-actions vt-switch' }, gameVoiceBtn, globalVoiceBtn);
  const bringBtn = el('button', { type: 'button', class: 'lb-btn', onclick: () => {
    hub.send({ t: 'voice.bring', table: id });
    notify('Inviting voice friends.');
  } }, '📣 Bring voice friends here');
  const inviteList = onlineList({ onInvite: (pid) => hub.send({ t: 'voice.invite', pid, table: id }) });
  const inviteBox = el('div', { class: 'vt-invite' }, el('h3', { class: 'vt-title', text: 'Invite to voice' }), bringBtn, inviteList);
  voicePanel.append(switchRow, inviteBox);
  const canInvite = () => table?.you != null || hostUid(table?.host) === hub.state.me?.uid;
  function drawVoiceExtras() {
    gameVoiceBtn.hidden = talk.joined;
    globalVoiceBtn.hidden = inLounge() && !talk.joined;
    inviteBox.hidden = !canInvite();
  }
  offs.push(() => inviteList.destroy?.());
  async function switchVoice(to) {
    // The mute state comes from the room being left.
    const wasMuted = to === 'global' ? talk.muted : inLounge() && lounge.voice.muted;
    if (to === 'global') {
      talk.leave();
      const ok = await joinLounge();
      if (!ok) notify('Could not join the voice room.');
      else if (!wasMuted) lounge.voice.setMuted(false);
    } else {
      await talk.join().catch(() => {});
      if (talk.joined) talk.setMuted(wasMuted);
    }
    drawVoiceExtras();
  }
  // Accepting a game-voice invite leaves the table page with this key set: join once.
  function maybeJoinVoice() {
    if (closed || talk.joined || joiningVoice) return;
    if (sessionStorage.getItem('smriti.voiceJoin') !== id) return;
    sessionStorage.removeItem('smriti.voiceJoin');
    talk.join().catch(() => {});
  }
  const onVoiceJoin = (event) => { if (event.detail === id) maybeJoinVoice(); };
  window.addEventListener('smriti:voice-join', onVoiceJoin);
  offs.push(() => window.removeEventListener('smriti:voice-join', onVoiceJoin));
  // The panel's mic button holds the state, also while the microphone is being asked for.
  const panelMic = voicePanel.querySelector('.voice-mic');
  const openVoiceSheet = () => showSheet('Voice', voicePanel);
  // Away from the sheet, one tap on the bar's button mutes and unmutes. Hold to talk needs the sheet.
  const voiceTool = tool('', 'Voice', () => {
    if (talk.joined && !talk.hold) panelMic.click();
    else openVoiceSheet();
  });
  voiceTool.button.classList.add('voice-mic');
  const voiceRow = el('button', {
    type: 'button',
    class: 'lb-btn is-plain',
    hidden: true,
    onclick: () => {
      openPanels.get('More')?.close();
      openVoiceSheet();
    },
  }, '🎙️ Voice controls');

  function drawVoiceTool() {
    const state = panelMic.dataset.state;
    let label = 'Voice';
    if (talk.joined && !talk.hold) label = panelMic.getAttribute('aria-label');
    else if (state === 'blocked') label = 'Voice. Microphone blocked';
    voiceTool.button.dataset.state = state;
    voiceTool.button.classList.toggle('is-speaking', panelMic.classList.contains('is-speaking'));
    voiceTool.set({ glyph: panelMic.querySelector('svg').cloneNode(true), label, badge: talk.peers.length });
  }
  const backRoom = backToRoom(() => talk.joined || joiningVoice);
  offs.push(backRoom.off);
  thumb.append(backRoom.node);

  const micWatch = new MutationObserver(drawVoiceTool);
  micWatch.observe(panelMic, { attributes: true, childList: true });

  function voiceChanged() {
    voicePanel.update();
    drawVoiceTool();
    voiceRow.hidden = !talk.joined;
    duck(talk.joined && talk.speaking.size > 0);
    // The server says "full" after join() has returned, so the way back is taken here.
    if (talk.error === 'full' && lounge.canReturn) {
      notify('The game voice room is full, so you are back in the voice room.');
      lounge.returnFromTable();
    }
    backRoom.draw();
    drawVoiceExtras();
    layoutTools();
    closeWhenIdle();
  }

  const fullTool = tool('⛶', 'Full screen', toggleFullscreen);
  const moreTool = tool('⋯', 'More', () => {
    confirming = false;
    renderMore();
    showSheet('More', more);
  });

  const tools = el('div', { class: 'gm-tools' });
  const overflow = el('div', { class: 'gm-rows' });
  const watching = el('button', { type: 'button', class: 'lb-btn is-plain lb-watchers', onclick: () => showSheet('Watching', watchersList) });
  const watchersList = el('ul', { class: 'lb-watchers-list', 'aria-label': 'Watching' });
  let seenWatchers = null; // pids already shown; null until the first state
  const resignBox = el('div', { class: 'lb-actions' });
  const linkNote = el('p', { class: 'lb-small', role: 'status' });
  const copy = el('button', { type: 'button', class: 'lb-btn is-plain', onclick: () => copyLink(linkNote) }, '🔗 Copy link');
  const matchLink = el('a', { class: 'lb-btn is-plain', href: `#/games/history/${encodeURIComponent(id)}`, hidden: true }, '📜 See the match');
  const more = el('div', { class: 'gm-more' },
    overflow, watching,
    voiceRow,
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
    // While you are in voice its button never goes into "More".
    if (talk.joined && items.indexOf(voiceTool) >= room) {
      items.splice(items.indexOf(voiceTool), 1);
      items.splice(room - 1, 0, voiceTool);
    }
    const key = `${room}:${items.map((item) => item.id).join()}`;
    if (key === toolsKey) return;
    toolsKey = key;
    tools.replaceChildren(...items.slice(0, room).map((item) => item.button), moreTool.button);
    overflow.replaceChildren(...items.slice(room).map((item) => item.button));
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

  const isMine = () => table?.status === 'playing' && table.you != null && (table.turn || []).includes(table.you);

  function tick() {
    const live = table?.status === 'playing' && !!table.deadline;
    ring.hidden = !live;
    if (!live) return;
    const ms = Math.max(0, table.deadline - Date.now());
    const left = Math.ceil(ms / 1000);
    ringLeft.style.strokeDashoffset = String(100 - Math.min(100, (ms / span.total) * 100));
    ringText.textContent = left >= 60 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : String(left);
    ring.classList.toggle('is-low', left <= 10);
    const last = isMine() && left > 0 && left <= LAST_SECONDS;
    ring.classList.toggle('is-last', last);
    if (last && left !== tickedSecond && !document.hidden) sound('clock');
    tickedSecond = left;
    ring.setAttribute('aria-label', `${left} seconds left`);
  }

  // A hidden tab says it is your turn until you look or the turn ends.
  function syncTitle() {
    if (document.hidden && isMine()) {
      plainTitle ??= document.title;
      document.title = `Your turn! ${gameName(table.game)}`;
    } else if (plainTitle !== null) {
      document.title = plainTitle;
      plainTitle = null;
    }
  }

  function nudge() {
    if (!document.hidden) {
      if (table.game === 'uno') return; // its board plays its own turn sound
      // In hand cricket both players pick on every ball: no sound while you are in the thick of it.
      const ball = table.game === 'handcricket' ? table.view?.log?.at(-1) : null;
      if (ball && (ball.striker === table.you || ball.bowler === table.you)) return;
    }
    sound('turn');
    buzz('turn');
  }

  function syncTicker() {
    if (table?.deadline && table.deadline !== span.deadline) {
      const phase = table.view?.phase;
      const usual = (phase === 'toss' || phase === 'choose' ? 30 : TURN_SECONDS[table.game] || 30) * 1000;
      span = { deadline: table.deadline, total: Math.max(usual, table.deadline - Date.now()) };
    }
    const needed = table?.status === 'playing' && !!table.deadline && !document.hidden;
    if (needed && !ticker) ticker = setInterval(tick, 250);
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

  // The people on the other side of the table from you.
  function opponents() {
    const me = table?.you == null ? null : table.players[table.you];
    if (!me) return [];
    return table.players.filter((player) => player && player.uid !== me.uid && (me.team === undefined || player.team !== me.team));
  }

  // Asked once for each set of opponents, and again when the hub says a result was counted.
  function askRivals() {
    const uids = opponents().map((player) => player.uid);
    const key = uids.join(' ');
    if (key === rivalsAsked) return;
    if (!key || hub.send({ t: 'h2h', game: table.game, uids })) rivalsAsked = key;
  }

  function rivalLines(limit) {
    const byUid = new Map(opponents().map((player) => [player.uid, player]));
    return rankRivals(rivals.filter((row) => byUid.has(row.uid)))
      .slice(0, limit)
      .map((row) => rivalLine(playerName(byUid.get(row.uid)), row));
  }

  // Under the chairs while waiting, and as a line in the intro before the match.
  function renderRivals() {
    const lines = table ? rivalLines(3) : [];
    rivalry.hidden = table?.status !== 'waiting' || !lines.length;
    rivalry.replaceChildren(...lines.map((line) => el('p', { class: 'lb-small', text: `⚔️ ${line}` })));
    seats.append(rivalry); // renderSeats rebuilds the chairs, so it goes back under them
    setVersusNote(lines[0]);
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

  function notify(text) {
    const toast = el('div', { class: 'toast', role: 'status' }, el('span', { text }));
    document.body.append(toast);
    setTimeout(() => toast.remove(), 3000);
  }

  // Resigning asks once more, inside the sheet.
  function renderMore() {
    const list = table?.watchers ?? [];
    const count = Number(table?.spectators) || list.length;
    watching.textContent = `${table?.you == null ? 'You are watching. ' : ''}👀 ${count} watching`;
    watchersList.replaceChildren(...(list.length
      ? list.map((w) => el('li', { text: playerName(w) }))
      : [el('li', { class: 'lb-small', text: 'Nobody else is watching yet.' })]));
    const pids = new Set(list.map((w) => w.pid));
    if (seenWatchers) {
      const fresh = list.filter((w) => !seenWatchers.has(w.pid) && w.pid !== hub.state.me?.pid);
      if (fresh.length) notify(`${playerName(fresh[0])} is watching`);
    }
    seenWatchers = pids;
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

  // `headline` names the winner for everyone; `text` is what this viewer reads.
  function outcome(result) {
    const winners = result.winners || [];
    if (result.draw) return { headline: 'Draw', text: 'Draw!', meme: 'bro' };
    const team = table.players[winners[0]]?.team;
    const names = team === 0 || team === 1 ? TEAM_NAMES[team] : winners.map(nameOf).join(' & ');
    const headline = names ? `${names} won` : 'Game over';
    if (table.you != null && winners.includes(table.you)) return { headline, text: 'You won! 🎉', meme: 'clutch' };
    return { headline, text: headline, meme: table.you != null && names ? 'rip' : 'gg' };
  }

  // How the match ended, in plain words. Nothing for an ordinary win.
  function reasonWords(result) {
    if (table.game === 'chess' && table.view?.history?.at(-1)?.endsWith('#')) return 'by checkmate';
    return REASONS[result.reason] ?? '';
  }

  // What the share picture says about the match: the two or more sides with their scores, and its length.
  function shareOptions() {
    const { view, options = {}, result } = table;
    const winners = result.winners || [];
    const teams = table.players.some((player) => player?.team === 0 || player?.team === 1);
    const seats = table.players.map((player, seat) => (player ? seat : null)).filter((seat) => seat !== null);
    const lines = [];
    let sides;
    if (table.game === 'handcricket') {
      lines.push(`${options.overs ?? view.overs} overs, ${options.wickets ?? view.wickets} wickets`);
    } else if (table.game === 'uno' && view.options?.rounds > 1) {
      lines.push(`First to ${view.options.rounds} rounds`);
    } else if (table.game === 'chess' && view.history?.length) {
      lines.push(`${Math.ceil(view.history.length / 2)} moves`);
    } else if (table.game === 'penfight' && view.flicks) {
      lines.push(`${view.flicks} flicks`);
    }
    if (reasonWords(result)) lines.push(reasonWords(result));
    if (teams) {
      sides = TEAM_NAMES.map((name, team) => {
        const innings = view?.card?.innings?.find((one) => one.team === team);
        return { name, score: innings ? `${innings.runs}/${innings.wickets}` : '', won: winners.some((seat) => table.players[seat]?.team === team) };
      });
    } else {
      const score = (seat) => {
        if (table.game === 'chess') return result.draw ? '½' : String(Number(winners.includes(seat)));
        if (table.game === 'ludo') return `${view.tokens[seat].filter((position) => position >= 56).length} of 4 home`;
        if (table.game === 'uno') return view.options.rounds > 1 ? String(view.roundWins[seat]) : `${view.counts[seat]} cards left`;
        return '';
      };
      sides = seats.map((seat) => ({ name: nameOf(seat), score: view ? score(seat) : '', won: winners.includes(seat) }));
    }
    return {
      game: table.game,
      title: outcome(result).headline,
      lines: lines.slice(0, 3),
      sides,
      url: `${location.origin}${location.pathname}#/games/history/${encodeURIComponent(id)}`,
    };
  }

  async function share() {
    shareButton.disabled = true;
    shareNote.textContent = '';
    try {
      const { shareResult } = await import('../games/share-card.js');
      if (await shareResult(shareOptions()) === 'saved') shareNote.textContent = 'Picture saved';
    } catch {
      shareNote.textContent = 'The picture could not be shared.';
    }
    shareButton.disabled = false;
  }

  // Someone has asked for a rematch and it can still happen: somebody here has yet to answer, or two or more
  // have said yes and the new table is on its way.
  function voteOpen() {
    const votes = table?.rematch ?? [];
    if (!votes.length) return false;
    const here = table.players.map((player, seat) => (player?.online ? seat : null)).filter((seat) => seat !== null);
    return here.some((seat) => !votes.includes(seat)) || here.filter((seat) => votes.includes(seat)).length > 1;
  }

  // The vote did not get through, or nothing came of it: the button can be tapped again.
  function voteFailed() {
    if (!table?.rematch?.includes(table.you)) return;
    voteStuck = true;
    renderResult();
  }

  function renderResult() {
    const result = table?.status === 'finished' && !resultHeld ? table.result : null;
    banner.hidden = !result;
    if (!result) return;
    const votes = table.rematch ?? [];
    const voted = table.you != null && votes.includes(table.you);
    const canVote = table.you != null && !closed;
    const names = votes.map((seat) => (seat === table.you ? 'You' : nameOf(seat)));
    const waiting = voted && !voteStuck;
    // Once everyone still here has voted the new table is due at once.
    if (waiting && canVote && table.players.every((player, seat) => !player?.online || votes.includes(seat))) {
      stuckTimer ||= setTimeout(voteFailed, REMATCH_WAIT_MS);
    } else {
      clearTimeout(stuckTimer);
      stuckTimer = null;
    }
    const reason = reasonWords(result);
    const caption = captionFor(table);
    const record = rivalLines(2);
    const key = JSON.stringify([canVote, voted, waiting, names, reason, record]);
    if (key === resultKey) return;
    resultKey = key;
    const end = outcome(result);
    let label = '🔁 Rematch';
    if (voted) label = waiting ? 'Waiting…' : '🔁 Try again';
    banner.replaceChildren(
      sticker(end.meme),
      el('div', { class: 'lb-result-text' },
        el('h2', { text: end.text }),
        reason ? el('p', { class: 'lb-small', text: reason }) : null,
        caption ? el('p', { class: 'lb-small lb-joke', text: caption }) : null,
        ...record.map((line) => el('p', { class: 'lb-small', text: `⚔️ ${line}` }))),
      names.length ? el('p', { class: 'lb-voters', text: `Wants a rematch: ${names.join(', ')}` }) : '',
      el('div', { class: 'lb-actions lb-center' },
        canVote ? el('button', {
          type: 'button',
          class: 'lb-btn is-big',
          disabled: waiting,
          onclick: () => {
            enterFullscreen();
            voteStuck = false;
            clearTimeout(stuckTimer);
            stuckTimer = null;
            send({ t: 'rematch' });
            if (error.textContent) voteStuck = true;
            renderResult();
          },
        }, label) : '',
        shareButton,
        el('a', { class: 'lb-btn is-plain', href: '#/games' }, 'Lobby')),
      shareNote);
  }

  // Called once, when the match ends in front of you. The panel takes height, so the board must be done first.
  function holdResult() {
    const { reason } = table.result ?? {};
    // After a resignation or a timeout there is no last move to give away.
    const lastMove = reason === 'win' || reason === 'draw';
    const started = Date.now();
    const check = () => {
      if (boardHost.querySelector('.is-revealing') && Date.now() - started < REVEAL_LIMIT_MS) {
        holding = setTimeout(check, REVEAL_CHECK_MS);
        return;
      }
      resultHeld = false;
      render();
    };
    resultHeld = true;
    holding = setTimeout(check, lastMove ? (reduced() ? STILL_END_DELAY_MS : END_DELAY_MS)[table.game] : 0);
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
    const mine = isMine();
    // The result takes the strip's place once the game is over.
    strip.hidden = table.status === 'finished' && !resultHeld;
    // While the board still plays the last move nobody is to move, and the ending is not given away.
    turnLine.textContent = table.status === 'finished' ? 'Watch this…' : turnText(mine);
    if (mine && wasMine === false) nudge();
    wasMine = mine;
    syncTitle();
    root.classList.toggle('is-my-turn', mine);
    root.classList.toggle('is-playing', table.status === 'playing');
    keepAwake(table.status !== 'finished');
    renderSeats();
    askRivals();
    renderRivals();
    renderControls();
    renderResult();
    renderMore();
    syncTicker();
    maybeJoinVoice();
    drawVoiceExtras();
    renderBoard();
  }

  // A finished table stays open briefly for the GG reactions, then its socket is closed to save requests.
  // People still talking, or a rematch still being decided, keep it open.
  function closeWhenIdle() {
    if (lingerOver && !closed && !talk.joined && !voteOpen()) closeTable();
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
    talk.leave();
    socket.close();
    openPanels.get('Voice')?.close();
    showReactions(false);
    renderResult();
  }

  function onMessage(msg) {
    if (msg.t.startsWith('voice') || (msg.t === 'error' && msg.code?.startsWith('voice_'))) {
      talk.handle(msg);
      closeWhenIdle();
    } else if (msg.t === 'state') {
      const before = table?.status;
      table = msg;
      error.textContent = '';
      if (before === 'playing' && table.status === 'finished' && !document.hidden) holdResult();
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
    } else if (msg.t === 'error' && msg.code === 'closed') {
      closed = true;
      talk.leave();
      socket.close();
      showReactions(false);
      notice.replaceChildren(
        el('span', { text: 'This table closed because nobody was around.' }), ' ',
        el('a', { class: 'lb-btn', href: '#/games' }, 'Back to games'));
      error.textContent = '';
      // Nothing of the old table can be used, so only the notice stays.
      seats.hidden = true;
      turnLine.textContent = 'Table closed';
      thumb.hidden = true;
    } else if (msg.t === 'error') {
      error.textContent = TABLE_ERRORS[msg.code] || TABLE_ERRORS.bad_message;
      voteFailed();
    }
  }

  function onStatus(status) {
    replayLink.hidden = true;
    if (status === 'open') {
      talk.reconnected();
    } else {
      voteFailed();
      if (status === 'private' || status === 'unavailable') talk.leave();
    }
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
  drawVoiceTool();
  layoutTools();
  wide.addEventListener('change', layoutTools);
  offs.push(onFullscreen((on) => {
    fullTool.set({ label: on ? 'Leave full screen' : 'Full screen' });
    layoutTools();
  }));
  const onVisible = () => {
    syncTicker();
    syncTitle();
  };
  document.addEventListener('visibilitychange', onVisible);
  offs.push(
    hub.on('h2h', (msg) => {
      if (msg.game !== table?.game) return;
      rivals = msg.rows;
      renderRivals();
      renderResult();
    }),
    hub.on('h2h.changed', () => {
      rivalsAsked = '';
      if (table) askRivals();
    }),
    hub.on('hello', () => {
      rivalsAsked = '';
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
      clearTimeout(holding);
      clearTimeout(stuckTimer);
      document.removeEventListener('visibilitychange', onVisible);
      if (plainTitle !== null) document.title = plainTitle;
      wide.removeEventListener('change', layoutTools);
      offs.forEach((off) => off());
      micWatch.disconnect();
      talk.destroy();
      duck(false);
      socket.close();
      renderer?.destroy();
      setVersusNote('');
      quiet();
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
