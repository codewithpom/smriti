// The browser side of the voice server (js/voice-sfu.js and openVoice in js/voice.js), with stand-ins for the
// microphone, WebRTC and the game server. Contract: "Browser v3" in ../CONTRACT.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const load = async (name) => import(`data:text/javascript,${encodeURIComponent(await readFile(new URL(`../../js/${name}`, import.meta.url), 'utf8'))}`);
const { openVoice } = await load('voice.js');
const sfuModule = await load('voice-sfu.js');
const sleep = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what, ms = 3000) {
  for (let waited = 0; waited < ms; waited += 10) {
    if (check()) return;
    await sleep(10);
  }
  assert.fail(`never happened: ${what}`);
}

class Target extends EventTarget {
  emit(name, detail = {}) {
    const event = Object.assign(new Event(name), detail);
    this[`on${name}`]?.(event);
    this.dispatchEvent(event);
  }
}
const OFFER = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;useinbandfec=1\r\n';

function browser({ sfu = true, startMuted = false, mic, autoConnect = true } = {}) {
  const page = { connections: [], tracks: [], audios: [], sent: [], asked: 0, server: { sfu, fail: null, silent: false, live: {} }, constraints: [] };
  const makeTrack = () => Object.assign(new Target(), {
    kind: 'audio', enabled: true, stopped: false, readyState: 'live', getSettings: () => ({ deviceId: 'default' }), stop() { this.stopped = true; this.readyState = 'ended'; },
  });
  const stream = (tracks) => ({ getTracks: () => tracks, getAudioTracks: () => tracks });
  const mediaDevices = Object.assign(new Target(), {
    getUserMedia: async (constraints) => {
      page.asked += 1;
      page.constraints.push(constraints);
      if (mic) return mic(makeTrack, stream, page);
      const track = makeTrack();
      page.tracks.push(track);
      return stream([track]);
    },
    enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'default', label: 'Default' }, { kind: 'audioinput', deviceId: 'phone', label: 'Phone microphone' }, { kind: 'videoinput', deviceId: 'cam', label: 'Camera' }],
  });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices, onLine: true } });
  globalThis.MediaStream = class { constructor(tracks = []) { this.tracks = tracks; } getTracks() { return this.tracks; } getAudioTracks() { return this.tracks; } };
  const makeAudio = () => {
    const audio = Object.assign(new Target(), { volume: 1, paused: true, srcObject: null, removed: false, setAttribute() {}, play: async () => { audio.paused = false; }, pause() { audio.paused = true; }, remove() { audio.removed = true; } });
    page.audios.push(audio);
    return audio;
  };
  globalThis.Audio = function Audio() { return makeAudio(); };
  globalThis.document = Object.assign(new Target(), { hidden: false, visibilityState: 'visible', createElement: makeAudio, body: { append() {}, appendChild() {} }, documentElement: { append() {}, appendChild() {} } });
  const store = new Map();
  globalThis.localStorage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)), removeItem: (key) => store.delete(key) };
  const events = new Target();
  page.window = events;
  globalThis.addEventListener = events.addEventListener.bind(events);
  globalThis.removeEventListener = events.removeEventListener.bind(events);

  globalThis.RTCPeerConnection = class extends Target {
    constructor(config) {
      super();
      Object.assign(this, { config, signalingState: 'stable', connectionState: 'new', iceConnectionState: 'new', iceGatheringState: 'complete', transceivers: [], closed: false, localDescription: null, remoteDescription: null });
      page.connections.push(this);
    }
    addTransceiver(track, init) {
      const sender = { track, replaced: [], params: { encodings: [{}] }, getParameters() { return this.params; }, setParameters: async (value) => { sender.params = value; }, replaceTrack: async (next) => { sender.replaced.push(next); sender.track = next; }, getStats: async () => new Map() };
      const transceiver = { mid: null, direction: init?.direction, sender, receiver: { getSynchronizationSources: () => [] } };
      this.transceivers.push(transceiver);
      return transceiver;
    }
    addTrack(track) { return this.addTransceiver(track, { direction: 'sendonly' }).sender; }
    getTransceivers() { return this.transceivers; }
    getSenders() { return this.transceivers.map((item) => item.sender); }
    getReceivers() { return this.transceivers.map((item) => item.receiver); }
    async createOffer() { return { type: 'offer', sdp: OFFER }; }
    async createAnswer() { return { type: 'answer', sdp: 'answer' }; }
    async setLocalDescription(value) {
      this.localDescription = value ?? { type: 'offer', sdp: OFFER };
      this.transceivers.forEach((item, i) => { item.mid ??= String(i); });
    }
    async setRemoteDescription(value) {
      this.remoteDescription = value;
      if (autoConnect) setTimeout(() => this.become('connected'), 1);
    }
    async getStats() { return new Map(); }
    become(state) {
      if (this.closed) return;
      this.connectionState = state;
      this.iceConnectionState = state;
      this.emit('connectionstatechange');
      this.emit('iceconnectionstatechange');
    }
    hear(mid) {
      const track = makeTrack();
      const transceiver = { mid, receiver: { track, getSynchronizationSources: () => [] } };
      this.transceivers.push(transceiver);
      this.emit('track', { track, transceiver, receiver: transceiver.receiver, streams: [] });
    }
    close() { this.closed = true; this.connectionState = 'closed'; }
  };

  let nextMid = 10;
  const { server, sent } = page;
  let voice;
  const answer = (message) => queueMicrotask(() => voice.handle(message));
  const send = (message) => {
    sent.push(message);
    if (server.silent || message.rid === undefined) return;
    const { rid } = message;
    const code = server.fail?.(message);
    if (code) return void answer({ t: 'voice.error', rid, code });
    if (message.t === 'voice.ice') answer({ t: 'voice.ice', rid, sfu: server.sfu, iceServers: [{ urls: 'stun:x' }, { urls: 'turn:x', username: 'u', credential: 'c' }] });
    else if (message.t === 'voice.publish') answer({ t: 'voice.published', rid, sdp: 'published' });
    else if (message.t === 'voice.pull') {
      const tracks = message.uids.map((uid) => (server.live[uid] ? { uid, live: server.live[uid], mid: String(nextMid++) } : { uid, code: 'not_found' }));
      answer({ t: 'voice.offer', rid, sdp: tracks.some((track) => track.mid) ? 'offer' : null, tracks });
    } else answer({ t: 'voice.done', rid });
  };
  voice = openVoice({ send, uid: () => 'me', onChange: () => {}, startMuted, load: async () => sfuModule });
  return Object.assign(page, { voice, all: (t) => sent.filter((message) => message.t === t) });
}
const peers = (live, me = true) => ({
  t: 'voice',
  peers: [...Object.entries(live).map(([uid, n]) => ({ uid, pid: '', label: uid, muted: !n, ...(n ? { live: n } : {}) })), ...(me ? [{ uid: 'me', pid: '', label: '', muted: false }] : [])],
});
const hello = (page, live, me) => { Object.assign(page.server.live, live); page.voice.handle(peers(live, me)); };
const receiving = (page) => page.connections.filter((c) => !c.closed && c.remoteDescription?.type === 'offer');
const sending = (page) => page.connections.filter((c) => !c.closed && c.remoteDescription?.type === 'answer');

