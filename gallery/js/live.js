// Live service client: the single hub socket, table sockets, unread count and small shared helpers.
import { getToken } from './auth.js';
import { store } from './store.js';
import { el, ls } from './util.js';

const PING_MS = 50000;
const HIDDEN_CLOSE_MS = 5 * 60 * 1000;
const BACKOFF_MIN = 2000;
const BACKOFF_MAX = 60000;
const FIRST_TRIES = 3;
const PRIVATE_CODE = 4003;
const CHAT_KEEP = 500;
const READ_KEY = 'smriti.chatRead';

const sockets = new Set();
let disabled = false;

function socketUrl(path) {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${location.host}${path}`;
}

// One reconnecting WebSocket. Status: off, connecting, open, unavailable, private.
// While `stayOpen()` is true it is kept up even when the page is hidden.
function createSocket(path, onMessage, onStatus, stayOpen = () => false) {
  let ws = null;
  let status = 'off';
  let closed = false;
  let everOpen = false;
  let failures = 0;
  let delay = BACKOFF_MIN;
  let attempt = 0;
  let retryTimer = null;
  let pingTimer = null;
  let hideTimer = null;

  const resting = () => document.hidden && !stayOpen();

  function setStatus(next) {
    if (status === next) return;
    status = next;
    onStatus(next);
  }

  function stopPing() {
    clearInterval(pingTimer);
    pingTimer = null;
  }

  function startPing() {
    stopPing();
    if (resting()) return;
    pingTimer = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send('ping');
    }, PING_MS);
  }

  function detach() {
    attempt += 1;
    clearTimeout(retryTimer);
    retryTimer = null;
    stopPing();
    if (!ws) return;
    const old = ws;
    ws = null;
    old.onopen = null;
    old.onmessage = null;
    old.onclose = null;
    old.onerror = null;
    old.close(1000);
  }

  function schedule() {
    if (closed || resting()) return;
    retryTimer = setTimeout(open, delay);
    delay = Math.min(delay * 2, BACKOFF_MAX);
  }

  function refused() {
    detach();
    closed = true;
    sockets.delete(socket);
    setStatus('private');
  }

  function failed(code) {
    ws = null;
    stopPing();
    if (closed) return;
    if (code === PRIVATE_CODE) {
      refused();
      return;
    }
    if (!everOpen) {
      failures += 1;
      if (failures >= FIRST_TRIES) {
        setStatus('unavailable');
        return;
      }
    }
    setStatus('connecting');
    schedule();
  }

  async function open() {
    if (closed) return;
    detach();
    const mine = attempt;
    setStatus('connecting');
    let token = null;
    try {
      token = await getToken();
    } catch {
      token = null;
    }
    if (mine !== attempt || closed) return;
    if (!token) {
      failed(0);
      return;
    }
    try {
      ws = new WebSocket(socketUrl(path), ['smriti', token]);
    } catch {
      failed(0);
      return;
    }
    ws.onopen = () => {
      everOpen = true;
      failures = 0;
      delay = BACKOFF_MIN;
      setStatus('open');
      startPing();
    };
    ws.onmessage = (event) => {
      if (event.data === 'pong') return;
      let msg = null;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!msg || typeof msg.t !== 'string') return;
      if (msg.t === 'error' && msg.code === 'private') refused();
      else onMessage(msg);
    };
    ws.onclose = (event) => failed(event.code);
  }

  const socket = {
    get status() {
      return status;
    },
    start() {
      closed = false;
      sockets.add(socket);
      open();
    },
    retry() {
      failures = 0;
      delay = BACKOFF_MIN;
      socket.start();
    },
    send(obj) {
      if (!ws || ws.readyState !== WebSocket.OPEN) return false;
      ws.send(JSON.stringify(obj));
      return true;
    },
    close() {
      closed = true;
      clearTimeout(hideTimer);
      detach();
      sockets.delete(socket);
      everOpen = false;
      failures = 0;
      delay = BACKOFF_MIN;
      setStatus('off');
    },
    visibility(hidden) {
      clearTimeout(hideTimer);
      if (closed || status === 'unavailable') return;
      if (hidden && !stayOpen()) {
        stopPing();
        clearTimeout(retryTimer);
        hideTimer = setTimeout(() => {
          detach();
          setStatus('connecting');
        }, HIDDEN_CLOSE_MS);
      } else if (ws) {
        startPing();
      } else {
        delay = BACKOFF_MIN;
        open();
      }
    },
  };
  return socket;
}

document.addEventListener('visibilitychange', () => {
  for (const socket of sockets) socket.visibility(document.hidden);
});

const listeners = new Map();

function on(type, fn) {
  if (!listeners.has(type)) listeners.set(type, new Set());
  listeners.get(type).add(fn);
  return () => listeners.get(type).delete(fn);
}

function emit(type, msg) {
  for (const fn of [...(listeners.get(type) || [])]) fn(msg);
}

const state = {
  me: null,
  chat: [],
  tables: [],
  invites: [],
  reports: [],
  online: [],
  voice: { on: false, peers: [] }, // the common voice room
  status: 'off',
};

let hubSocket = null;
let keepHub = false;

function upsertInvite(invite) {
  state.invites = [...state.invites.filter((item) => item.id !== invite.id), invite];
}

// Codes from voice invites that the UI shows as a short note.
const INVITE_ERRORS = {
  slow_down: 'Wait a moment before inviting again.',
  not_in_voice: 'Join the voice room first to invite people.',
};
function apply(msg) {
  if (msg.t === 'hello') {
    state.me = msg.me;
    state.chat = msg.chat || [];
    state.tables = msg.tables || [];
    state.invites = msg.invites || [];
    state.reports = msg.reports || [];
    state.online = msg.online || [];
    state.voice = { on: !!msg.voice?.on, peers: msg.voice?.peers || [] };
    if (ls.get(READ_KEY) == null) markRead();
  } else if (msg.t === 'chat') {
    if (state.chat.some((item) => item.id === msg.msg.id)) return;
    state.chat = [...state.chat, msg.msg].slice(-CHAT_KEEP);
  } else if (msg.t === 'chat.del') {
    state.chat = state.chat.filter((item) => item.id !== msg.id);
  } else if (msg.t === 'coins') {
    if (state.me) state.me.coins = msg.coins;
  } else if (msg.t === 'tables') {
    state.tables = msg.tables || [];
    const live = new Set(state.tables.map((table) => table.id));
    state.invites = state.invites.filter((invite) => live.has(invite.id));
  } else if (msg.t === 'invite') {
    upsertInvite(msg.table);
  } else if (msg.t === 'reports') {
    state.reports = msg.rows || [];
  } else if (msg.t === 'online') {
    state.online = msg.pids || [];
  } else if (msg.t === 'voice') {
    state.voice = { on: state.voice.on, peers: msg.peers || [] };
  } else if (msg.t === 'error' && INVITE_ERRORS[msg.code]) {
    emit('invite.error', { text: INVITE_ERRORS[msg.code] });
  }
  emit(msg.t, msg);
}

function markRead() {
  const last = state.chat[state.chat.length - 1];
  ls.set(READ_KEY, String(last ? last.at : 0));
  emit('unread');
}

export const hub = {
  state,
  on,
  markRead,
  unread() {
    const read = Number(ls.get(READ_KEY, '0')) || 0;
    return state.chat.filter((item) => item.at > read && item.uid !== state.me?.uid).length;
  },
  get disabled() {
    return disabled;
  },
  // Demo and local review builds never open a socket.
  disable() {
    disabled = true;
    state.status = 'unavailable';
  },
  connect() {
    if (disabled || hubSocket) return;
    hubSocket = createSocket('/api/live/hub', apply, (status) => {
      state.status = status;
      // Without an open socket nobody is known to be online or in the voice room.
      if (status !== 'open') state.voice = { on: state.voice.on, peers: [] };
      if (status !== 'open' && state.online.length) {
        state.online = [];
        emit('online', { t: 'online', pids: [] });
      }
      emit('status', status);
    }, () => keepHub);
    hubSocket.start();
  },
  retry() {
    if (disabled) return;
    if (hubSocket) hubSocket.retry();
    else hub.connect();
  },
  // Being in the voice room keeps the socket up while the page is hidden.
  keepOpen(value) {
    if (keepHub === value) return;
    keepHub = value;
    if (document.hidden) hubSocket?.visibility(true);
  },
  send(obj) {
    return hubSocket ? hubSocket.send(obj) : false;
  },
  dismissInvite(id) {
    state.invites = state.invites.filter((invite) => invite.id !== id);
    hub.send({ t: 'invite.clear', table: id });
    emit('invite.clear', id);
  },
  disconnect() {
    if (disabled) return;
    hubSocket?.close();
    hubSocket = null;
    Object.assign(state, { me: null, chat: [], tables: [], invites: [], reports: [], online: [], voice: { on: false, peers: [] }, status: 'off' });
    emit('status', 'off');
  },
};

export function openTable(id, onMessage, onStatus = () => {}) {
  if (disabled) {
    queueMicrotask(() => onStatus('unavailable'));
    return { send: () => false, retry: () => {}, close: () => {} };
  }
  const socket = createSocket(`/api/live/table/${encodeURIComponent(id)}`, onMessage, onStatus);
  socket.start();
  return {
    send: (obj) => socket.send(obj),
    retry: () => socket.retry(),
    close: () => socket.close(),
  };
}

export const personOf = (player) => (player?.pid ? store.peopleById.get(player.pid) : null);

export const playerName = (player) => personOf(player)?.name || player?.label || (player?.pid ? `Reg ${player.pid.replace(/^S/, '')}` : 'Member');

// A button that needs a second press within four seconds.
export function confirmButton(text, confirmText, action, cls = 'btn') {
  let timer = null;
  const button = el('button', { type: 'button', class: cls }, text);
  const reset = () => {
    clearTimeout(timer);
    timer = null;
    button.textContent = text;
  };
  button.addEventListener('click', () => {
    if (timer) {
      reset();
      action();
      return;
    }
    button.textContent = confirmText;
    timer = setTimeout(reset, 4000);
  });
  return button;
}
