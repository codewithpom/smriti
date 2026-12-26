// The one shared object: chat, coins, the lobby, invites and the leaderboard. Contract: ../CONTRACT.md
import { GAMES } from './games/index.js';
import { createMusicRoom } from './music.js';
import { createVoiceRoom } from './voice-room.js';

const REWARD = { review: 5, upload: 20, win: 25, draw: 10 };
// Paid awards per person, kind and UTC day.
const CAP = { review: 100, upload: 50, win: 10, draw: 10 };
const HISTORY = 50;
const KEPT = 500;
const KEPT_GAMES = 500;
const PAGE = 30;
// What each game can be set up with. A game that is not listed takes no options.
const OPTIONS = {
  handcricket: {
    overs: { values: [1, 2, 5, 10], standard: 2 },
    wickets: { values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], standard: 3 },
  },
  uno: {
    stack: { values: [false, true], standard: false },
    rounds: { values: [1, 2, 3], standard: 1 },
  },
};
const RATE_COUNT = 5;
const RATE_MS = 10000;
const STALE_MS = 60 * 60 * 1000;
// Turn timers end every game long before this; it only clears entries whose table could not report back.
const STUCK_MS = 24 * 60 * 60 * 1000;
const MAX_TEXT = 500;
const MAX_MESSAGE = 4096;
// Call set-up text is large, so these few messages may be longer.
const MAX_CALL_MESSAGE = 65536;
const CALL_MESSAGES = /"t"\s*:\s*"voice\.(publish|answer|signal)"/;
const CALL_TYPES = new Set(['voice.publish', 'voice.answer', 'voice.signal']);
const MAX_VOICE = 30;
const MAX_KEYS = 100;
const MAX_INVITES = 50;
// Voice invites: one per sender and target per 30 s, one bring per sender per 60 s.
const VOICE_INVITE_MS = 30 * 1000;
const VOICE_BRING_MS = 60 * 1000;
const MAX_MUTE_MINUTES = 60 * 24 * 365;
const TABLE_ID = /^[a-z0-9]{10}$/;
const UID = /^[A-Za-z0-9_-]{1,128}$/;
const PID = /^S\d{1,20}$/;
const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS players (uid TEXT PRIMARY KEY, pid TEXT NOT NULL, label TEXT NOT NULL, coins INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT NOT NULL, pid TEXT NOT NULL, label TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS reports (msg_id INTEGER NOT NULL, uid TEXT NOT NULL, PRIMARY KEY (msg_id, uid))',
  'CREATE TABLE IF NOT EXISTS mutes (uid TEXT PRIMARY KEY, until INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS paid (uid TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (uid, key))',
  'CREATE TABLE IF NOT EXISTS daily (uid TEXT NOT NULL, kind TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (uid, kind))',
  'CREATE TABLE IF NOT EXISTS stats (uid TEXT NOT NULL, game TEXT NOT NULL, wins INTEGER NOT NULL, losses INTEGER NOT NULL, draws INTEGER NOT NULL, PRIMARY KEY (uid, game))',
  'CREATE TABLE IF NOT EXISTS results (id TEXT PRIMARY KEY)',
  'CREATE TABLE IF NOT EXISTS lobby (id TEXT PRIMARY KEY, data TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS invites (table_id TEXT NOT NULL, pid TEXT NOT NULL, sender TEXT NOT NULL, cleared INTEGER NOT NULL, PRIMARY KEY (table_id, pid))',
  // `uids` is ' uid uid ' so one instr() finds a player's games.
  'CREATE TABLE IF NOT EXISTS history (id TEXT PRIMARY KEY, game TEXT NOT NULL, at INTEGER NOT NULL, private INTEGER NOT NULL, uids TEXT NOT NULL, data TEXT NOT NULL, details TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS history_at ON history (at)',
  'CREATE TABLE IF NOT EXISTS rivals (uid TEXT NOT NULL, rival TEXT NOT NULL, game TEXT NOT NULL, wins INTEGER NOT NULL, losses INTEGER NOT NULL, draws INTEGER NOT NULL, PRIMARY KEY (uid, rival, game))',
  'CREATE TABLE IF NOT EXISTS rivals_counted (id INTEGER PRIMARY KEY)',
];

// Returns the message object, or null for anything that is not a small enough JSON object with a string `t`.
export function readMessage(message) {
  if (typeof message !== 'string' || message.length > MAX_CALL_MESSAGE) return null;
  // A long message is only parsed when it says it carries call set-up text.
  const long = message.length > MAX_MESSAGE;
  if (long && !CALL_MESSAGES.test(message)) return null;
  try {
    const value = JSON.parse(message);
    if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.t !== 'string') return null;
    if (long && !CALL_TYPES.has(value.t)) return null;
    return value;
  } catch {
    return null;
  }
}

