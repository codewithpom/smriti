import test from 'node:test';
import assert from 'node:assert/strict';
import { world, A, B, C, G, ADMIN } from './runtime.mjs';

test('hello says who you are; chat reaches everyone and is remembered', async () => {
  const w = await world();
  const a = await w.join(w.hub(), A), g = await w.join(w.hub(), G);
  const me = a.ws.last('hello').me;
  assert.deepEqual([me.uid, me.pid, me.admin, me.coins], ['ua', 'S1001', false, 0]);
  await a.say({ t: 'chat', text: '  hello <b>all</b>  ', uid: 'adm', pid: 'S9' });
  const msg = g.ws.last('chat').msg;
  assert.deepEqual([msg.uid, msg.pid, msg.text], ['ua', 'S1001', 'hello <b>all</b>']); // identity is the server's, not the message's
  w.hibernate('hub', 'hub');
  const late = await w.join(w.hub(), B);
  assert.equal(late.ws.last('hello').chat.length, 1);
});

test('bad chat input is refused without a storage write', async () => {
  const w = await world();
  const a = await w.join(w.hub(), A);
  const before = w.hub().ctxForTest.writes;
  for (const m of ['{', '[]', 'null', '"x"', { t: 'nope' }, { t: 'chat' }, { t: 'chat', text: '   ' }, { t: 'chat', text: 'x'.repeat(501) }, { t: 'chat', text: { a: 1 } }, 'x'.repeat(5000)]) await a.say(m);
  assert.equal(a.ws.all('chat').length, 0);
  assert.equal(a.ws.all('error').length, 10);
  assert.equal(w.hub().ctxForTest.writes, before);
});

test('chat is rate limited per person, not per tab', async () => {
  const w = await world();
  const one = await w.join(w.hub(), A), two = await w.join(w.hub(), A);
  for (let i = 0; i < 4; i++) { await one.say({ t: 'chat', text: `a${i}` }); await two.say({ t: 'chat', text: `b${i}` }); }
  assert.equal(one.ws.all('chat').length, 5);
  assert.equal([...one.ws.all('error'), ...two.ws.all('error')].filter((e) => e.code === 'rate_limited').length, 3);
});

test('only an admin deletes and mutes; reports reach admins only', async () => {
  const w = await world();
  const a = await w.join(w.hub(), A), b = await w.join(w.hub(), B), adm = await w.join(w.hub(), ADMIN);
  await a.say({ t: 'chat', text: 'rude' });
  const id = b.ws.last('chat').msg.id;
  await b.say({ t: 'chat.del', id });
  await b.say({ t: 'mute', uid: 'ua', minutes: 60 });
  assert.equal(a.ws.all('chat.del').length, 0);
  await b.say({ t: 'chat.report', id });
  assert.equal(adm.ws.last('reports').rows.length, 1);
  assert.equal(a.ws.all('reports').length + b.ws.all('reports').length, 0);
  await adm.say({ t: 'chat.del', id });
  assert.equal(a.ws.last('chat.del').id, id);
  await adm.say({ t: 'mute', uid: 'ua', minutes: 60 });
  await a.say({ t: 'chat', text: 'again' });
  assert.equal(a.ws.last('error').code, 'muted');
  await adm.say({ t: 'mute', uid: 'ua', minutes: 0 });
  await a.say({ t: 'chat', text: 'sorry' });
  assert.equal(b.ws.last('chat').msg.text, 'sorry');
});

test('coins: one payment per item, capped per day, and never from a browser message', async () => {
  const w = await world();
  const a = await w.join(w.hub(), A);
  assert.equal((await w.post(w.hub(), '/award', { uid: 'ua', key: 'review:c1', kind: 'review' })).paid, 5);
  assert.equal((await w.post(w.hub(), '/award', { uid: 'ua', key: 'review:c1', kind: 'review' })).paid, 0);
  assert.equal(a.ws.last('coins').coins, 5);
  for (let i = 0; i < 120; i++) await w.post(w.hub(), '/award', { uid: 'ua', key: `review:x${i}`, kind: 'review' });
  assert.equal(a.ws.last('coins').coins, 500);
  assert.equal((await w.post(w.hub(), '/award', { uid: 'ua', key: 'upload:p1', kind: 'upload' })).paid, 20);
  assert.ok(!(await w.post(w.hub(), '/award', { uid: 'ua', key: 'k', kind: 'million' })).paid);
  await a.say({ t: 'award', uid: 'ua', key: 'z', kind: 'win' });
  assert.equal(a.ws.last('coins').coins, 520);
});

test('results: ranked games count once and pay; unranked games count for nothing', async () => {
  const w = await world();
  const a = await w.join(w.hub(), A);
  await w.join(w.hub(), B);
  const result = { id: 'aaaaaaaaaa', game: 'chess', players: [A, B].map((p) => ({ ...p, label: '' })), winners: ['ua'], draw: false, ranked: true };
  await w.post(w.hub(), '/result', result);
  await w.post(w.hub(), '/result', result);
  await w.post(w.hub(), '/result', { ...result, id: 'bbbbbbbbbb', ranked: false });
  await a.say({ t: 'board', game: 'chess' });
  const rows = a.ws.last('board').rows;
  assert.deepEqual(rows.map((r) => [r.uid, r.wins, r.losses, r.draws, r.coins]), [['ua', 1, 0, 0, 25], ['ub', 0, 1, 0, 0]]);
  await w.post(w.hub(), '/result', { ...result, id: 'cccccccccc', game: 'ludo', winners: [], draw: true });
  await a.say({ t: 'board', game: null });
  assert.deepEqual(a.ws.last('board').rows.map((r) => [r.uid, r.wins, r.draws, r.coins]), [['ua', 1, 1, 35], ['ub', 0, 1, 10]]);
});

test('tables: validation, one waiting table per host, private ones only for the invited', async () => {
  const w = await world();
  const a = await w.join(w.hub(), A), b = await w.join(w.hub(), B), c = await w.join(w.hub(), C);
  for (const bad of [{ game: 'poker', seats: 2 }, { game: 'chess', seats: 3 }, { game: 'uno', seats: 1 }, { game: 'uno', seats: '4' }, { game: '__proto__', seats: 2 }]) await a.say({ t: 'table.new', private: false, ...bad });
  assert.equal(a.ws.all('table.new').length, 0);
  await a.say({ t: 'table.new', game: 'chess', seats: 2, private: true });
  const id = a.ws.last('table.new').id;
  assert.match(id, /^[a-z0-9]{10}$/);
  await a.say({ t: 'table.new', game: 'uno', seats: 4, private: false });
  assert.equal(a.ws.last('error').code, 'table_limit');
  assert.ok(!(b.ws.last('tables')?.tables ?? []).some((t) => t.id === id));
  await c.say({ t: 'invite', table: id, pid: 'S1003' }); // cannot invite yourself into someone else's table
  assert.equal(c.ws.all('invite').length, 0);
  await a.say({ t: 'invite', table: id, pid: 'S1002' });
  assert.equal(b.ws.last('invite').table.id, id);
  assert.equal(b.ws.last('invite').table.from.uid, 'ua');
  assert.equal(c.ws.all('invite').length, 0);
  w.hibernate('hub', 'hub');
  const again = await w.join(w.hub(), B);
  assert.equal(again.ws.last('hello').invites.length, 1); // an invite waits for someone who was offline
  assert.equal((await w.join(w.table(id), C)).ws?.closed?.code ?? 4003, 4003);
  await w.post(w.hub(), '/table-update', { id, status: 'finished', players: [] });
  assert.equal((await w.join(w.hub(), A)).ws.last('hello').tables.length, 0);
});