test('sends one copy, in good quality, and says ready only when connected', async () => {
  const page = browser({ autoConnect: false });
  await Promise.race([page.voice.join(), sleep(200)]);
  await until(() => page.connections.some((c) => c.remoteDescription), 'published');
  const [publish] = page.all('voice.publish');
  assert.match(publish.sdp, /maxaveragebitrate=48000/);
  assert.match(publish.sdp, /usedtx=1/);
  assert.equal(publish.sdp.match(/useinbandfec=1/g).length, 1);
  assert.equal(typeof publish.mid, 'string');
  const { audio } = page.constraints[0];
  assert.deepEqual([audio.echoCancellation, audio.noiseSuppression, audio.autoGainControl], [true, true, true]);
  assert.equal(page.all('voice.ready').length, 0);
  sending(page)[0].become('connected');
  await until(() => page.all('voice.ready').length === 1, 'ready');
  assert.equal(sending(page)[0].config.iceServers.length, 2);
  hello(page, { a: 5, b: 6 });
  await until(() => page.all('voice.answer').length === 1, 'answered');
  assert.equal(page.all('voice.publish').length, 1);
  assert.equal(page.connections.length, 2); // one up, one down, however many people there are
  page.voice.destroy();
});

test('pulls new people together, pulls again after a new publication, closes those who left', async () => {
  const page = browser();
  hello(page, { a: 5, b: 6 }, false);
  await page.voice.join();
  hello(page, { a: 5, b: 6 });
  await until(() => page.all('voice.answer').length === 1, 'first pull');
  const [first] = page.all('voice.pull');
  assert.deepEqual([[...first.uids].sort(), first.fresh], [['a', 'b'], true]);
  receiving(page)[0].hear('10');
  receiving(page)[0].hear('11');
  assert.equal(page.audios.filter((audio) => audio.srcObject && !audio.removed).length, 2);
  hello(page, { a: 5, b: 9 });
  await until(() => page.all('voice.pull').length === 2, 'second pull');
  assert.deepEqual([page.all('voice.pull')[1].uids, page.all('voice.pull')[1].fresh], [['b'], false]);
  await until(() => page.all('voice.answer').length === 2, 'second answer');
  hello(page, { b: 9 });
  await until(() => page.all('voice.close').some((m) => m.mids.includes('10')), 'closed');
  hello(page, { b: 9 });
  await sleep();
  assert.equal(page.all('voice.pull').length, 2); // nothing new, nothing asked
  page.voice.destroy();
  assert.ok(page.connections.every((c) => c.closed));
  assert.ok(page.audios.filter((audio) => audio.srcObject).every((audio) => audio.removed));
});