export function send(ws, value) {
  try {
    ws.send(JSON.stringify(value));
  } catch {
    // The socket is closing; it gets a fresh copy when it reconnects.
  }
}

// Identity headers are set by the Pages Function after the login check.
export function identity(request) {
  const uid = request.headers.get('x-uid') ?? '';
  if (!UID.test(uid)) return null;
  const pid = request.headers.get('x-pid') ?? '';
  return {
    uid,
    pid,
    label: pid ? '' : (request.headers.get('x-label') ?? '').slice(0, 64),
    admin: request.headers.get('x-admin') === '1',
  };
}

export function isUpgrade(request) {
  return request.headers.get('upgrade')?.toLowerCase() === 'websocket';
}

export function upgradeResponse(client) {
  return new Response(null, { status: 101, webSocket: client, headers: { 'sec-websocket-protocol': 'smriti' } });
}

export function autoPong(ctx) {
  if (typeof WebSocketRequestResponsePair === 'undefined' || typeof ctx.setWebSocketAutoResponse !== 'function') return;
  ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
}

const asPlayer = ({ uid, pid, label, team }) => ({ uid, pid, label, ...(team === undefined ? {} : { team }) });
const reply = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

// The full options with the defaults filled in, or null for an unknown key or value.
function tableOptions(game, options) {
  const rules = OPTIONS[game];
  if (!rules) return options === undefined ? {} : null;
  if (options !== undefined && (!options || typeof options !== 'object' || Array.isArray(options))) return null;
  const given = options ?? {};
  if (Object.keys(given).some((key) => !Object.hasOwn(rules, key))) return null;
  const complete = {};
  for (const [key, { values, standard }] of Object.entries(rules)) {
    const value = given[key] === undefined ? standard : given[key];
    if (!values.includes(value)) return null;
    complete[key] = value;
  }
  return complete;
}

function newTableId() {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (byte) => ID_CHARS[byte % ID_CHARS.length]).join('');
}

