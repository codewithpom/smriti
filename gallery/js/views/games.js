// Games lobby (#/games) and one table (#/games/<id>).
import { hub, openTable, playerName, confirmButton } from '../live.js';
import { store } from '../store.js';
import { el } from '../util.js';

const GAMES = {
  handcricket: { name: 'Hand cricket', min: 2, max: 2, load: () => import('../games/handcricket.js') },
  chess: { name: 'Chess', min: 2, max: 2, load: () => import('../games/chess.js') },
  ludo: { name: 'Ludo', min: 2, max: 4, load: () => import('../games/ludo.js') },
  uno: { name: 'Uno', min: 2, max: 6, load: () => import('../games/uno.js') },
  penfight: { name: 'Pen fight', min: 2, max: 2, load: () => import('../games/penfight.js') },
};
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
  bad_message: 'That did not work. Try again.',
};

const gameName = (id) => GAMES[id]?.name || id;
const hostUid = (host) => host?.uid ?? host;

function section(title, ...kids) {
  return el('section', { class: 'gm-section' }, el('h2', { class: 'section-title', text: title }), ...kids);
}

export function mount(host, ctx) {
  const id = ctx.parts[1];
  if (id) return mountTable(host, id);
  return mountLobby(host, ctx);
}

// ---- lobby