test('requests for the receiving side never overlap', async () => {
  const page = browser();
  await page.voice.join();
  page.server.silent = true;
  hello(page, { a: 5 });
  await until(() => page.all('voice.pull').length === 1, 'pull');
  hello(page, { a: 5, b: 6 });
  await sleep(50);
  assert.equal(page.all('voice.pull').length, 1);
  page.server.silent = false;
  page.voice.handle({ t: 'voice.offer', rid: page.all('voice.pull')[0].rid, sdp: 'offer', tracks: [{ uid: 'a', live: 5, mid: '1' }] });
  await until(() => page.all('voice.pull').length === 2, 'the next pull');
  assert.deepEqual(page.all('voice.pull')[1].uids, ['b']);
  page.voice.destroy();
});

test('start muted: listen without a microphone, ask for it at the first unmute', async () => {
  const page = browser({ startMuted: true });
  hello(page, { a: 5 }, false);
  assert.equal(page.voice.peers.length, 1); // visible before joining
  await page.voice.join();
  hello(page, { a: 5 });
  await until(() => page.all('voice.answer').length === 1, 'listening');
  assert.deepEqual([page.asked, page.voice.muted, page.all('voice.publish').length], [0, true, 0]);
  await page.voice.setMuted(false);
  await until(() => page.all('voice.ready').length === 1, 'speaking');
  assert.deepEqual([page.asked, page.voice.muted, page.all('voice.mute').at(-1).muted], [1, false, false]);
  await page.voice.setMuted(true);
  const [track] = page.tracks;
  assert.deepEqual([track.enabled, track.stopped, page.connections.some((c) => c.getSenders().some((s) => s.replaced.includes(null)))], [false, false, false]);
  await page.voice.setMuted(false);
  await sleep();
  assert.deepEqual([page.asked, page.all('voice.publish').length], [1, 1]); // no second publication
  page.voice.destroy();
});

test('a refused microphone leaves a listener listening', async () => {
  const page = browser({ startMuted: true, mic: async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); } });
  await page.voice.join();
  await page.voice.setMuted(false);
  await sleep();
  assert.deepEqual([page.voice.joined, page.voice.muted, page.voice.error], [true, true, 'mic']);
  assert.equal(page.all('voice.mute').some((m) => m.muted === false), false);
  page.voice.destroy();
});

test('a dead receiving side is rebuilt with a fresh session, the sending side stays', async () => {
  const page = browser();
  await page.voice.join();
  hello(page, { a: 5 });
  await until(() => page.all('voice.answer').length === 1, 'listening');
  const [old] = receiving(page);
  old.become('failed');
  await until(() => page.all('voice.pull').length === 2, 'pulled again', 4000);
  assert.deepEqual([page.all('voice.pull')[1].uids, page.all('voice.pull')[1].fresh, old.closed], [['a'], true, true]);
  assert.equal(page.all('voice.publish').length, 1);
  page.voice.destroy();
});

test('a session that is gone starts over; waits grow between tries', async () => {
  const page = browser();
  const times = [];
  page.server.fail = (m) => {
    if (m.t !== 'voice.pull') return null;
    times.push(Date.now());
    return times.length < 3 ? 'gone' : null;
  };
  await page.voice.join();
  hello(page, { a: 5 });
  await until(() => page.all('voice.answer').length === 1, 'works in the end', 7000);
  assert.ok(times[1] - times[0] >= 900, `first wait ${times[1] - times[0]}`);
  assert.ok(times[2] - times[1] > times[1] - times[0], 'the second wait is longer');
  assert.ok(page.all('voice.pull').every((m) => m.fresh));
  page.voice.destroy();
});

