// One game table: seats, moves, the turn timer and the result. Contract: ../CONTRACT.md
import { GAMES } from './games/index.js';
import { readMessage, send, identity, isUpgrade, upgradeResponse, autoPong } from './hub.js';

const CLEANUP_MS = 10 * 60 * 1000;
const MAX_MISSES = 3;
const RANKED_MOVES = 4;
const MAX_INVITED = 50;
const MAX_SIDE = 4;
const DATA_VERSION = 2;
const REACTIONS = new Set(['gg', 'bro', 'clutch', 'duck', 'rip', 'fire', 'lol', 'sus']);
const REACT_MS = 2000;
// Toss phases are decided for an absent seat and never count towards a forfeit.
const TOSS_PHASES = new Set(['toss', 'choose']);
const MAX_VOICE = 8;
const MAX_SIGNAL = 32768; // SDP is large; everything else keeps the limit in readMessage

const asPlayer = ({ uid, pid, label, team }) => ({ uid, pid, label, ...(team === undefined ? {} : { team }) });
const reply = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

// A float in [0, 1).
function rng() {
  return crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;
}

const turnMs = (engine, state) => engine.turnMsFor?.(state) ?? engine.turnMs;

function readSignal(message) {
  if (typeof message !== 'string' || message.length > MAX_SIGNAL) return null;
  try {
    const value = JSON.parse(message);
    return value?.t === 'voice.signal' ? value : null;
  } catch {
    return null;
  }
}