export class Hub {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    for (const statement of SCHEMA) this.sql(statement);
    this.countOldRivals();
    // The common voice room. Nothing about it is stored.
    this.voiceRoom = createVoiceRoom({
      env,
      max: MAX_VOICE,
      sockets: (closing) => this.sockets(closing),
      send,
      maySpeak: (user) => !this.isMuted(user.uid),
      startMuted: true,
    });
    // Listen together: the queue and position are kept, the listeners live in the socket attachments.
    this.music = createMusicRoom({
      env,
      sql: (query, ...bindings) => this.sql(query, ...bindings),
      sockets: () => this.sockets(),
      send,
      isMuted: (uid) => this.isMuted(uid),
    });
    // Last voice invite times, in memory only.
    this.voiceSent = new Map();
    autoPong(ctx);
  }

  sql(query, ...bindings) {
    return this.ctx.storage.sql.exec(query, ...bindings).toArray();
  }

  upgrade(client) {
    return upgradeResponse(client);
  }

  async fetch(request) {
    if (isUpgrade(request)) return this.connect(request);
    if (request.method !== 'POST') return reply({ ok: false, error: 'not_found' }, 404);
    let body;
    try {
      body = await request.json();
    } catch {
      return reply({ ok: false, error: 'bad_message' }, 400);
    }
    const { pathname } = new URL(request.url);
    if (pathname === '/award') return this.awardRequest(body);
    if (pathname === '/table-update') return this.tableUpdate(body);
    if (pathname === '/result') return this.result(body);
    if (pathname === '/rematch') return this.rematch(body);
    return reply({ ok: false, error: 'not_found' }, 404);
  }

  connect(request) {
    const user = identity(request);
    if (!user) return reply({ ok: false, error: 'unauthorized' }, 401);
    this.remember(user);
    const arrived = Boolean(user.pid) && !this.online().includes(user.pid);
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [user.uid]);
    server.serializeAttachment(user);
    send(server, this.hello(user));
    // The new socket already has the list in its hello.
    if (arrived) this.broadcastOnline(server);
    return this.upgrade(client);
  }

  // Every open socket with its user, leaving out the closing one.
  sockets(closing) {
    return this.ctx.getWebSockets()
      .filter((ws) => ws !== closing)
      .map((ws) => ({ ws, user: ws.deserializeAttachment() }))
      .filter(({ user }) => user && !user.gone);
  }

  // Distinct pids with an open hub socket. Read from the sockets, so it survives hibernation.
  online() {
    const pids = new Set();
    for (const ws of this.ctx.getWebSockets()) {
      const user = ws.deserializeAttachment();
      if (user?.pid && !user.gone) pids.add(user.pid);
    }
    return [...pids].sort();
  }

  broadcastOnline(except) {
    const value = { t: 'online', pids: this.online() };
    for (const ws of this.ctx.getWebSockets()) {
      const user = ws.deserializeAttachment();
      if (ws !== except && user && !user.gone) send(ws, value);
    }
  }

  // Keeps the name fields used by the leaderboard. Writes only when something changed.
  remember({ uid, pid, label }) {
    const [row] = this.sql('SELECT pid, label FROM players WHERE uid = ?', uid);
    if (row && row.pid === pid && row.label === label) return;
    this.sql('INSERT INTO players (uid, pid, label) VALUES (?, ?, ?) ON CONFLICT (uid) DO UPDATE SET pid = excluded.pid, label = excluded.label', uid, pid, label);
  }

  coins(uid) {
    return this.sql('SELECT coins FROM players WHERE uid = ?', uid)[0]?.coins ?? 0;
  }

  hello(user) {
    const chat = this.sql('SELECT id, uid, pid, label, text, at FROM messages ORDER BY id DESC LIMIT ?', HISTORY).reverse();
    const tables = this.lobby();
    const invited = this.invited();
    const invites = [];
    if (user.pid) {
      for (const row of this.sql('SELECT table_id, sender FROM invites WHERE pid = ? AND cleared = 0', user.pid)) {
        const table = tables.find((entry) => entry.id === row.table_id);
        if (table) invites.push({ ...table, from: JSON.parse(row.sender) });
      }
    }
    const hello = {
      t: 'hello',
      me: { ...user, coins: this.coins(user.uid) },
      chat,
      tables: this.visible(tables, user, invited),
      invites,
      online: this.online(),
      voice: { on: Boolean(this.env.SFU_APP_ID && this.env.SFU_APP_SECRET), peers: this.voiceRoom.peers() },
      music: this.music.hello(),
    };
    if (user.admin) hello.reports = this.reports();
    return hello;
  }

  // Lobby entries, after dropping waiting tables older than one hour.
  lobby() {
    const now = Date.now();
    const entries = [];
    for (const row of this.sql('SELECT data FROM lobby')) {
      const entry = JSON.parse(row.data);
      if (now - entry.at > (entry.status === 'waiting' ? STALE_MS : STUCK_MS)) this.forget(entry.id);
      else entries.push(entry);
    }
    return entries.sort((a, b) => a.at - b.at);
  }

  forget(id) {
    this.sql('DELETE FROM lobby WHERE id = ?', id);
    this.sql('DELETE FROM invites WHERE table_id = ?', id);
  }

  invited() {
    return new Set(this.sql('SELECT table_id, pid FROM invites').map((row) => `${row.table_id}:${row.pid}`));
  }

  // A waiting table that everyone left is kept, so it comes back if someone sits, but it is not listed.
  visible(entries, user, invited) {
    return entries.filter((entry) => {
      if (entry.status === 'waiting' && !entry.players.length) return false;
      if (!entry.private) return true;
      return entry.host.uid === user.uid
        || entry.players.some((player) => player.uid === user.uid)
        || Boolean(user.pid && invited.has(`${entry.id}:${user.pid}`));
    });
  }

  broadcast(value, keep = () => true) {
    for (const ws of this.ctx.getWebSockets()) {
      const user = ws.deserializeAttachment();
      if (user && keep(user)) send(ws, value);
    }
  }

  broadcastTables() {
    const entries = this.lobby();
    const invited = this.invited();
    for (const ws of this.ctx.getWebSockets()) {
      const user = ws.deserializeAttachment();
      if (user) send(ws, { t: 'tables', tables: this.visible(entries, user, invited) });
    }
  }

  async webSocketMessage(ws, message) {
    const user = ws.deserializeAttachment();
    if (!user) return;
    const input = readMessage(message);
    if (!input) {
      send(ws, { t: 'error', code: 'bad_message', re: null });
      return;
    }
    try {
      const code = await this.handle(ws, user, input);
      if (code) send(ws, { t: 'error', code, re: input.t.slice(0, 32) });
    } catch {
      send(ws, { t: 'error', code: 'bad_message', re: input.t.slice(0, 32) });
    }
  }

  // Returns an error code, or nothing when the message was accepted.
  handle(ws, user, input) {
    switch (input.t) {
      case 'chat': return this.chat(user, input);
      case 'chat.report': return this.report(user, input);
      case 'chat.del': return this.remove(user, input);
      case 'mute': return this.mute(user, input);
      case 'table.new': return this.newTable(ws, user, input);
      case 'invite': return this.invite(user, input);
      case 'invite.clear': return this.clearInvite(user, input);
      case 'board': return this.board(ws, input);
      case 'coins.board': return this.coinsBoard(ws);
      case 'h2h': return this.headToHead(ws, user, input);
      case 'history': return this.history(ws, user, input);
      case 'history.get': return this.historyRow(ws, user, input);
      case 'voice.kick':
      case 'voice.silence': return this.moderateVoice(user, input);
      case 'voice.invite': return this.voiceInvite(ws, user, input);
      case 'voice.bring': return this.voiceBring(ws, user, input);
      default:
        if (this.music.owns(input.t)) return this.music.handle(ws, user, input);
        return this.voiceRoom.owns(input.t) ? this.voiceRoom.handle(ws, user, input) : 'bad_message';
    }
  }

  async webSocketClose(ws) {
    try {
      ws.close(1000);
    } catch {
      // Already closed.
    }
    // Leaves voice first: that changes the attachment read below.
    const leaving = this.voiceRoom.left(ws);
    // The runtime may still list a closing socket, so it is marked. The mark also makes an error followed by a close count once.
    const user = ws.deserializeAttachment();
    if (user && !user.gone) {
      ws.serializeAttachment({ ...user, gone: true });
      if (user.pid && !this.online().includes(user.pid)) this.broadcastOnline(ws);
      this.music.left(ws);
    }
    await leaving;
  }

  async webSocketError(ws) {
    await this.webSocketClose(ws);
  }

  chat(user, input) {
    const text = typeof input.text === 'string' ? input.text.trim() : '';
    if (!text || text.length > MAX_TEXT) return 'bad_message';
    const now = Date.now();
    if (this.isMuted(user.uid)) return 'muted';
    // Only the newest ids are read, so the cost does not grow with the history.
    const [recent] = this.sql('SELECT COUNT(*) AS n FROM messages WHERE id > (SELECT COALESCE(MAX(id), 0) - 200 FROM messages) AND uid = ? AND at > ?', user.uid, now - RATE_MS);
    if (recent.n >= RATE_COUNT) return 'rate_limited';
    const msg = { uid: user.uid, pid: user.pid, label: user.label, text, at: now };
    const [row] = this.sql('INSERT INTO messages (uid, pid, label, text, at) VALUES (?, ?, ?, ?, ?) RETURNING id', msg.uid, msg.pid, msg.label, msg.text, msg.at);
    if (row.id > KEPT) {
      this.sql('DELETE FROM messages WHERE id <= ?', row.id - KEPT);
      this.sql('DELETE FROM reports WHERE msg_id <= ?', row.id - KEPT);
    }
    this.broadcast({ t: 'chat', msg: { id: row.id, ...msg } });
  }

  reports() {
    return this.sql('SELECT m.id, m.uid, m.pid, m.label, m.text, m.at, COUNT(*) AS count FROM reports r JOIN messages m ON m.id = r.msg_id GROUP BY m.id ORDER BY m.id DESC LIMIT 100');
  }

  sendReports() {
    this.broadcast({ t: 'reports', rows: this.reports() }, (user) => user.admin);
  }

  report(user, input) {
    const { id } = input;
    if (!Number.isInteger(id) || !this.sql('SELECT id FROM messages WHERE id = ?', id).length) return 'bad_message';
    const { uid } = user;
    if (this.sql('SELECT uid FROM reports WHERE msg_id = ? AND uid = ?', id, uid).length) return;
    this.sql('INSERT INTO reports (msg_id, uid) VALUES (?, ?)', id, uid);
    this.sendReports();
  }

  remove(user, input) {
    if (!user.admin) return 'not_admin';
    const { id } = input;
    if (!Number.isInteger(id) || !this.sql('SELECT id FROM messages WHERE id = ?', id).length) return 'bad_message';
    this.sql('DELETE FROM messages WHERE id = ?', id);
    this.sql('DELETE FROM reports WHERE msg_id = ?', id);
    this.broadcast({ t: 'chat.del', id });
    this.sendReports();
  }

  isMuted(uid) {
    const [mute] = this.sql('SELECT until FROM mutes WHERE uid = ?', uid);
    return Boolean(mute && mute.until > Date.now());
  }

  moderateVoice(user, { t, uid }) {
    if (!user.admin) return 'not_admin';
    if (typeof uid !== 'string' || !UID.test(uid)) return 'bad_message';
    return t === 'voice.kick' ? this.voiceRoom.kick(uid) : this.voiceRoom.silence(uid);
  }

  mute(user, input) {
    if (!user.admin) return 'not_admin';
    const { uid, minutes } = input;
    if (typeof uid !== 'string' || !UID.test(uid)) return 'bad_message';
    if (!Number.isFinite(minutes) || minutes < 0 || minutes > MAX_MUTE_MINUTES) return 'bad_message';
    if (minutes === 0) {
      if (this.sql('SELECT uid FROM mutes WHERE uid = ?', uid).length) this.sql('DELETE FROM mutes WHERE uid = ?', uid);
      return;
    }
    const until = Date.now() + Math.round(minutes * 60000);
    this.sql('INSERT INTO mutes (uid, until) VALUES (?, ?) ON CONFLICT (uid) DO UPDATE SET until = excluded.until', uid, until);
    // A chat mute also stops them speaking in the common room.
    return this.voiceRoom.silence(uid);
  }

  table(id) {
    return this.env.TABLE.get(this.env.TABLE.idFromName(id));
  }

  async newTable(ws, user, input) {
    const { game, seats } = input;
    if (typeof game !== 'string' || !Object.hasOwn(GAMES, game)) return 'bad_message';
    if (!Number.isInteger(seats) || seats < GAMES[game].min || seats > GAMES[game].max) return 'bad_message';
    if (typeof input.private !== 'boolean') return 'bad_message';
    const options = tableOptions(game, input.options);
    if (!options) return 'bad_message';
    const open = this.lobby().some((entry) => entry.status === 'waiting' && entry.host.uid === user.uid && entry.players.length);
    if (open) return 'table_limit';
    const id = newTableId();
    const host = asPlayer(user);
    const player = GAMES[game].teams ? { ...host, team: 0 } : host;
    const entry = { id, game, seats, private: input.private, host, players: [player], status: 'waiting', at: Date.now() };
    if (Object.keys(options).length) entry.options = options;
    // Listed before the first await, so a second request cannot slip past the limit.
    this.sql('INSERT INTO lobby (id, data) VALUES (?, ?)', id, JSON.stringify(entry));
    if (!await this.createTable({ id, game, seats, private: input.private, host, options })) return 'bad_message';
    this.broadcastTables();
    send(ws, { t: 'table.new', id });
  }

  // Sets up the listed table's object. A table that could not be set up is taken off the list again.
  async createTable(setup) {
    let created = false;
    try {
      const response = await this.table(setup.id).fetch('https://live/init', { method: 'POST', body: JSON.stringify(setup) });
      created = response.ok;
    } catch {
      created = false;
    }
    if (!created) this.forget(setup.id);
    return created;
  }

  // The voters of a finished table play again: a new table that is already running.
  async rematch(body) {
    const { game, host, players, options, invited } = body ?? {};
    if (!Object.hasOwn(GAMES, game) || !host?.uid || !Array.isArray(players) || !Array.isArray(invited)) {
      return reply({ ok: false, error: 'bad_message' }, 400);
    }
    const id = newTableId();
    const setup = { id, game, seats: players.length, private: Boolean(body.private), host: asPlayer({ ...host, team: undefined }) };
    const entry = { ...setup, players: players.map(asPlayer), status: 'playing', at: Date.now() };
    if (options && Object.keys(options).length) entry.options = options;
    this.sql('INSERT INTO lobby (id, data) VALUES (?, ?)', id, JSON.stringify(entry));
    // Guests keep seeing a private table; `cleared` so they are not asked again.
    for (const pid of invited) this.sql('INSERT INTO invites (table_id, pid, sender, cleared) VALUES (?, ?, ?, 1)', id, pid, JSON.stringify(setup.host));
    if (!await this.createTable({ ...setup, options, players: entry.players, invited, start: true })) {
      return reply({ ok: false, error: 'unavailable' }, 502);
    }
    this.broadcastTables();
    return reply({ ok: true, id });
  }

  async invite(user, input) {
    const { table: id, pid } = input;
    if (typeof id !== 'string' || !TABLE_ID.test(id) || typeof pid !== 'string' || !PID.test(pid) || pid === user.pid) return 'bad_message';
    const entry = this.lobby().find((item) => item.id === id);
    if (!entry) return 'bad_message';
    if (entry.host.uid !== user.uid && !entry.players.some((player) => player.uid === user.uid)) return 'not_seated';
    const code = await this.addInvite(user, entry, pid, false);
    if (code) return code;
    // A private table appears in the guest's list as soon as they are invited.
    this.broadcastTables();
    this.broadcast({ t: 'invite', table: { ...entry, from: asPlayer(user) } }, (other) => other.pid === pid);
  }

  // Lets pid into a private table. A quiet invite (from voice) starts cleared, so it never shows as a pending game invite.
  async addInvite(user, entry, pid, quiet) {
    const id = entry.id;
    const [existing] = this.sql('SELECT cleared FROM invites WHERE table_id = ? AND pid = ?', id, pid);
    if (!existing) {
      const [count] = this.sql('SELECT COUNT(*) AS n FROM invites WHERE table_id = ?', id);
      if (count.n >= MAX_INVITES) return 'full';
      this.sql('INSERT INTO invites (table_id, pid, sender, cleared) VALUES (?, ?, ?, ?)', id, pid, JSON.stringify(asPlayer(user)), quiet ? 1 : 0);
      await this.table(id).fetch('https://live/invite', { method: 'POST', body: JSON.stringify({ pid }) });
    } else if (existing.cleared && !quiet) {
      this.sql('UPDATE invites SET cleared = 0, sender = ? WHERE table_id = ? AND pid = ?', JSON.stringify(asPlayer(user)), id, pid);
    }
    return null;
  }

  // Only people online get a voice invite; nothing is stored for it. Without a table it is to the common voice room.
  async voiceInvite(ws, user, input) {
    const { pid, table: id = null } = input;
    if (typeof pid !== 'string' || !PID.test(pid) || pid === user.pid) return 'bad_message';
    if (id !== null && (typeof id !== 'string' || !TABLE_ID.test(id))) return 'bad_message';
    let entry = null;
    if (id !== null) {
      entry = this.lobby().find((item) => item.id === id);
      if (!entry) return 'bad_message';
      if (entry.host.uid !== user.uid && !entry.players.some((player) => player.uid === user.uid)) return 'not_seated';
    } else if (!this.voiceRoom.peers().some((peer) => peer.uid === user.uid)) return 'not_in_voice';
    if (this.throttled(`invite:${user.uid}:${pid}`, VOICE_INVITE_MS)) return 'slow_down';
    if (entry) {
      const code = await this.addInvite(user, entry, pid, true);
      if (code) return code;
      this.broadcastTables();
    }
    const reached = this.online().includes(pid) ? 1 : 0;
    this.broadcast({ t: 'voice.invite', from: asPlayer(user), table: entry }, (other) => other.pid === pid);
    send(ws, { t: 'voice.invited', n: reached });
  }

  // Invites every person now in the common voice room (except the sender) into a table.
  async voiceBring(ws, user, input) {
    const { table: id } = input;
    if (typeof id !== 'string' || !TABLE_ID.test(id)) return 'bad_message';
    const entry = this.lobby().find((item) => item.id === id);
    if (!entry) return 'bad_message';
    if (entry.host.uid !== user.uid && !entry.players.some((player) => player.uid === user.uid)) return 'not_seated';
    if (this.throttled(`bring:${user.uid}`, VOICE_BRING_MS)) return 'slow_down';
    let n = 0;
    for (const peer of this.voiceRoom.peers().filter((item) => item.uid !== user.uid && PID.test(item.pid))) {
      if (await this.addInvite(user, entry, peer.pid, true)) continue;
      n += 1;
      this.broadcast({ t: 'voice.invite', from: asPlayer(user), table: entry }, (other) => other.pid === peer.pid);
    }
    this.broadcastTables();
    send(ws, { t: 'voice.invited', n });
  }

  // True when the key was used less than ms ago; otherwise it is marked as used now.
  throttled(key, ms) {
    const now = Date.now();
    if (now - (this.voiceSent.get(key) ?? -Infinity) < ms) return true;
    this.voiceSent.set(key, now);
    return false;
  }

  clearInvite(user, input) {
    const { table: id } = input;
    if (typeof id !== 'string' || !TABLE_ID.test(id) || !user.pid) return 'bad_message';
    if (!this.sql('SELECT pid FROM invites WHERE table_id = ? AND pid = ? AND cleared = 0', id, user.pid).length) return;
    this.sql('UPDATE invites SET cleared = 1 WHERE table_id = ? AND pid = ?', id, user.pid);
  }

  board(ws, input) {
    const { game } = input;
    if (game !== null && !(typeof game === 'string' && Object.hasOwn(GAMES, game))) return 'bad_message';
    const rows = this.sql(
      `SELECT s.uid AS uid, COALESCE(p.pid, '') AS pid, COALESCE(p.label, '') AS label,
        SUM(s.wins) AS wins, SUM(s.losses) AS losses, SUM(s.draws) AS draws, COALESCE(p.coins, 0) AS coins
      FROM stats s LEFT JOIN players p ON p.uid = s.uid
      WHERE ? IS NULL OR s.game = ?
      GROUP BY s.uid ORDER BY wins DESC, coins DESC, s.uid LIMIT 50`,
      game,
      game,
    );
    send(ws, { t: 'board', game, rows });
  }

  coinsBoard(ws) {
    const rows = this.sql(
      `SELECT p.uid AS uid, p.pid AS pid, p.label AS label, COALESCE(SUM(s.wins), 0) AS wins,
        COALESCE(SUM(s.losses), 0) AS losses, COALESCE(SUM(s.draws), 0) AS draws, p.coins AS coins
      FROM players p LEFT JOIN stats s ON s.uid = p.uid
      WHERE p.coins > 0
      GROUP BY p.uid ORDER BY p.coins DESC, p.uid LIMIT 50`,
    );
    send(ws, { t: 'board', game: 'coins', rows });
  }

  headToHead(ws, user, input) {
    const { game, uids } = input;
    if (!(typeof game === 'string' && Object.hasOwn(GAMES, game))) return 'bad_message';
    if (!Array.isArray(uids) || !uids.length || uids.length > 8 || !uids.every((uid) => typeof uid === 'string' && UID.test(uid))) return 'bad_message';
    const rows = [...new Set(uids)].filter((uid) => uid !== user.uid).map((uid) => {
      const here = [0, 0, 0];
      const all = [0, 0, 0];
      for (const row of this.sql('SELECT game, wins, losses, draws FROM rivals WHERE uid = ? AND rival = ?', user.uid, uid)) {
        const record = [row.wins, row.losses, row.draws];
        record.forEach((n, i) => {
          all[i] += n;
          if (row.game === game) here[i] += n;
        });
      }
      return { uid, here, all };
    });
    send(ws, { t: 'h2h', game, rows });
  }

  // Adds one result to the record of every pair of people who faced each other.
  countRivals(game, players, winners, draw) {
    for (const me of players) {
      for (const them of players) {
        if (!UID.test(me?.uid ?? '') || !UID.test(them?.uid ?? '') || me.uid === them.uid) continue;
        if (me.team !== undefined && me.team === them.team) continue;
        const won = !draw && winners.includes(me.uid) && !winners.includes(them.uid);
        const lost = !draw && winners.includes(them.uid) && !winners.includes(me.uid);
        if (!draw && !won && !lost) continue;
        this.sql(
          'INSERT INTO rivals (uid, rival, game, wins, losses, draws) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (uid, rival, game) DO UPDATE SET wins = wins + excluded.wins, losses = losses + excluded.losses, draws = draws + excluded.draws',
          me.uid,
          them.uid,
          game,
          won ? 1 : 0,
          lost ? 1 : 0,
          draw ? 1 : 0,
        );
      }
    }
  }

  // Games finished before head to head existed, taken from the history, once.
  countOldRivals() {
    if (this.sql('SELECT id FROM rivals_counted').length) return;
    this.sql('INSERT INTO rivals_counted (id) VALUES (1)');
    for (const { data } of this.sql('SELECT data FROM history')) {
      const { game, players, winners, draw, ranked } = JSON.parse(data);
      if (ranked) this.countRivals(game, players, winners.map((seat) => players[seat].uid), draw);
    }
  }

  history(ws, user, input) {
    const { game, mine, before } = input;
    if (game !== null && !(typeof game === 'string' && Object.hasOwn(GAMES, game))) return 'bad_message';
    if (typeof mine !== 'boolean' || (before !== null && !Number.isFinite(before))) return 'bad_message';
    const me = ` ${user.uid} `;
    const found = this.sql(
      `SELECT data FROM history
      WHERE (? IS NULL OR game = ?) AND (? IS NULL OR at < ?) AND (instr(uids, ?) > 0 OR (private = 0 AND ? = 0))
      ORDER BY at DESC LIMIT ?`,
      game,
      game,
      before,
      before,
      me,
      mine ? 1 : 0,
      PAGE + 1,
    );
    const rows = found.slice(0, PAGE).map((row) => JSON.parse(row.data));
    send(ws, { t: 'history', game, mine, before, rows, more: found.length > PAGE });
  }

  historyRow(ws, user, input) {
    const { id } = input;
    if (typeof id !== 'string') return 'bad_message';
    const [row] = this.sql('SELECT data, details FROM history WHERE id = ? AND (private = 0 OR instr(uids, ?) > 0)', id, ` ${user.uid} `);
    if (!row) return 'not_found';
    send(ws, { t: 'history.row', row: { ...JSON.parse(row.data), details: JSON.parse(row.details) } });
  }

  // Stores a finished game once and keeps the newest ones.
  record({ id, game, players, winners, draw, ranked, reason, private: hidden, summary, details }) {
    if (this.sql('SELECT id FROM history WHERE id = ?', id).length) return;
    // Every game gets its own `at`, so paging by it skips nothing.
    const [last] = this.sql('SELECT at FROM history ORDER BY at DESC LIMIT 1');
    const at = Math.max(Date.now(), (last?.at ?? 0) + 1);
    const seated = players.map((player) => asPlayer(player ?? {}));
    const row = {
      id,
      game,
      at,
      players: seated,
      winners: seated.flatMap((player, seat) => (winners.includes(player.uid) ? [seat] : [])),
      draw: Boolean(draw),
      reason: String(reason ?? ''),
      ranked: Boolean(ranked),
      summary: String(summary ?? '').slice(0, 200),
    };
    this.sql(
      'INSERT INTO history (id, game, at, private, uids, data, details) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id,
      game,
      at,
      hidden ? 1 : 0,
      ` ${seated.map((player) => player.uid).join(' ')} `,
      JSON.stringify(row),
      JSON.stringify(details ?? null),
    );
    this.sql('DELETE FROM history WHERE at <= (SELECT at FROM history ORDER BY at DESC LIMIT 1 OFFSET ?)', KEPT_GAMES);
  }

  // Pays once per (uid, key). A refusal writes nothing, so a capped item can be paid on a later day.
  pay(uid, key, kind, uncapped = false) {
    if (this.sql('SELECT key FROM paid WHERE uid = ? AND key = ?', uid, key).length) return 0;
    const day = new Date(Date.now()).toISOString().slice(0, 10);
    const [count] = this.sql('SELECT n FROM daily WHERE uid = ? AND kind = ? AND day = ?', uid, kind, day);
    const used = count?.n ?? 0;
    if (!uncapped && used >= CAP[kind]) return 0;
    this.sql('INSERT INTO paid (uid, key) VALUES (?, ?)', uid, key);
    if (!uncapped) this.sql('INSERT INTO daily (uid, kind, day, n) VALUES (?, ?, ?, ?) ON CONFLICT (uid, kind) DO UPDATE SET day = excluded.day, n = excluded.n', uid, kind, day, used + 1);
    this.sql("INSERT INTO players (uid, pid, label, coins) VALUES (?, '', '', ?) ON CONFLICT (uid) DO UPDATE SET coins = coins + excluded.coins", uid, REWARD[kind]);
    return REWARD[kind];
  }

  sendCoins(uid) {
    this.broadcast({ t: 'coins', coins: this.coins(uid) }, (user) => user.uid === uid);
  }

  awardRequest(body) {
    const { uid, kind } = body ?? {};
    const keys = Array.isArray(body?.keys) ? body.keys : [body?.key];
    const validKey = (key) => typeof key === 'string' && key.length > 0 && key.length <= 200;
    if (typeof uid !== 'string' || !UID.test(uid) || !Object.hasOwn(REWARD, kind) || keys.length > MAX_KEYS || !keys.every(validKey)) {
      return reply({ ok: false, error: 'bad_message', paid: 0 }, 400);
    }
    let paid = 0;
    // The admin catch-up for old uploads has no daily limit, and names people who have never opened the site.
    const backfill = body.backfill === true && kind === 'upload';
    for (const key of keys) paid += this.pay(uid, key, kind, backfill);
    if (backfill && (body.pid || body.label)) {
      this.sql("UPDATE players SET pid = ?, label = ? WHERE uid = ? AND pid = '' AND label = ''", String(body.pid ?? ''), String(body.label ?? '').slice(0, 64), uid);
    }
    if (paid) this.sendCoins(uid);
    return reply({ ok: true, paid, coins: this.coins(uid) });
  }

  tableUpdate(body) {
    const { id, status, players } = body ?? {};
    if (typeof id !== 'string' || !TABLE_ID.test(id) || !['waiting', 'playing', 'finished'].includes(status)) {
      return reply({ ok: false, error: 'bad_message' }, 400);
    }
    const [row] = this.sql('SELECT data FROM lobby WHERE id = ?', id);
    if (!row) return reply({ ok: true });
    if (status === 'finished') {
      this.forget(id);
    } else {
      if (!Array.isArray(players)) return reply({ ok: false, error: 'bad_message' }, 400);
      const entry = { ...JSON.parse(row.data), status, players: players.map(asPlayer) };
      this.sql('UPDATE lobby SET data = ? WHERE id = ?', JSON.stringify(entry), id);
    }
    this.broadcastTables();
    return reply({ ok: true });
  }

  result(body) {
    const { id, game, players, winners, draw, ranked, played } = body ?? {};
    if (typeof id !== 'string' || !TABLE_ID.test(id) || !Object.hasOwn(GAMES, game) || !Array.isArray(players) || !Array.isArray(winners)) {
      return reply({ ok: false, error: 'bad_message' }, 400);
    }
    if (played > 0) this.record(body);
    if (!ranked || this.sql('SELECT id FROM results WHERE id = ?', id).length) return reply({ ok: true });
    this.sql('INSERT INTO results (id) VALUES (?)', id);
    this.countRivals(game, players, winners, draw);
    const uids = new Set(players.map((player) => player?.uid));
    for (const { ws, user } of this.sockets()) if (uids.has(user.uid)) send(ws, { t: 'h2h.changed' });
    for (const player of players) {
      const { uid } = player ?? {};
      if (typeof uid !== 'string' || !UID.test(uid)) continue;
      const won = !draw && winners.includes(uid);
      this.remember({ uid, pid: String(player.pid ?? ''), label: String(player.label ?? '') });
      this.sql(
        'INSERT INTO stats (uid, game, wins, losses, draws) VALUES (?, ?, ?, ?, ?) ON CONFLICT (uid, game) DO UPDATE SET wins = wins + excluded.wins, losses = losses + excluded.losses, draws = draws + excluded.draws',
        uid,
        game,
        won ? 1 : 0,
        !draw && !won ? 1 : 0,
        draw ? 1 : 0,
      );
      if ((won || draw) && this.pay(uid, `game:${id}`, draw ? 'draw' : 'win')) this.sendCoins(uid);
    }
    return reply({ ok: true });
  }
}