test('the game connection came back: join, publish and pull again', async () => {
  const page = browser();
  await page.voice.join();
  hello(page, { a: 5 });
  await until(() => page.all('voice.answer').length === 1, 'listening');
  page.sent.length = 0;
  page.voice.reconnected();
  hello(page, { a: 5 });
  await until(() => page.all('voice.publish').length === 1 && page.all('voice.answer').length === 1, 'back');
  assert.equal(page.sent[0].t, 'voice.join');
  assert.equal(page.asked, 1); // the same microphone
  page.voice.destroy();
});

test('silenced: off the air but still listening; kicked: out', async () => {
  const page = browser();
  await page.voice.join();
  hello(page, { a: 5 });
  await until(() => page.all('voice.answer').length === 1, 'listening');
  page.voice.handle({ t: 'voice.silenced' });
  await sleep();
  assert.deepEqual([page.voice.joined, page.voice.muted, receiving(page).length], [true, true, 1]);
  assert.equal(sending(page).length, 0);
  page.voice.handle({ t: 'voice.kicked' });
  await sleep();
  assert.deepEqual([page.voice.joined, page.voice.error], [false, 'kicked']);
  assert.ok(page.connections.every((c) => c.closed));
  assert.ok(page.tracks.every((track) => track.stopped));
});

test('replaced by another tab, or a full room: everything is given back', async () => {
  for (const message of [peers({ a: 5 }, false), { t: 'error', code: 'voice_full' }]) {
    const page = browser();
    await page.voice.join();
    page.voice.handle(peers({}));
    await until(() => page.all('voice.ready').length === 1, 'on air');
    page.voice.handle(message);
    await sleep();
    assert.equal(page.voice.joined, false);
    assert.ok(page.tracks.every((track) => track.stopped));
    assert.ok(page.connections.every((c) => c.closed));
  }
});

test('leaving while the microphone question is still open', async () => {
  let give;
  const page = browser({ mic: (makeTrack, stream, { tracks }) => new Promise((resolve) => { give = () => { const track = makeTrack(); tracks.push(track); resolve(stream([track])); }; }) });
  const joining = page.voice.join();
  await until(() => give, 'asked');
  page.voice.leave();
  give();
  await joining;
  await sleep();
  assert.equal(page.voice.joined, false);
  assert.ok(page.tracks.every((track) => track.stopped));
  assert.ok(page.connections.every((c) => c.closed));
});

test('microphone picker changes the track without publishing again', async () => {
  const page = browser();
  await page.voice.join();
  await until(() => page.all('voice.ready').length === 1, 'on air');
  assert.deepEqual((await page.voice.devices()).map((d) => d.id), ['default', 'phone']);
  await page.voice.setDevice('phone');
  assert.match(JSON.stringify(page.constraints.at(-1)), /phone/);
  assert.equal(sending(page)[0].getSenders()[0].replaced.length, 1);
  assert.equal(page.tracks[0].stopped, true);
  assert.equal(page.all('voice.publish').length, 1);
  assert.equal(page.voice.device, 'phone');
  page.voice.destroy();
});

test('hold to talk: on the air only while pressed', async () => {
  const page = browser();
  await page.voice.join();
  await until(() => page.all('voice.ready').length === 1, 'on air');
  page.voice.setHold(true);
  await sleep();
  assert.deepEqual([page.voice.hold, page.voice.muted], [true, true]);
  page.voice.press(true);
  await sleep();
  assert.equal(page.tracks[0].enabled, true);
  page.voice.press(false);
  await sleep();
  assert.equal(page.tracks[0].enabled, false);
  page.voice.destroy();
});

test('no voice server: the direct calls take over', async () => {
  const page = browser({ sfu: false });
  await page.voice.join();
  assert.equal(page.voice.joined, true);
  assert.equal(page.all('voice.publish').length, 0);
  page.voice.handle(peers({ a: 0 }));
  await sleep();
  page.voice.destroy();
  assert.ok(page.tracks.every((track) => track.stopped));
});

test('the common room never falls back to direct calls, so joining never asks for the microphone', async () => {
  const page = browser({ sfu: false, startMuted: true });
  await page.voice.join();
  assert.deepEqual([page.asked, page.voice.joined, page.voice.muted], [0, true, true]);
  page.voice.handle({ t: 'error', code: 'voice_off' }); // what the server says when it has no voice server
  assert.deepEqual([page.voice.joined, page.voice.error], [false, 'off']);
  page.voice.destroy();
});