export class Table {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.data = undefined;
    this.reacted = new Map(); // uid -> time of the last reaction; never stored
    autoPong(ctx);
  }

  async load() {
    if (this.data === undefined) {
      const stored = await this.ctx.storage.get('state');
      if (this.data === undefined) {
        if (stored && stored.v !== DATA_VERSION) await this.discard(stored);
        else this.data = stored ?? null;
      }
    }
    return this.data;
  }

  // A table stored by an older version cannot be played on.
  async discard(stored) {
    this.data = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    await this.notifyHub('/table-update', { id: stored.id, status: 'finished', players: [] });
  }

  save() {
    return this.ctx.storage.put('state', this.data);
  }

  upgrade(client) {
    return upgradeResponse(client);
  }

  async fetch(request) {
    await this.load();
    if (isUpgrade(request)) return this.connect(request);
    if (request.method !== 'POST') return reply({ ok: false, error: 'not_found' }, 404);
    let body;
    try {
      body = await request.json();
    } catch {
      return reply({ ok: false, error: 'bad_message' }, 400);
    }
    const { pathname } = new URL(request.url);
    if (pathname === '/init') return this.init(body);
    if (pathname === '/invite') return this.invite(body);
    return reply({ ok: false, error: 'not_found' }, 404);
  }

  async init(body) {
    if (this.data) return reply({ ok: false, error: 'exists' }, 409);
    const { id, game, seats, host } = body ?? {};
    if (!Object.hasOwn(GAMES, game) || !Number.isInteger(seats) || !host?.uid) return reply({ ok: false, error: 'bad_message' }, 400);
    const team = GAMES[game].teams ? { team: 0 } : {};
    this.data = {
      v: DATA_VERSION,
      id,
      game,
      seats,
      private: Boolean(body.private),
      host: asPlayer({ ...host, team: undefined }),
      players: [asPlayer({ ...host, ...team })],
      options: body.options ?? {},
      invited: [],
      status: 'waiting',
      state: null,
      deadline: null,
      moves: 0,
      misses: [],
      dropped: [],
      events: [],
      result: null,
      cleanupAt: null,
    };
    await this.save();
    return reply({ ok: true });
  }

  async invite(body) {
    if (!this.data) return reply({ ok: false, error: 'not_found' }, 404);
    const pid = body?.pid;
    if (typeof pid !== 'string' || !pid || this.data.invited.includes(pid) || this.data.invited.length >= MAX_INVITED) {
      return reply({ ok: true });
    }
    this.data.invited.push(pid);
    await this.save();
    return reply({ ok: true });
  }

  seatOf(uid) {
    const seat = this.data.players.findIndex((player) => player.uid === uid);
    return seat < 0 ? null : seat;
  }

  allowed(user) {
    if (!this.data.private) return true;
    return this.data.host.uid === user.uid
      || this.seatOf(user.uid) !== null
      || Boolean(user.pid && this.data.invited.includes(user.pid));
  }

  async connect(request) {
    if (!this.data) return reply({ ok: false, error: 'not_found' }, 404);
    const user = identity(request);
    if (!user) return reply({ ok: false, error: 'unauthorized' }, 401);
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [user.uid]);
    if (!this.allowed(user)) {
      server.serializeAttachment({ ...user, refused: true });
      // The message comes first: a close sent during the handshake may not reach the browser.
      send(server, { t: 'error', code: 'private' });
      server.close(4003, 'private');
      return this.upgrade(client);
    }
    server.serializeAttachment(user);
    const data = this.data;
    const hostReturns = data.status === 'waiting'
      && data.host.uid === user.uid
      && this.seatOf(user.uid) === null
      && data.players.length < data.seats;
    if (hostReturns) await this.seat(user);
    else this.broadcast();
    const talking = this.voiceSockets();
    if (talking.length) send(server, this.voiceMessage(talking));
    return this.upgrade(client);
  }

  sockets(closing) {
    return this.ctx.getWebSockets()
      .filter((ws) => ws !== closing)
      .map((ws) => ({ ws, user: ws.deserializeAttachment() }))
      .filter(({ user }) => user && !user.refused);
  }

  // The team a new or switching player gets; null when the asked (or every) side is full.
  side(wanted, self = null) {
    const size = [0, 0];
    this.data.players.forEach((player, seat) => {
      if (seat !== self) size[player.team] += 1;
    });
    const team = wanted ?? (size[1] < size[0] ? 1 : 0);
    return size[team] < Math.min(MAX_SIDE, this.data.seats - 1) ? team : null;
  }

  sidesReady() {
    if (!GAMES[this.data.game].teams) return true;
    return [0, 1].every((team) => this.data.players.some((player) => player.team === team));
  }

  turn() {
    if (this.data.status !== 'playing') return [];
    return GAMES[this.data.game].turn(this.data.state);
  }

  // The message for one viewer. The engine state itself never leaves the object.
  message(user, online) {
    const data = this.data;
    const engine = GAMES[data.game];
    const you = this.seatOf(user.uid);
    const turn = this.turn();
    return {
      t: 'state',
      id: data.id,
      game: data.game,
      seats: data.seats,
      status: data.status,
      private: data.private,
      host: data.host,
      options: data.options,
      players: data.players.map((player) => ({ ...player, online: online.has(player.uid) })),
      you,
      view: data.state ? engine.view(data.state, you) : null,
      turn,
      legal: you !== null && turn.includes(you) ? engine.legal(data.state, you) : null,
      deadline: data.deadline,
      result: data.result,
      spectators: [...online].filter((uid) => this.seatOf(uid) === null).length,
      events: data.events,
    };
  }

  broadcast(closing) {
    const sockets = this.sockets(closing);
    const online = new Set(sockets.map(({ user }) => user.uid));
    for (const { ws, user } of sockets) send(ws, this.message(user, online));
  }

  async webSocketMessage(ws, message) {
    const user = ws.deserializeAttachment();
    if (!user || user.refused) return;
    await this.load();
    const input = readMessage(message) ?? readSignal(message);
    if (!input || !this.data) {
      send(ws, { t: 'error', code: 'bad_message' });
      return;
    }
    try {
      const code = input.t.startsWith('voice.') ? this.voice(ws, user, input) : await this.handle(user, input);
      if (code) send(ws, { t: 'error', code });
    } catch {
      send(ws, { t: 'error', code: 'bad_message' });
    }
  }

  // Returns an error code, or nothing when the message was accepted.
  handle(user, input) {
    switch (input.t) {
      case 'sit': return this.sit(user, input.team);
      case 'team': return this.team(user, input.team);
      case 'react': return this.react(user, input.r);
      case 'leave': return this.leave(user);
      case 'start': return this.start(user);
      case 'move': return this.move(user, input.move);
      case 'resign': return this.resign(user);
      default: return 'bad_message';
    }
  }

  // Voice membership is kept in the socket attachment only, so it survives hibernation.
  voiceSockets(closing) {
    return this.sockets(closing)
      .filter(({ user }) => user.voice)
      .sort((a, b) => a.user.voice.at - b.user.voice.at);
  }

  voiceMessage(talking) {
    return { t: 'voice', peers: talking.map(({ user: { uid, pid, label, voice } }) => ({ uid, pid, label, muted: voice.muted })) };
  }

  broadcastVoice(closing) {
    const value = this.voiceMessage(this.voiceSockets(closing));
    for (const { ws } of this.sockets(closing)) send(ws, value);
  }

  // The Table only passes signalling; the audio goes from browser to browser.
  voice(ws, user, input) {
    switch (input.t) {
      case 'voice.join': return this.voiceJoin(ws, user);
      case 'voice.leave':
        if (user.voice) {
          ws.serializeAttachment({ ...user, voice: undefined });
          this.broadcastVoice();
        }
        return undefined;
      case 'voice.mute':
        if (typeof input.muted !== 'boolean') return 'bad_message';
        if (user.voice && user.voice.muted !== input.muted) {
          ws.serializeAttachment({ ...user, voice: { ...user.voice, muted: input.muted } });
          this.broadcastVoice();
        }
        return undefined;
      case 'voice.signal': return this.voiceSignal(user, input);
      default: return 'bad_message';
    }
  }

  voiceJoin(ws, user) {
    const others = this.voiceSockets().filter((other) => other.user.uid !== user.uid);
    if (others.length >= MAX_VOICE) return 'voice_full';
    const replaced = this.voiceSockets(ws).filter((other) => other.user.uid === user.uid);
    for (const other of replaced) other.ws.serializeAttachment({ ...other.user, voice: undefined });
    ws.serializeAttachment({ ...user, voice: user.voice ?? { muted: false, at: Date.now() } });
    this.broadcastVoice();
    // A list without its own uid tells a replaced tab to hang up and release the microphone.
    for (const other of replaced) send(other.ws, this.voiceMessage(others));
    return undefined;
  }

  voiceSignal(user, { to, data }) {
    const key = data?.description ? 'description' : data?.candidate ? 'candidate' : null;
    if (typeof to !== 'string' || !key || typeof data[key] !== 'object') return 'bad_message';
    if (!user.voice || to === user.uid) return undefined;
    const target = this.voiceSockets().find((other) => other.user.uid === to);
    if (target) send(target.ws, { t: 'voice.signal', from: user.uid, data: { [key]: data[key] } });
    return undefined;
  }

  async webSocketClose(ws) {
    try {
      ws.close(1000);
    } catch {
      // Already closed.
    }
    const user = ws.deserializeAttachment();
    if (!user || user.refused) return;
    if (user.voice) this.broadcastVoice(ws);
    await this.load();
    // A player who leaves mid-game keeps the seat until the timer runs out.
    if (this.data) this.broadcast(ws);
  }

  async webSocketError(ws) {
    await this.webSocketClose(ws);
  }

  async notifyHub(path, body) {
    try {
      const hub = this.env.HUB.get(this.env.HUB.idFromName('hub'));
      await hub.fetch(`https://live${path}`, { method: 'POST', body: JSON.stringify(body) });
    } catch {
      // The game goes on; the lobby drops stale tables by itself.
    }
  }

  updateLobby() {
    const { id, status, players } = this.data;
    return this.notifyHub('/table-update', { id, status, players });
  }

  async seat(user, wanted) {
    const player = asPlayer({ ...user, team: undefined });
    // A full side only refuses someone who asked for it; a returning host takes whatever is free.
    if (GAMES[this.data.game].teams) player.team = this.side(wanted) ?? this.side();
    this.data.players.push(player);
    if (this.data.players.length >= this.data.seats && this.sidesReady()) {
      await this.begin();
      return;
    }
    await this.save();
    this.broadcast();
    await this.updateLobby();
  }

  sit(user, team) {
    const { teams } = GAMES[this.data.game];
    if (teams && team !== undefined && team !== 0 && team !== 1) return 'bad_message';
    if (this.seatOf(user.uid) !== null) return undefined;
    if (this.data.status !== 'waiting' || this.data.players.length >= this.data.seats) return 'full';
    if (!this.allowed(user)) return 'private';
    if (teams && this.side(team) === null) return 'team_full';
    return this.seat(user, team);
  }

  async team(user, team) {
    if (!GAMES[this.data.game].teams || (team !== 0 && team !== 1)) return 'bad_message';
    const seat = this.seatOf(user.uid);
    if (seat === null) return 'not_seated';
    if (this.data.status !== 'waiting') return 'illegal';
    const player = this.data.players[seat];
    if (player.team === team) return undefined;
    if (this.side(team, seat) === null) return 'team_full';
    player.team = team;
    await this.save();
    this.broadcast();
    await this.updateLobby();
  }

  // Open to everyone connected; nothing is stored.
  react(user, r) {
    if (!REACTIONS.has(r)) return 'bad_message';
    const now = Date.now();
    if (now - (this.reacted.get(user.uid) ?? -REACT_MS) < REACT_MS) return undefined;
    this.reacted.set(user.uid, now);
    const value = { t: 'react', r, seat: this.seatOf(user.uid), by: asPlayer({ ...user, team: undefined }) };
    for (const { ws } of this.sockets()) send(ws, value);
  }

  async leave(user) {
    const seat = this.seatOf(user.uid);
    if (seat === null) return 'not_seated';
    if (this.data.status !== 'waiting') return 'illegal';
    this.data.players.splice(seat, 1);
    await this.save();
    this.broadcast();
    await this.updateLobby();
  }

  start(user) {
    if (this.data.host.uid !== user.uid) return 'not_host';
    if (this.data.status !== 'waiting' || this.data.players.length < GAMES[this.data.game].min) return 'illegal';
    if (!this.sidesReady()) return 'team_empty';
    return this.begin();
  }

  async begin() {
    const data = this.data;
    const engine = GAMES[data.game];
    const options = engine.teams ? { ...data.options, teams: data.players.map((player) => player.team) } : data.options;
    data.state = engine.create(data.players.length, rng, options);
    data.status = 'playing';
    data.misses = data.players.map(() => 0);
    data.deadline = Date.now() + turnMs(engine, data.state);
    await this.save();
    await this.ctx.storage.setAlarm(data.deadline);
    this.broadcast();
    await this.updateLobby();
  }

  // Saves once after a change to a running game, then tells everyone. `previous` is the turn before the change.
  async advance(previous) {
    const data = this.data;
    const engine = GAMES[data.game];
    if (data.status === 'playing') {
      const outcome = engine.result(data.state);
      if (outcome) this.end(outcome.winners, outcome.draw, outcome.draw ? 'draw' : 'win');
    }
    if (data.status === 'finished') {
      await this.finish();
      return;
    }
    const turn = engine.turn(data.state);
    // When seats act at the same time, the first one to act does not restart the other's clock.
    const restart = !(turn.length < previous.length && turn.every((seat) => previous.includes(seat)));
    if (restart) data.deadline = Date.now() + turnMs(engine, data.state);
    await this.save();
    if (restart) await this.ctx.storage.setAlarm(data.deadline);
    this.broadcast();
  }

  end(winners, draw, reason) {
    this.data.status = 'finished';
    this.data.deadline = null;
    this.data.result = { winners: winners.filter((seat) => !this.data.dropped.includes(seat)), draw: Boolean(draw), reason };
  }

  async finish() {
    const data = this.data;
    const { winners, draw, reason } = data.result;
    const abandoned = data.abandoned || reason === 'resign' || reason === 'timeout' || reason === 'forfeit';
    data.cleanupAt = Date.now() + CLEANUP_MS;
    const record = GAMES[data.game].record?.(data.state);
    await this.save();
    // Replaces the turn alarm with the one that deletes the storage.
    await this.ctx.storage.setAlarm(data.cleanupAt);
    this.broadcast();
    await this.updateLobby();
    await this.notifyHub('/result', {
      id: data.id,
      game: data.game,
      players: data.players,
      winners: winners.map((seat) => data.players[seat].uid),
      draw,
      ranked: !abandoned || data.moves >= RANKED_MOVES,
      reason,
      private: data.private,
      played: data.moves,
      summary: record?.summary ?? '',
      details: record?.details ?? null,
    });
  }

  // Removes a seat that resigned or timed out.
  forfeit(seat, reason) {
    const data = this.data;
    const active = data.players.map((_, index) => index).filter((index) => !data.dropped.includes(index));
    data.abandoned = true;
    data.events = [];
    const engine = GAMES[data.game];
    const others = active.filter((index) => index !== seat);
    const team = data.players[seat].team;
    // Play goes on while the side (or, without teams, more than one other player) is still there.
    const goesOn = engine.teams ? others.some((index) => data.players[index].team === team) : others.length > 1;
    if (!goesOn) {
      this.end(engine.teams ? others.filter((index) => data.players[index].team !== team) : others, false, reason);
      return;
    }
    data.state = GAMES[data.game].drop(data.state, seat);
    data.dropped.push(seat);
  }

  async move(user, move) {
    const seat = this.seatOf(user.uid);
    if (seat === null) return 'not_seated';
    const data = this.data;
    if (data.status !== 'playing') return 'illegal';
    const engine = GAMES[data.game];
    const previous = engine.turn(data.state);
    if (!previous.includes(seat)) return 'not_your_turn';
    let next;
    try {
      next = engine.move(data.state, seat, move, rng);
    } catch {
      return 'illegal';
    }
    data.state = next.state;
    data.events = next.events ?? [];
    if (!next.setup) data.moves += 1;
    data.misses[seat] = 0;
    await this.advance(previous);
  }

  async resign(user) {
    const seat = this.seatOf(user.uid);
    if (seat === null) return 'not_seated';
    const data = this.data;
    if (data.status !== 'playing' || data.dropped.includes(seat)) return 'illegal';
    const previous = this.turn();
    this.forfeit(seat, 'resign');
    await this.advance(previous);
  }

  async alarm() {
    await this.load();
    const data = this.data;
    if (!data) return;
    const now = Date.now();
    if (data.status === 'finished') {
      if (now < data.cleanupAt) {
        await this.ctx.storage.setAlarm(data.cleanupAt);
        return;
      }
      for (const ws of this.ctx.getWebSockets()) ws.close(1000, 'closed');
      this.data = null;
      await this.ctx.storage.deleteAll();
      return;
    }
    if (data.status !== 'playing') return;
    if (now < data.deadline) {
      await this.ctx.storage.setAlarm(data.deadline);
      return;
    }
    const engine = GAMES[data.game];
    data.events = [];
    for (const seat of engine.turn(data.state)) {
      if (data.status !== 'playing') break;
      if (!engine.turn(data.state).includes(seat)) continue;
      if (!TOSS_PHASES.has(engine.view(data.state, null)?.phase)) data.misses[seat] += 1;
      const next = data.misses[seat] >= MAX_MISSES ? null : engine.timeout(data.state, seat, rng);
      if (next === null) this.forfeit(seat, 'timeout');
      else data.state = next;
      if (data.status === 'playing') {
        const outcome = engine.result(data.state);
        // A game that only the timer finished is treated like a timeout for ranking.
        if (outcome) {
          data.abandoned = true;
          this.end(outcome.winners, outcome.draw, outcome.draw ? 'draw' : 'win');
        }
      }
    }
    // An empty previous turn always restarts the clock.
    await this.advance([]);
  }
}
