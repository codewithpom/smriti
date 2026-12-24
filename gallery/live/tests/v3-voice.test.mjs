// The voice server module on tables and in the common room (CONTRACT.md, Games v3).
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, A, B, C, G, ADMIN } from './runtime.mjs';
import { fakeCloudflare, VOICE_ENV } from './fake-cloudflare.mjs';

let rid = 1;
async function setup(extra = VOICE_ENV) {
  const cloud = fakeCloudflare();
  const w = await world({ ...extra, fetch: cloud.fetch });
  return { w, cloud };
}
async function tableOf(w, isPrivate = false) {
  const host = await w.join(w.hub(), A);
  await host.say({ t: 'table.new', game: 'chess', seats: 2, private: isPrivate });
  const { id } = host.ws.last('table.new');
  return { id, at: (user) => w.join(w.table(id), user) };
}
async function ask(c, message, type) {
  const mine = rid++;
  await c.say({ ...message, rid: mine });
  const answer = c.ws.sent.find((m) => m.rid === mine);
  assert.ok(answer, `no answer to ${message.t}`);
  if (type) assert.equal(answer.t, type, JSON.stringify(answer));
  return answer;
}
async function speak(c) {
  await c.say({ t: 'voice.join' });
  await c.say({ t: 'voice.mute', muted: false });
  await ask(c, { t: 'voice.publish', sdp: 'offer', mid: '0' }, 'voice.published');
  await ask(c, { t: 'voice.ready' }, 'voice.done');
}
const peer = (c, uid) => c.ws.last('voice').peers.find((p) => p.uid === uid);
const everything = (...clients) => JSON.stringify(clients.map((c) => c.ws.sent));

test('one copy up, pulled by name; ids and secrets never reach a browser', async () => {
  const { w, cloud } = await setup();
  const { id, at } = await tableOf(w);
  const [a, b] = [await at(A), await at(B)];
  const writes = w.table(id).ctxForTest.writes;
  const ice = await ask(a, { t: 'voice.ice' }, 'voice.ice');
  assert.equal(ice.sfu, true);
  assert.ok(ice.iceServers.some((server) => server.credential));
  await a.say({ t: 'voice.join' });
  const early = await ask(a, { t: 'voice.publish', sdp: 'offer', mid: '0' }, 'voice.published');
  assert.match(early.sdp, /^answer-/);
  assert.equal('live' in peer(b, 'ua'), false); // not before the audio flows
  await ask(a, { t: 'voice.ready' }, 'voice.done');
  const { live } = peer(b, 'ua');
  assert.equal(typeof live, 'number');

  await b.say({ t: 'voice.join' });
  const offer = await ask(b, { t: 'voice.pull', uids: ['ua', 'nobody'], fresh: true }, 'voice.offer');
  assert.match(offer.sdp, /^offer-/);
  assert.equal(offer.tracks.find((t) => t.uid === 'ua').live, live);
  assert.equal(typeof offer.tracks.find((t) => t.uid === 'ua').mid, 'string');
  assert.ok(offer.tracks.find((t) => t.uid === 'nobody').code);
  await ask(b, { t: 'voice.answer', sdp: 'answer' }, 'voice.done');
  await ask(b, { t: 'voice.close', mids: [offer.tracks[0].mid] }, 'voice.done');
  assert.equal(cloud.calls.filter((c) => c.body?.tracks?.[0].location === 'local').length, 1);
  assert.equal(w.table(id).ctxForTest.writes, writes);
  assert.doesNotMatch(everything(a, b).replaceAll(/(answer|offer)-session\d+/g, ''), /top-secret|session\d/);
});

test('publishing again gives a new number, so listeners pull again', async () => {
  const { w } = await setup();
  const { at } = await tableOf(w);
  const [a, b] = [await at(A), await at(B)];
  await speak(a);
  const before = peer(b, 'ua').live;
  await ask(a, { t: 'voice.publish', sdp: 'offer', mid: '0' }, 'voice.published');
  await ask(a, { t: 'voice.ready' }, 'voice.done');
  assert.notEqual(peer(b, 'ua').live, before);
});

