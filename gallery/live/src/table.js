// One game table: seats, moves, the turn timer and the result. Contract: ../CONTRACT.md
import { GAMES } from './games/index.js';
import { readMessage, send, identity, isUpgrade, upgradeResponse, autoPong } from './hub.js';
import { createVoiceRoom } from './voice-room.js';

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

const asPlayer = ({ uid, pid, label, team }) => ({ uid, pid, label, ...(team === undefined ? {} : { team }) });
const reply = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

// A float in [0, 1).
function rng() {
  return crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;
}

// Beta testing: a roll picked for this seat through the debug route is used once.
function rngFor(data, seat, rolling) {
  const die = data.dice?.[seat];
  if (!die || !rolling) return rng;
  delete data.dice[seat];
  return () => (die - 0.5) / 6;
}

const turnMs = (engine, state) => engine.turnMsFor?.(state) ?? engine.turnMs;

// A waiting table closes after 2 min with no seated player connected, or 10 min with fewer than 2 seated.
const AWAY_MS = 2 * 60_000;
const ALONE_MS = 10 * 60_000;

export class Table {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.data = undefined;
    this.reacted = new Map(); // uid -> time of the last reaction; never stored
    this.voiceRoom = createVoiceRoom({ env, max: MAX_VOICE, sockets: (closing) => this.sockets(closing), send });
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
    if (pathname === '/debug') return this.debug(body);
    return reply({ ok: false, error: 'not_found' }, 404);
  }

  async init(body) {
    if (this.data) return reply({ ok: false, error: 'exists' }, 409);
    const { id, game, seats, host, start } = body ?? {};
    if (!Object.hasOwn(GAMES, game) || !Number.isInteger(seats) || !host?.uid) return reply({ ok: false, error: 'bad_message' }, 400);
    if (start && !Array.isArray(body.players)) return reply({ ok: false, error: 'bad_message' }, 400);
    const team = GAMES[game].teams ? { team: 0 } : {};
    this.data = {
      v: DATA_VERSION,
      id,
      game,
      seats,
      private: Boolean(body.private),
      host: asPlayer({ ...host, team: undefined }),
      players: start ? body.players.map(asPlayer) : [asPlayer({ ...host, ...team })],
      options: body.options ?? {},
      invited: body.invited ?? [],
      status: 'waiting',
      state: null,
      deadline: null,
      moves: 0,
      misses: [],
      dropped: [],
      events: [],
      result: null,
      cleanupAt: null,
      rematch: [],
      rematchId: null,
    };
    // A rematch begins at once; begin() saves.
    if (start) await this.begin();
    else await this.save();
    await this.watchIdle();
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

  // Beta testing: read or edit a running UNO table, or pick a Ludo roll. Only the key-protected Pages route calls this.
  async debug(body) {
    const data = this.data;
    if (data?.state && data.game === 'ludo') return this.debugDice(body);
    if (!data?.state || data.game !== 'uno') return reply({ ok: false, error: 'not_found' }, 404);
    const state = data.state;
    const { op, seat, index } = body ?? {};
    if (op !== undefined) {
      const bad = () => reply({ ok: false, error: 'bad_message' }, 400);
      if (data.status !== 'playing') return bad();
      const seated = Number.isInteger(seat) && seat >= 0 && seat < state.seats && !state.dropped.includes(seat);
      const card = { c: body.card?.c, v: body.card?.v };
      const wild = card.c === 'w';
      const real = ['r', 'g', 'b', 'y', 'w'].includes(card.c)
        && (wild ? ['wild', '+4'] : ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'skip', 'rev', '+2']).includes(card.v);
      if (op === 'add' && seated && real) {
        state.hands[seat].push(card);
      } else if (op === 'remove' && seated && real) {
        // The card is named too, so an edit made on an old screen removes nothing else. An empty hand would never end the round.
        const held = state.hands[seat][index];
        if (held?.c !== card.c || held?.v !== card.v || state.hands[seat].length < 2) return bad();
        state.hands[seat].splice(index, 1);
      } else if (op === 'top' && real && ['r', 'g', 'b', 'y'].includes(wild ? body.color : card.c)) {
        state.discard.push(card);
        state.color = wild ? body.color : card.c;
      } else if (op === 'turn' && seated) {
        state.current = seat;
      } else {
        return bad();
      }
      state.drawn = false;
      await this.save();
      this.broadcast();
    }
    return reply({ ok: true, id: data.id, status: data.status, moves: data.moves, players: data.players, state: { ...state, deck: state.deck.length, log: undefined } });
  }

  async debugDice(body) {
    const data = this.data;
    const { op, seat, die } = body ?? {};
    if (op !== undefined) {
      const seated = Number.isInteger(seat) && seat >= 0 && seat < data.players.length;
      // A null die goes back to a random roll.
      if (op !== 'die' || data.status !== 'playing' || !seated || !(die === null || [1, 2, 3, 4, 5, 6].includes(die))) {
        return reply({ ok: false, error: 'bad_message' }, 400);
      }
      data.dice = { ...data.dice, [seat]: die };
      await this.save();
    }
    return reply({ ok: true, id: data.id, game: data.game, status: data.status, players: data.players, turn: this.turn()[0] ?? null, die: data.state.die, dice: data.dice ?? {} });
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
    const talking = this.voiceRoom.peers();
    if (talking.length) send(server, { t: 'voice', peers: talking });
    // Someone whose connection dropped around the vote is counted, or told where the others went.
    if (data.rematchId && data.rematch.includes(this.seatOf(user.uid))) send(server, { t: 'rematch', id: data.rematchId });
    else await this.offerRematch();
    await this.watchIdle();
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
  message(user, online, watchers) {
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
      watchers,
      events: data.events,
      rematch: data.rematch ?? [],
    };
  }

  broadcast(closing) {
    const sockets = this.sockets(closing);
    const online = new Set(sockets.map(({ user }) => user.uid));
    const watchers = new Map();
    for (const { user } of sockets) {
      if (this.seatOf(user.uid) === null) watchers.set(user.uid, { pid: user.pid, label: user.label });
    }
    for (const { ws, user } of sockets) send(ws, this.message(user, online, [...watchers.values()]));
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
      const code = await (this.voiceRoom.owns(input.t) ? this.voiceRoom.handle(ws, user, input) : this.handle(ws, user, input));
      if (code) send(ws, { t: 'error', code });
    } catch {
      send(ws, { t: 'error', code: 'bad_message' });
    }
  }

  // Returns an error code, or nothing when the message was accepted.
  handle(ws, user, input) {
    switch (input.t) {
      case 'sit': return this.sit(user, input.team);
      case 'team': return this.team(user, input.team);
      case 'react': return this.react(user, input.r);
      case 'leave': return this.leave(user);
      case 'start': return this.start(user);
      case 'move': return this.move(user, input.move);
      case 'resign': return this.resign(user);
      case 'rematch': return this.rematch(ws, user);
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
    const leaving = this.voiceRoom.left(ws);
    await this.load();
    if (this.data) {
      // A player who leaves mid-game keeps the seat until the timer runs out.
      this.broadcast(ws);
      // A rematch no longer waits for someone who has left.
      await this.offerRematch(ws);
      await this.watchIdle(ws);
    }
    await leaving;
  }

  async webSocketError(ws) {
    await this.webSocketClose(ws);
  }

  hub() {
    return this.env.HUB.get(this.env.HUB.idFromName('hub'));
  }

  async notifyHub(path, body) {
    try {
      await this.hub().fetch(`https://live${path}`, { method: 'POST', body: JSON.stringify(body) });
    } catch {
      // The game goes on; the lobby drops stale tables by itself.
    }
  }

  updateLobby() {
    const { id, status, players } = this.data;
    return this.notifyHub('/table-update', { id, status, players });
  }

  // Starts or re-arms the idle clocks of a waiting table; the closing socket does not count as online.
  // Clocks are stored so they survive hibernation; storage from before this change reads them as unset.
  async watchIdle(closing) {
    const data = this.data;
    if (!data || data.status !== 'waiting') return;
    const now = Date.now();
    const before = `${data.awaySince}|${data.aloneSince}`;
    const online = new Set(this.sockets(closing).map(({ user }) => user.uid));
    const connected = data.players.some((player) => online.has(player.uid));
    data.awaySince = connected ? null : (data.awaySince ?? now);
    data.aloneSince = data.players.length >= 2 ? null : (data.aloneSince ?? now);
    const due = [
      data.awaySince === null ? null : data.awaySince + AWAY_MS,
      data.aloneSince === null ? null : data.aloneSince + ALONE_MS,
    ].filter((at) => at !== null);
    if (due.length && Math.min(...due) <= now) return this.closeIdle();
    if (`${data.awaySince}|${data.aloneSince}` !== before) await this.save();
    if (due.length) await this.ctx.storage.setAlarm(Math.min(...due));
    else await this.ctx.storage.deleteAlarm();
  }

  async closeIdle() {
    const id = this.data.id;
    for (const ws of this.ctx.getWebSockets()) {
      try {
        send(ws, { t: 'error', code: 'closed' });
        ws.close(1000, 'closed');
      } catch {
        // Already closed.
      }
    }
    this.data = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    await this.notifyHub('/table-update', { id, status: 'finished', players: [] });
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
    // Last, since it may close the table.
    await this.watchIdle();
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
    // Last, since it may close the table.
    await this.watchIdle();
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
    // Some moves are also allowed out of turn (UNO's call and catch).
    const anytime = !data.dropped.includes(seat) && Boolean(engine.anytime?.(data.state, seat, move));
    if (!anytime && !previous.includes(seat)) return 'not_your_turn';
    let next;
    try {
      next = engine.move(data.state, seat, move, rngFor(data, seat, move?.roll === true));
    } catch {
      return 'illegal';
    }
    data.state = next.state;
    data.events = next.events ?? [];
    // Such a move leaves the clock, the missed turns and the ranked move count alone.
    if (anytime) {
      await this.save();
      this.broadcast();
      return;
    }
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

  async rematch(ws, user) {
    const data = this.data;
    const seat = this.seatOf(user.uid);
    if (seat === null || data.dropped.includes(seat)) return 'not_seated';
    if (data.status !== 'finished') return 'illegal';
    if (data.rematchId) {
      send(ws, { t: 'rematch', id: data.rematchId });
      return;
    }
    data.rematch ??= [];
    if (!data.rematch.includes(seat)) {
      data.rematch.push(seat);
      await this.save();
      this.broadcast();
    }
    await this.offerRematch();
  }

  // Makes the new table once everyone still here has voted. `closing` is a socket on its way out.
  async offerRematch(closing) {
    const data = this.data;
    if (data?.status !== 'finished' || data.rematchId || this.rematching || !data.rematch?.length) return;
    const online = new Set(this.sockets(closing).map(({ user }) => user.uid));
    const waiting = data.players.some((player, seat) => !data.dropped.includes(seat) && online.has(player.uid) && !data.rematch.includes(seat));
    const voters = data.players.filter((player, seat) => data.rematch.includes(seat) && online.has(player.uid));
    const { teams, min } = GAMES[data.game];
    if (waiting || voters.length < min || (teams && ![0, 1].every((team) => voters.some((player) => player.team === team)))) return;
    const host = voters.find((player) => player.uid === data.host.uid) ?? voters[0];
    const { game, options } = data;
    // Everyone who played may watch the next one, also when the table is private.
    const invited = [...new Set([...data.invited, ...data.players.map((player) => player.pid)])].filter(Boolean);
    let id = null;
    // Kept in memory only: a restart ends the call too, and the next vote tries again.
    this.rematching = true;
    try {
      const response = await this.hub().fetch('https://live/rematch', {
        method: 'POST',
        body: JSON.stringify({ game, private: data.private, host, players: voters, options, invited }),
      });
      if (response.ok) ({ id } = await response.json());
    } catch {
      // The votes stay, so asking again tries again.
    } finally {
      this.rematching = false;
    }
    // The cleanup alarm may have deleted the table meanwhile.
    if (!id || this.data !== data) return;
    data.rematchId = id;
    await this.save();
    for (const { ws } of this.sockets(closing)) send(ws, { t: 'rematch', id });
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
    if (data.status === 'waiting') return this.watchIdle();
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
      const next = data.misses[seat] >= MAX_MISSES ? null : engine.timeout(data.state, seat, rngFor(data, seat, engine.view(data.state, null)?.phase === 'roll'));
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