function mountLobby(host, ctx) {
  const offs = [];
  let creating = false;
  let tab = 'overall';
  let rows = null;

  const notice = el('p', { class: 'muted', role: 'status' });
  const retry = el('button', { type: 'button', class: 'btn', onclick: () => hub.retry() }, 'Try again');
  const error = el('p', { class: 'small', role: 'alert' });

  const gameSelect = el('select', { class: 'input' }, Object.entries(GAMES).map(([key, game]) => el('option', { value: key }, game.name)));
  const seatSelect = el('select', { class: 'input' });
  const privateBox = el('input', { type: 'checkbox' });
  const create = el('button', { type: 'submit', class: 'btn btn-primary' }, 'Create table');
  const form = el('form', { class: 'gm-new' },
    el('label', { class: 'gm-field' }, 'Game', gameSelect),
    el('label', { class: 'gm-field' }, 'Players', seatSelect),
    el('label', { class: 'check' }, privateBox, 'Private'),
    create);

  const invites = el('div', {});
  const invitesSection = section('Invites', invites);
  const open = el('div', {});
  const playing = el('div', {});
  const board = el('div', { class: 'gm-board-wrap' });
  const tabs = el('div', { class: 'chips', role: 'group', 'aria-label': 'Leaderboard' },
    [['overall', 'Overall'], ...Object.entries(GAMES).map(([key, game]) => [key, game.name]), ['coins', 'Coins']].map(([key, text]) => el('button', {
      type: 'button',
      class: 'chip',
      'data-tab': key,
      'aria-pressed': String(key === tab),
      onclick: () => selectTab(key),
    }, text)));
  const content = el('div', {}, form, error, invitesSection,
    section('Open tables', open),
    section('Being played', playing),
    section('Leaderboard', tabs, board));

  host.append(el('div', { class: 'games' },
    el('h1', { text: 'Games' }),
    el('div', { class: 'live-notice' }, notice, retry),
    content));

  function fillSeats() {
    const game = GAMES[gameSelect.value];
    const options = [];
    for (let n = game.min; n <= game.max; n += 1) options.push(el('option', { value: String(n) }, String(n)));
    seatSelect.replaceChildren(...options);
    seatSelect.value = String(game.min);
    seatSelect.disabled = game.min === game.max;
  }

  function tableRow(table, action, extra) {
    const names = (table.players || []).map(playerName).join(', ');
    return el('li', { class: 'gm-row' },
      el('div', { class: 'row-main' },
        el('span', { class: 'row-name' }, gameName(table.game), table.private ? el('span', { class: 'pill', text: 'Private' }) : null),
        el('span', { class: 'muted small', text: `${(table.players || []).length} of ${table.seats} seated${names ? `: ${names}` : ''}` }),
        table.from ? el('span', { class: 'muted small', text: `Invited by ${playerName(table.from)}` }) : null),
      el('a', { class: 'btn', href: `#/games/${encodeURIComponent(table.id)}` }, action),
      extra);
  }

  function list(box, items, emptyText, action) {
    box.replaceChildren(items.length
      ? el('ul', { class: 'plain gm-list' }, items.map((table) => tableRow(table, action)))
      : el('p', { class: 'muted', text: emptyText }));
  }

  function renderTables() {
    list(open, hub.state.tables.filter((t) => t.status === 'waiting'), 'No open tables. Create one.', 'Open');
    list(playing, hub.state.tables.filter((t) => t.status === 'playing'), 'No games in progress.', 'Watch');
    invitesSection.hidden = !hub.state.invites.length;
    invites.replaceChildren(el('ul', { class: 'plain gm-list' }, hub.state.invites.map((invite) => tableRow(invite, 'Join',
      el('button', {
        type: 'button',
        class: 'btn btn-quiet',
        onclick: () => {
          hub.dismissInvite(invite.id);
          renderTables();
        },
      }, 'Dismiss')))));
  }

  function renderBoard() {
    if (!rows) {
      board.replaceChildren(el('p', { class: 'muted', text: 'Loading the leaderboard…' }));
      return;
    }
    if (!rows.length) {
      board.replaceChildren(el('p', { class: 'muted', text: 'Nobody is on this board yet.' }));
      return;
    }
    const columns = tab === 'coins' ? [['coins', 'Coins']] : [['wins', 'Won'], ['losses', 'Lost'], ['draws', 'Drawn'], ['coins', 'Coins']];
    board.replaceChildren(el('table', { class: 'gm-board' },
      el('thead', {}, el('tr', {},
        el('th', { scope: 'col', text: '#' }),
        el('th', { scope: 'col', text: 'Player' }),
        columns.map(([, text]) => el('th', { scope: 'col', text })))),
      el('tbody', {}, rows.map((row, i) => el('tr', { class: row.uid === hub.state.me?.uid ? 'is-me' : '' },
        el('td', { text: String(i + 1) }),
        el('th', { scope: 'row', text: row.uid === hub.state.me?.uid ? `${playerName(row)} (you)` : playerName(row) }),
        columns.map(([key]) => el('td', { text: String(row[key] ?? 0) })))))));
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
    create.disabled = !ready;
  }

  gameSelect.addEventListener('change', fillSeats);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    error.textContent = '';
    creating = hub.send({ t: 'table.new', game: gameSelect.value, seats: Number(seatSelect.value), private: privateBox.checked });
    if (!creating) error.textContent = 'Not connected. Try again in a moment.';
  });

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
      if (!HUB_ERRORS[msg.code]) return;
      creating = false;
      error.textContent = HUB_ERRORS[msg.code];
    }));

  fillSeats();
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
  let ticker = null;
  let invited = new Set();
  let controlsKey = '';

  const title = el('h1', { text: 'Game table' });
  const notice = el('p', { class: 'muted', role: 'status' });
  const retry = el('button', { type: 'button', class: 'btn', onclick: () => socket.retry() }, 'Try again');
  const error = el('p', { class: 'small', role: 'alert' });
  const banner = el('div', { class: 'gm-result', role: 'status', hidden: true });
  const turnLine = el('p', { class: 'gm-turn', role: 'status' });
  const clock = el('span', { class: 'gm-clock' });
  const watching = el('p', { class: 'muted small' });
  const seats = el('ul', { class: 'plain gm-seats', 'aria-label': 'Seats' });
  const controls = el('div', { class: 'rv-actions' });
  const boardHost = el('div', { class: 'gm-play' });

  const search = el('input', { type: 'search', class: 'input', placeholder: 'Name or registration number', 'aria-label': 'Invite a student', autocomplete: 'off' });
  const results = el('ul', { class: 'plain gm-list' });
  const inviteNote = el('p', { class: 'muted small', role: 'status' });
  const invitePanel = el('section', { class: 'gm-section gm-invite', hidden: true },
    el('h2', { class: 'section-title', text: 'Invite' }), search, results, inviteNote);

  const copyNote = el('span', { class: 'muted small', role: 'status' });
  const copy = el('button', {
    type: 'button',
    class: 'btn',
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(location.href);
        copyNote.textContent = 'Link copied.';
      } catch {
        copyNote.textContent = location.href;
      }
    },
  }, 'Copy link');

  host.append(el('div', { class: 'games gm-table' },
    el('p', {}, el('a', { class: 'btn btn-quiet', href: '#/games' }, 'All games')),
    title,
    el('div', { class: 'live-notice' }, notice, retry),
    banner,
    el('div', { class: 'gm-bar' }, turnLine, clock),
    error, seats, watching, controls, boardHost, invitePanel,
    el('div', { class: 'rv-actions gm-section' }, copy, copyNote)));

  const nameOf = (who) => playerName(typeof who === 'number' ? table?.players[who] : who);

  function send(obj) {
    error.textContent = '';
    if (!socket.send(obj)) error.textContent = 'Not connected. Try again in a moment.';
  }

  function tick() {
    const left = table?.deadline ? Math.max(0, Math.ceil((table.deadline - Date.now()) / 1000)) : null;
    if (left == null || table.status !== 'playing') {
      clock.textContent = '';
      return;
    }
    clock.textContent = left >= 60 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left` : `${left} s left`;
  }

  function syncTicker() {
    const needed = table?.status === 'playing' && !!table.deadline && !document.hidden;
    if (needed && !ticker) ticker = setInterval(tick, 1000);
    if (!needed && ticker) {
      clearInterval(ticker);
      ticker = null;
    }
    tick();
  }

  function renderSeats() {
    const items = [];
    for (let seat = 0; seat < table.seats; seat += 1) {
      const player = table.players[seat];
      const turn = table.status === 'playing' && table.turn?.includes(seat);
      items.push(el('li', { class: turn ? 'gm-seat is-turn' : 'gm-seat' },
        el('span', { class: 'muted small', text: `Seat ${seat + 1}` }),
        el('b', { text: player ? `${playerName(player)}${table.you === seat ? ' (you)' : ''}` : 'Empty seat' }),
        player ? el('span', { class: 'small gm-online', text: player.online ? '● Online' : '○ Away' }) : null,
        turn ? el('span', { class: 'pill', text: 'Turn' }) : null));
    }
    seats.replaceChildren(...items);
  }

  // Rebuilt only when the available actions change, so a pending "Confirm resign" survives state updates.
  function renderControls() {
    const seated = table.you != null;
    const waiting = table.status === 'waiting';
    const isHost = !!hub.state.me && hostUid(table.host) === hub.state.me.uid;
    const min = GAMES[table.game]?.min || 2;
    const wanted = {
      sit: waiting && !seated && table.players.filter(Boolean).length < table.seats,
      start: waiting && seated && isHost && table.players.filter(Boolean).length >= min,
      leave: waiting && seated,
      resign: table.status === 'playing' && seated,
    };
    const key = JSON.stringify(wanted);
    if (key === controlsKey) return;
    controlsKey = key;
    controls.replaceChildren();
    if (wanted.sit) controls.append(el('button', { type: 'button', class: 'btn btn-primary', onclick: () => send({ t: 'sit' }) }, 'Sit'));
    if (wanted.start) controls.append(el('button', { type: 'button', class: 'btn btn-primary', onclick: () => send({ t: 'start' }) }, 'Start'));
    if (wanted.leave) controls.append(el('button', { type: 'button', class: 'btn', onclick: () => send({ t: 'leave' }) }, 'Leave'));
    if (wanted.resign) controls.append(confirmButton('Resign', 'Confirm resign', () => send({ t: 'resign' })));
  }

  function renderResult() {
    const result = table.status === 'finished' ? table.result : null;
    banner.hidden = !result;
    if (!result) return;
    const winners = (result.winners || []).map((seat) => (seat === table.you ? 'You' : nameOf(seat)));
    let text = 'Game over.';
    if (result.draw) text = 'The game is a draw.';
    else if (winners.length) text = `${winners.join(' and ')} won.`;
    const reason = result.reason ? ` (${String(result.reason).replace(/_/g, ' ')})` : '';
    banner.replaceChildren(el('b', { text: text + reason }), el('a', { class: 'btn btn-primary', href: '#/games' }, 'Back to the lobby'));
  }

  function renderInvite() {
    const isHost = !!hub.state.me && hostUid(table.host) === hub.state.me.uid;
    invitePanel.hidden = table.status !== 'waiting' || (table.you == null && !isHost);
  }

  function renderResults() {
    const q = search.value.trim().toLowerCase();
    results.replaceChildren();
    if (q.length < 2) return;
    const found = store.people
      .filter((p) => p.kind === 'student' && (p.name.toLowerCase().includes(q) || String(p.reg_no || p.id).toLowerCase().includes(q)))
      .slice(0, 8);
    if (!found.length) results.append(el('li', { class: 'muted', text: 'No student matches.' }));
    for (const person of found) {
      const button = el('button', {
        type: 'button',
        class: 'btn',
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
      results.append(el('li', { class: 'gm-row' },
        el('div', { class: 'row-main' },
          el('span', { class: 'row-name', text: person.name }),
          person.reg_no ? el('span', { class: 'muted small', text: `Reg ${person.reg_no}` }) : null),
        button));
    }
  }

  async function renderBoard() {
    if (table.status === 'waiting' || !table.view) return;
    if (renderer) {
      renderer.update(table);
      return;
    }
    if (loading || !GAMES[table.game]) return;
    loading = true;
    try {
      const module = await GAMES[table.game].load();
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
    title.textContent = gameName(table.game);
    const current = table.turn || [];
    if (table.status === 'waiting') turnLine.textContent = 'Waiting for players.';
    else if (table.status !== 'playing') turnLine.textContent = 'Finished.';
    else if (table.you != null && current.includes(table.you)) turnLine.textContent = 'Your turn.';
    else turnLine.textContent = `Waiting for ${current.map(nameOf).join(' and ')}.`;
    const count = Number(table.spectators) || 0;
    watching.textContent = `${table.you == null ? 'Watching. ' : ''}${count} ${count === 1 ? 'spectator' : 'spectators'}`;
    renderSeats();
    renderControls();
    renderResult();
    renderInvite();
    syncTicker();
    renderBoard();
  }

  function onMessage(msg) {
    if (msg.t === 'state') {
      table = msg;
      error.textContent = '';
      if (table.you != null && hub.state.invites.some((invite) => invite.id === id)) hub.dismissInvite(id);
      render();
      // A finished table never changes again, so its socket is closed to save requests.
      if (table.status === 'finished') {
        finished = true;
        socket.close();
      }
    } else if (msg.t === 'error') {
      error.textContent = TABLE_ERRORS[msg.code] || TABLE_ERRORS.bad_message;
    }
  }

  function onStatus(status) {
    if (finished) {
      notice.textContent = '';
      retry.hidden = true;
      return;
    }
    if (status === 'open') notice.textContent = '';
    else if (status === 'private') notice.textContent = 'This table is private.';
    else if (status === 'unavailable') notice.textContent = 'This table could not be opened. It may have ended, or games are not switched on yet.';
    else notice.textContent = table ? 'Reconnecting…' : 'Connecting…';
    retry.hidden = status !== 'unavailable' || hub.disabled;
  }

  search.addEventListener('input', renderResults);
  const onVisible = () => syncTicker();
  document.addEventListener('visibilitychange', onVisible);
  offs.push(
    hub.on('hello', () => {
      if (table) render();
    }),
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
      document.removeEventListener('visibilitychange', onVisible);
      offs.forEach((off) => off());
      socket.close();
      renderer?.destroy();
    },
  };
}