test('nobody outside the room can listen or publish', async () => {
  const { w } = await setup();
  const { at } = await tableOf(w);
  const [a, b] = [await at(A), await at(B)];
  await speak(a);
  for (const message of [{ t: 'voice.pull', uids: ['ua'], fresh: true }, { t: 'voice.publish', sdp: 'x', mid: '0' }, { t: 'voice.answer', sdp: 'x' }]) {
    assert.equal((await ask(b, message, 'voice.error')).code, 'not_in_voice');
  }
  // Someone in the common room cannot reach a person who is only at a table.
  const lounge = await w.join(w.hub(), C);
  await lounge.say({ t: 'voice.join' });
  const offer = await ask(lounge, { t: 'voice.pull', uids: ['ua'], fresh: true }, 'voice.offer');
  assert.equal(offer.sdp, null);
  assert.ok(offer.tracks[0].code);
  const { at: secret } = await tableOf(w, true).catch(() => ({ at: null }));
  if (secret) assert.equal((await secret(C)).ws.last('error').code, 'private');
});

test('junk is refused and size limits hold', async () => {
  const { w } = await setup();
  const { at } = await tableOf(w);
  const a = await at(A);
  await a.say({ t: 'voice.join' });
  for (const bad of [{ t: 'voice.publish', sdp: 5, mid: '0' }, { t: 'voice.publish', sdp: 'x' }, { t: 'voice.pull', uids: 'ua' }, { t: 'voice.pull', uids: [] },
    { t: 'voice.pull', uids: Array(31).fill('ua') }, { t: 'voice.close', mids: [1] }, { t: 'voice.answer' }]) {
    assert.equal((await ask(a, bad, 'voice.error')).code, 'bad_message', JSON.stringify(bad));
  }
  await ask(a, { t: 'voice.publish', sdp: 'x'.repeat(60000), mid: '0' }, 'voice.published');
  await a.say({ t: 'voice.publish', rid: 9999, sdp: 'x'.repeat(70000), mid: '0' });
  assert.equal(a.ws.last('error').code, 'bad_message');
});

test('a dead session says gone, a busy server says busy, and details stay on the server', async () => {
  const { w, cloud } = await setup();
  const { at } = await tableOf(w);
  const [a, b] = [await at(A), await at(B)];
  await speak(a);
  await b.say({ t: 'voice.join' });
  for (const [status, code] of [[410, 'gone'], [429, 'busy'], [503, 'busy'], [425, 'busy']]) {
    cloud.fail = (method, path) => (path.endsWith('/tracks/new') ? { status } : null);
    assert.equal((await ask(b, { t: 'voice.pull', uids: ['ua'], fresh: true }, 'voice.error')).code, code);
  }
  cloud.fail = null;
  assert.doesNotMatch(everything(a, b), /top-secret/);
  await ask(b, { t: 'voice.pull', uids: ['ua'], fresh: true }, 'voice.offer');
});

test('leaving drops the track; membership survives hibernation', async () => {
  const { w, cloud } = await setup();
  const { id, at } = await tableOf(w);
  const [a, b] = [await at(A), await at(B)];
  await speak(a);
  await b.say({ t: 'voice.join' });
  w.hibernate('table', id);
  const again = { ...b, target: w.table(id), say: async (m) => { await w.table(id).webSocketMessage(b.ws, JSON.stringify(m)); await w.settle(); } };
  await ask(again, { t: 'voice.pull', uids: ['ua'], fresh: true }, 'voice.offer');
  await w.table(id).webSocketMessage(a.ws, JSON.stringify({ t: 'voice.leave' }));
  await w.settle();
  assert.equal(peer(b, 'ua'), undefined);
  const closed = cloud.calls.filter((c) => c.path.endsWith('/tracks/close'));
  assert.equal(closed.length, 1);
  assert.equal(closed[0].body.force, true);
});

test('without keys: direct calls as before, and no common room', async () => {
  const { w } = await setup({});
  const { at } = await tableOf(w);
  const [a, b] = [await at(A), await at(B)];
  const ice = await ask(a, { t: 'voice.ice' }, 'voice.ice');
  assert.equal(ice.sfu, false);
  assert.ok(ice.iceServers.length);
  await a.say({ t: 'voice.join' });
  await b.say({ t: 'voice.join' });
  await b.say({ t: 'voice.signal', to: 'ua', data: { candidate: { n: 1 } } });
  assert.equal(a.ws.all('voice.signal').length, 1);
  assert.equal((await ask(a, { t: 'voice.publish', sdp: 'x', mid: '0' }, 'voice.error')).code, 'voice_off');
  const lounge = await w.join(w.hub(), C);
  assert.deepEqual(lounge.ws.last('hello').voice, { on: false, peers: [] });
  await lounge.say({ t: 'voice.join' });
  assert.equal(lounge.ws.last('error').code, 'voice_off');
});

