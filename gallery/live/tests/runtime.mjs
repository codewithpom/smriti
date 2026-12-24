// A small stand-in for the Durable Object runtime, enough to run Hub and Table in plain Node.
import { DatabaseSync } from 'node:sqlite';

export class FakeSocket {
  constructor() { this.sent = []; this.closed = null; this.attachment = null; }
  send(data) { if (this.closed) throw new Error('socket closed'); this.sent.push(JSON.parse(data)); }
  close(code, reason) { this.closed ??= { code, reason }; }
  serializeAttachment(value) { this.attachment = JSON.stringify(value); }
  deserializeAttachment() { return this.attachment === null ? null : JSON.parse(this.attachment); }
  last(type) { return this.sent.filter((m) => m.t === type).at(-1); }
  all(type) { return this.sent.filter((m) => m.t === type); }
}
globalThis.WebSocketPair = class { constructor() { this[0] = new FakeSocket(); this[1] = new FakeSocket(); } };

export function fakeCtx() {
  const db = new DatabaseSync(':memory:');
  const kv = new Map();
  const sockets = [];
  const ctx = {
    writes: 0, alarm: null, id: { toString: () => 'fake' },
    storage: {
      sql: {
        exec(query, ...bindings) {
          if (/^\s*(insert|update|delete|replace)/i.test(query)) ctx.writes++;
          const values = bindings.map((b) => (b === undefined ? null : typeof b === 'boolean' ? Number(b) : b));
          const rows = values.length ? db.prepare(query).all(...values) : /^\s*(select|insert|update|delete|replace|with)/i.test(query) ? db.prepare(query).all() : (db.exec(query), []);
          const plain = rows.map((r) => ({ ...r }));
          return { toArray: () => plain, one: () => { if (plain.length !== 1) throw new Error('expected one row'); return plain[0]; }, [Symbol.iterator]: () => plain[Symbol.iterator]() };
        },
      },
      async get(key) { return structuredClone(kv.get(key)); },
      async put(key, value) { ctx.writes++; kv.set(key, structuredClone(value)); },
      async delete(key) { ctx.writes++; return kv.delete(key); },
      async deleteAll() { ctx.writes++; kv.clear(); },
      async setAlarm(at) { ctx.alarm = Number(at); },
      async getAlarm() { return ctx.alarm; },
      async deleteAlarm() { ctx.alarm = null; },
      transactionSync: (fn) => fn(),
    },
    acceptWebSocket(ws, tags = []) { sockets.push({ ws, tags }); },
    getWebSockets(tag) { return sockets.filter((s) => !s.ws.closed && (!tag || s.tags.includes(tag))).map((s) => s.ws); },
    getTags(ws) { return sockets.find((s) => s.ws === ws)?.tags ?? []; },
    setWebSocketAutoResponse() {},
    waitUntil(p) { ctx.pending.push(p); },
    async blockConcurrencyWhile(fn) { return fn(); },
    pending: [], sockets, kv,
  };
  return ctx;
}

// World: one Hub and any number of Tables wired together the way the bindings do it.
export async function world(extra = {}) {
  const { Hub } = await import('../src/hub.js');
  const { Table } = await import('../src/table.js');
  const env = { ...extra }, objects = new Map();
  const namespace = (Class, kind) => ({
    idFromName: (name) => name,
    get: (name) => ({ fetch: (url, init) => object(Class, kind, name).fetch(url instanceof Request ? url : new Request(url, init)) }),
  });
  function object(Class, kind, name) {
    const key = `${kind}:${name}`;
    if (!objects.has(key)) {
      const ctx = fakeCtx();
      const item = new Class(ctx, env);
      item.upgrade = (client) => Object.assign(new Response(null, { status: 200 }), { client });
      item.ctxForTest = ctx;
      objects.set(key, item);
    }
    return objects.get(key);
  }
  env.HUB = namespace(Hub, 'hub');
  env.TABLE = namespace(Table, 'table');
  const hub = () => object(Hub, 'hub', 'hub');
  const table = (id) => object(Table, 'table', id);
  // Drops the in-memory object and rebuilds it on the same storage and sockets, as hibernation does.
  const hibernate = (kind, name) => {
    const old = objects.get(`${kind}:${name}`);
    const item = new (kind === 'hub' ? Hub : Table)(old.ctxForTest, env);
    item.upgrade = old.upgrade;
    item.ctxForTest = old.ctxForTest;
    objects.set(`${kind}:${name}`, item);
  };
  async function join(target, user) {
    const known = new Set(target.ctxForTest.sockets.map((s) => s.ws));
    const response = await target.fetch(new Request('https://live/ws', { headers: { upgrade: 'websocket', 'x-uid': user.uid, 'x-pid': user.pid ?? '', 'x-label': user.label ?? '', 'x-admin': user.admin ? '1' : '' } }));
    await settle();
    const added = target.ctxForTest.sockets.find((s) => !known.has(s.ws));
    return { response, ws: added?.ws ?? null, say: async (m) => { await target.webSocketMessage(added.ws, typeof m === 'string' ? m : JSON.stringify(m)); await settle(); }, target };
  }
  async function settle() {
    for (const item of objects.values()) await Promise.all(item.ctxForTest.pending.splice(0));
    await new Promise((r) => setImmediate(r));
  }
  const post = async (target, path, body) => (await target.fetch(new Request(`https://live${path}`, { method: 'POST', body: JSON.stringify(body) }))).json();
  const drop = async (c) => { c.ws.close(1000, ''); await c.target.webSocketClose(c.ws, 1000, '', true); await settle(); };
  return { env, hub, table, hibernate, join, post, drop, settle, objects: () => [...objects.values()] };
}
export const A = { uid: 'ua', pid: 'S1001' }, B = { uid: 'ub', pid: 'S1002' }, C = { uid: 'uc', pid: 'S1003' }, G = { uid: 'ug', pid: '', label: 'guest' }, ADMIN = { uid: 'adm', pid: '', label: 'boss', admin: true };
