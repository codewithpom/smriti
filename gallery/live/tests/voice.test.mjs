import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { world, A, B, C } from './runtime.mjs';

async function table() {
  const w = await world();
  const host = await w.join(w.hub(), A);
  await host.say({ t: 'table.new', game: 'chess', seats: 2, private: false });
  const id = host.ws.last('table.new').id;
  const at = (user) => w.join(w.table(id), user);
  return { w, id, at, a: await at(A), b: await at(B) };
}
const uids = (c) => c.ws.last('voice')?.peers.map((p) => p.uid);
const join = { t: 'voice.join' };
const sdp = (to, size = 10) => ({ t: 'voice.signal', to, data: { description: { type: 'offer', sdp: 'x'.repeat(size) } } });

test('voice: join, mute, leave and close are told to every socket and nothing is stored', async () => {
  const { w, id, at, a, b } = await table();
  const writes = w.table(id).ctxForTest.writes;
  await a.say(join);
  await b.say(join);
  assert.deepEqual(uids(a), ['ua', 'ub']);
  assert.deepEqual(b.ws.last('voice').peers[0], { uid: 'ua', pid: 'S1001', label: '', muted: false });
  const c = await at(C); // a newcomer is told who is talking
  assert.deepEqual(uids(c), ['ua', 'ub']);
  await a.say({ t: 'voice.mute', muted: true });
  assert.equal(c.ws.last('voice').peers[0].muted, true);
  await a.say({ t: 'voice.mute', muted: 'yes' });
  assert.equal(a.ws.last('error').code, 'bad_message');
  await a.say({ t: 'voice.leave' });
  assert.deepEqual(uids(c), ['ub']);
  w.hibernate('table', id); // membership lives in the attachment
  await a.say(join);
  assert.deepEqual(uids(c).sort(), ['ua', 'ub']);
  await w.drop(b);
  assert.deepEqual(uids(c), ['ua']);
  assert.equal(w.table(id).ctxForTest.writes, writes);
});

test('voice: signals reach only the target voice socket, up to 32768 characters', async () => {
  const { at, a, b } = await table();
  const c = await at(C);
  await a.say(join);
  await a.say(sdp('ub'));
  assert.equal(b.ws.last('voice.signal'), undefined); // the target is not in voice
  await b.say(join);
  await a.say(sdp('ub', 20000));
  assert.equal(b.ws.last('voice.signal').from, 'ua');
  assert.equal(b.ws.last('voice.signal').data.description.sdp.length, 20000);
  assert.equal(c.ws.last('voice.signal'), undefined);
  await c.say(sdp('ua')); // the sender is not in voice
  assert.equal(a.ws.last('voice.signal'), undefined);
  assert.equal(c.ws.last('error'), undefined);
  await a.say(sdp('ub', 33000));
  assert.equal(a.ws.all('error').length, 1);
  await a.say({ t: 'sit', pad: 'x'.repeat(5000) }); // every other message keeps 4096
  assert.equal(a.ws.all('error').length, 2);
  assert.equal(b.ws.all('voice.signal').length, 1);
});

test('voice: one socket per uid and at most 8 people', async () => {
  const { at, a, b } = await table();
  await a.say(join);
  await b.say(join);
  const again = await at(A);
  await again.say(join);
  assert.deepEqual(uids(b), ['ub', 'ua']);
  assert.deepEqual(uids(a), ['ub']); // the replaced tab no longer sees itself
  await b.say(sdp('ua'));
  assert.equal(again.ws.all('voice.signal').length, 1);
  assert.equal(a.ws.all('voice.signal').length, 0);
  for (let i = 0; i < 6; i++) await (await at({ uid: `u${i}`, pid: `S20${i}` })).say(join);
  const extra = await at(C);
  await extra.say(join);
  assert.equal(extra.ws.last('error').code, 'voice_full');
  await again.say(join); // someone already in may join again
  assert.equal(again.ws.last('error'), undefined);
});

// ---- browser module, with stand-ins for the microphone and WebRTC ----

const source = await readFile(new URL('../../js/voice.js', import.meta.url), 'utf8');
const { createVoice } = await import(`data:text/javascript,${encodeURIComponent(source)}`);
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

