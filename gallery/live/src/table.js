// One game table: seats, moves, the turn timer and the result. Contract: ../CONTRACT.md
import { GAMES } from './games/index.js';
import { readMessage, send, identity, isUpgrade, upgradeResponse, autoPong } from './hub.js';

const CLEANUP_MS = 10 * 60 * 1000;
const MAX_MISSES = 3;
const RANKED_MOVES = 4;
const MAX_INVITED = 50;

const asPlayer = ({ uid, pid, label }) => ({ uid, pid, label });
const reply = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

// A float in [0, 1).
function rng() {
  return crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;
}

export class Table {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.data = undefined;
    autoPong(ctx);
  }

  async load() {
    if (this.data === undefined) {
      const stored = await this.ctx.storage.get('state');
      if (this.data === undefined) this.data = stored ?? null;
    }
    return this.data;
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
    this.data = {
      id,
      game,
      seats,
      private: Boolean(body.private),
      host: asPlayer(host),
      players: [asPlayer(host)],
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
    return this.upgrade(client);
  }

  sockets(closing) {
    return this.ctx.getWebSockets()
      .filter((ws) => ws !== closing)
      .map((ws) => ({ ws, user: ws.deserializeAttachment() }))
      .filter(({ user }) => user && !user.refused);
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
    const input = readMessage(message);
    if (!input || !this.data) {
      send(ws, { t: 'error', code: 'bad_message' });
      return;
    }
    try {
      const code = await this.handle(user, input);
      if (code) send(ws, { t: 'error', code });
    } catch {
      send(ws, { t: 'error', code: 'bad_message' });
    }
  }

  // Returns an error code, or nothing when the message was accepted.
  handle(user, input) {
    switch (input.t) {
      case 'sit': return this.sit(user);
      case 'leave': return this.leave(user);
      case 'start': return this.start(user);
      case 'move': return this.move(user, input.move);
      case 'resign': return this.resign(user);
      default: return 'bad_message';
    }
  }

  async webSocketClose(ws) {
    try {
      ws.close(1000);
    } catch {
      // Already closed.
    }
    const user = ws.deserializeAttachment();
    if (!user || user.refused) return;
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

  async seat(user) {
    this.data.players.push(asPlayer(user));
    if (this.data.players.length >= this.data.seats) {
      await this.begin();
      return;
    }
    await this.save();
    this.broadcast();
    await this.updateLobby();
  }

  sit(user) {
    if (this.seatOf(user.uid) !== null) return undefined;
    if (this.data.status !== 'waiting' || this.data.players.length >= this.data.seats) return 'full';
    if (!this.allowed(user)) return 'private';
    return this.seat(user);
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
    return this.begin();
  }

  async begin() {
    const data = this.data;
    data.state = GAMES[data.game].create(data.players.length, rng);
    data.status = 'playing';
    data.misses = data.players.map(() => 0);
    data.deadline = Date.now() + GAMES[data.game].turnMs;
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
    if (restart) data.deadline = Date.now() + engine.turnMs;
    await this.save();
    if (restart) await this.ctx.storage.setAlarm(data.deadline);
    this.broadcast();
  }

  end(winners, draw, reason) {
    this.data.status = 'finished';
    this.data.deadline = null;
    this.data.result = { winners, draw: Boolean(draw), reason };
  }

  async finish() {
    const data = this.data;
    const { winners, draw, reason } = data.result;
    const abandoned = data.abandoned || reason === 'resign' || reason === 'timeout' || reason === 'forfeit';
    data.cleanupAt = Date.now() + CLEANUP_MS;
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
    });
  }

  // Removes a seat that resigned or timed out.
  forfeit(seat, reason) {
    const data = this.data;
    const active = data.players.map((_, index) => index).filter((index) => !data.dropped.includes(index));
    data.abandoned = true;
    data.events = [];
    if (active.length <= 2) {
      this.end(active.filter((index) => index !== seat), false, reason);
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
    data.moves += 1;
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
      data.misses[seat] += 1;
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