test('no TURN key or a failing one still gives STUN', async () => {
  const { w, cloud } = await setup();
  const { at } = await tableOf(w);
  cloud.fail = (method, path) => (path.includes('/turn/') ? { status: 500 } : null);
  const ice = await ask(await at(A), { t: 'voice.ice' }, 'voice.ice');
  assert.equal(ice.sfu, true);
  assert.match(JSON.stringify(ice.iceServers), /stun:/);
});

test('common room: join muted, everyone sees it, 30 at most, nothing stored', async () => {
  const { w } = await setup();
  const [a, b] = [await w.join(w.hub(), A), await w.join(w.hub(), B)];
  const { writes } = w.hub().ctxForTest;
  assert.deepEqual(a.ws.last('hello').voice, { on: true, peers: [] });
  await a.say({ t: 'voice.join' });
  assert.deepEqual(peer(b, 'ua'), { uid: 'ua', pid: 'S1001', label: '', muted: true });
  assert.deepEqual((await w.join(w.hub(), G)).ws.last('hello').voice.peers.map((p) => p.uid), ['ua']);
  await speak(a);
  assert.equal(peer(b, 'ua').muted, false);
  for (let i = 0; i < 29; i++) await (await w.join(w.hub(), { uid: `x${i}`, pid: `S3${i}` })).say({ t: 'voice.join' });
  await b.say({ t: 'voice.join' });
  assert.equal(b.ws.last('error').code, 'voice_full');
  await w.drop(a);
  assert.equal(peer(b, 'ua'), undefined);
  assert.equal(w.hub().ctxForTest.writes, writes + 30); // one player row per new visitor, nothing for voice
});

test('common room: admins can silence and remove; a chat mute stops speaking', async () => {
  const { w, cloud } = await setup();
  const [a, b, boss] = [await w.join(w.hub(), A), await w.join(w.hub(), B), await w.join(w.hub(), ADMIN)];
  await speak(a);
  for (const t of ['voice.kick', 'voice.silence']) {
    await b.say({ t, uid: 'ua' });
    assert.equal(b.ws.last('error').code, 'not_admin');
  }
  await boss.say({ t: 'voice.silence', uid: 'ua' });
  assert.ok(a.ws.last('voice.silenced'));
  assert.equal(peer(b, 'ua').muted, true);
  assert.equal('live' in peer(b, 'ua'), false);
  assert.equal(cloud.calls.filter((c) => c.path.endsWith('/tracks/close')).length, 1);
  await speak(a); // silenced once, not banned
  await boss.say({ t: 'mute', uid: 'ua', minutes: 5 });
  assert.equal(peer(b, 'ua').muted, true);
  await a.say({ t: 'voice.mute', muted: false });
  assert.equal(a.ws.last('error').code, 'voice_muted');
  assert.equal((await ask(a, { t: 'voice.publish', sdp: 'x', mid: '0' }, 'voice.error')).code, 'voice_muted');
  await boss.say({ t: 'voice.kick', uid: 'ua' });
  assert.ok(a.ws.last('voice.kicked'));
  assert.equal(peer(b, 'ua'), undefined);
});

test('two slow answers do not undo each other', async () => {
  const { w, cloud } = await setup();
  const { at } = await tableOf(w);
  const [a, b] = [await at(A), await at(B)];
  await speak(a);
  await b.say({ t: 'voice.join' });
  const real = cloud.fetch;
  w.env.fetch = async (...args) => { await new Promise((r) => setTimeout(r, 15)); return real(...args); };
  const first = b.say({ t: 'voice.publish', rid: 7001, sdp: 'o', mid: '0' });
  const second = b.say({ t: 'voice.mute', muted: true });
  await Promise.all([first, second]);
  assert.ok(b.ws.sent.find((m) => m.rid === 7001 && m.t === 'voice.published'));
  assert.equal(peer(a, 'ub').muted, true);
  const leaving = b.say({ t: 'voice.publish', rid: 7002, sdp: 'o', mid: '0' });
  await b.say({ t: 'voice.leave' });
  await leaving;
  assert.equal(peer(a, 'ub'), undefined); // a late answer does not bring them back
});