function browser(getUserMedia) {
  const made = [], tracks = [];
  const track = () => { const t = { enabled: true, stopped: false, stop() { this.stopped = true; } }; tracks.push(t); return t; };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: getUserMedia ?? (async () => { const list = [track()]; return { getTracks: () => list }; }) } } });
  globalThis.RTCPeerConnection = class {
    constructor() { this.signalingState = 'stable'; this.remoteDescription = null; this.candidates = []; this.closed = false; made.push(this); }
    addTrack() {}
    async createOffer() { return { type: 'offer', sdp: 'o' }; }
    async createAnswer() { return { type: 'answer', sdp: 'a' }; }
    async setLocalDescription(d) { this.localDescription = d; if (d.type === 'offer') this.signalingState = 'have-local-offer'; }
    async setRemoteDescription(d) { this.remoteDescription = d; this.signalingState = 'stable'; }
    async addIceCandidate(c) { assert.ok(this.remoteDescription); this.candidates.push(c); }
    close() { this.closed = true; }
  };
  const sent = [];
  return { made, tracks, sent, voice: createVoice({ send: (m) => sent.push(m), uid: () => 'me', onChange: () => {} }) };
}
const list = (...ids) => ({ t: 'voice', peers: ids.map((uid) => ({ uid, pid: '', label: uid, muted: false })) });
const from = (uid, data) => ({ t: 'voice.signal', from: uid, data });
const signals = (sent) => sent.filter((m) => m.t === 'voice.signal').map((m) => [m.to, m.data.description?.type]);

test('voice.js: the later joiner offers, a leaving peer is closed, a reconnect rejoins', async () => {
  const { voice, made, tracks, sent } = browser();
  voice.handle(list('p'));
  await voice.join();
  assert.equal(voice.joined, true);
  voice.handle(list('p', 'me'));
  await tick();
  assert.deepEqual(signals(sent), [['p', 'offer']]);
  voice.handle(from('p', { candidate: { n: 1 } })); // before the answer: held back
  await tick();
  assert.equal(made[0].candidates.length, 0);
  voice.handle(from('p', { description: { type: 'answer', sdp: 'a' } }));
  await tick();
  assert.equal(made[0].candidates.length, 1);
  voice.handle(list('me'));
  assert.equal(made[0].closed, true);
  voice.setMuted(true);
  assert.equal(tracks[0].enabled, false);
  sent.length = 0;
  voice.reconnected();
  assert.deepEqual(sent, [{ t: 'voice.join' }, { t: 'voice.mute', muted: true }]);
  voice.leave();
  assert.equal(voice.joined, false);
  assert.equal(tracks[0].stopped, true);
});

test('voice.js: answers offers, starts over on a second one and hangs up when replaced', async () => {
  const { voice, made, tracks, sent } = browser();
  await voice.join();
  voice.handle(list('me'));
  voice.handle(list('me', 'q'));
  voice.handle(from('q', { description: { type: 'offer', sdp: 'o' } }));
  voice.handle(from('q', { candidate: { n: 1 } }));
  await tick();
  assert.deepEqual(signals(sent), [['q', 'answer']]);
  assert.equal(made[0].candidates.length, 1);
  voice.handle(from('q', { description: { type: 'offer', sdp: 'o2' } }));
  await tick();
  assert.deepEqual([made.length, made[0].closed, made[1].closed], [2, true, false]);
  voice.handle(list('q')); // our uid is now another tab's
  assert.deepEqual([voice.joined, made[1].closed, tracks[0].stopped], [false, true, true]);
  voice.destroy();
});

test('voice.js: a refused or late microphone and a full room leave nothing open', async () => {
  const refused = browser(async () => { throw new Error('NotAllowedError'); });
  await refused.voice.join();
  assert.deepEqual([refused.voice.error, refused.voice.joined, refused.sent.length], ['mic', false, 0]);

  let give;
  const late = browser(() => new Promise((resolve) => { give = resolve; }));
  const pending = late.voice.join();
  late.voice.destroy();
  let stopped = false;
  give({ getTracks: () => [{ stop: () => { stopped = true; } }] });
  await pending;
  assert.deepEqual([late.voice.joined, stopped, late.sent.length], [false, true, 0]);

  const full = browser();
  await full.voice.join();
  full.voice.handle({ t: 'error', code: 'voice_full' });
  assert.deepEqual([full.voice.error, full.voice.joined, full.tracks[0].stopped], ['full', false, true]);
});
