// Listen together (CONTRACT.md, Listen together).
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, A, B, C, G, ADMIN } from './runtime.mjs';
import { fakeYouTube, video, YOUTUBE_ENV } from './fake-youtube.mjs';
import { videoId } from '../src/music.js';

const ONE = 'aaaaaaaaaaa';
const TWO = 'bbbbbbbbbbb';
const VIDEOS = [
  video(ONE, 'Song one', { duration: 'PT1M40S' }),
  video(TWO, 'Song two', { duration: 'PT1H1M1S' }),
  video('noembed0000', 'Song no embed', { embeddable: false }),
  video('private0000', 'Song private', { privacy: 'unlisted' }),
  video('liveNow0000', 'Song live', { live: 'live', duration: 'P0D' }),
  video('blockedIN00', 'Song blocked', { region: { blocked: ['IN'] } }),
  video('otherOnly00', 'Song elsewhere', { region: { allowed: ['US'] } }),
  video('allowedIN00', 'Song allowed', { region: { allowed: ['IN'] } }),
];

async function setup(t, users = [A, B]) {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  t.mock.method(console, 'warn', () => {});
  const tube = fakeYouTube(VIDEOS);
  const w = await world({ ...YOUTUBE_ENV, fetch: tube.fetch });
  const people = [];
  for (const user of users) {
    const person = await w.join(w.hub(), user);
    await person.say({ t: 'music.join' });
    people.push(person);
  }
  return { w, tube, people };
}
const state = (person) => person.ws.last('music');
const code = (person) => person.ws.last('error')?.code;
const tick = (t, secs) => t.mock.timers.tick(secs * 1000);

test('links are read from the YouTube forms only', () => {
  for (const link of [`https://www.youtube.com/watch?v=${ONE}&t=3`, `youtu.be/${ONE}?si=x`, `https://music.youtube.com/watch?v=${ONE}`, `https://youtube.com/shorts/${ONE}`, `https://m.youtube.com/watch?v=${ONE}`]) {
    assert.equal(videoId(link), ONE, link);
  }
  for (const link of ['https://example.com/watch?v=aaaaaaaaaaa', 'https://youtube.com.evil.test/watch?v=aaaaaaaaaaa', 'https://youtu.be/short', 'https://youtube.com/playlist?list=x', 'javascript://youtu.be/aaaaaaaaaaa', '', 7]) {
    assert.equal(videoId(link), null, String(link));
  }
});

test('search drops unplayable videos, is cached 7 days and never shows the key', async (t) => {
  const { tube, people: [a, b] } = await setup(t);
  await a.say({ t: 'music.search', q: 'Song' });
  const found = a.ws.last('music.results');
  assert.equal(found.q, 'Song');
  assert.deepEqual(found.results.map((r) => r.id), [ONE, TWO, 'allowedIN00']);
  assert.deepEqual(found.results[1], { id: TWO, title: 'Song two', channel: 'Demo channel', duration: 3661, thumb: `https://i.ytimg.com/vi/${TWO}/mqdefault.jpg` });
  const { params, url } = tube.calls[0];
  assert.deepEqual(params, { part: 'snippet', type: 'video', videoEmbeddable: 'true', videoSyndicated: 'true', videoCategoryId: '10', safeSearch: 'none', regionCode: 'IN', maxResults: '15', q: 'song' });
  assert.ok(!url.includes(YOUTUBE_ENV.YOUTUBE_API_KEY));
  await b.say({ t: 'music.search', q: ' SONG ' });
  assert.equal(b.ws.last('music.results').results.length, 3);
  assert.equal(tube.calls.length, 2);
  tick(t, 7 * 24 * 3600 + 1);
  await b.say({ t: 'music.search', q: 'song' });
  assert.equal(tube.calls.length, 4);
  assert.equal(a.ws.all('music.results').length, 1);
});

test('rate limit, no quota, busy and a pasted link without search quota', async (t) => {
  const { tube, people: [a] } = await setup(t, [A]);
  for (let i = 0; i < 6; i++) await a.say({ t: 'music.search', q: 'song' });
  await a.say({ t: 'music.search', q: 'song' });
  assert.equal(code(a), 'rate_limited');
  tick(t, 61);
  tube.fail = (path) => (path === 'search' ? { status: 403, reason: 'quotaExceeded' } : null);
  await a.say({ t: 'music.search', q: 'new words' });
  assert.equal(code(a), 'no_quota');
  await a.say({ t: 'music.search', q: 'song' });
  assert.equal(a.ws.all('music.results').length, 7);
  await a.say({ t: 'music.add', url: `https://youtu.be/${ONE}` });
  assert.equal(state(a).current.id, ONE);
  tube.fail = () => ({ status: 500, reason: 'backendError' });
  await a.say({ t: 'music.add', id: TWO });
  assert.equal(code(a), 'busy');
  assert.ok(!JSON.stringify(a.ws.sent).includes('top-secret'));
});

test('add refuses what cannot play and bad input', async (t) => {
  const { people: [a] } = await setup(t, [A]);
  for (const id of ['noembed0000', 'private0000', 'liveNow0000', 'blockedIN00', 'otherOnly00', 'missing0000', 'bad']) {
    a.ws.sent.length = 0;
    await a.say({ t: 'music.add', id });
    assert.equal(code(a), 'not_playable', id);
  }
  await a.say({ t: 'music.add', url: 'https://example.com' });
  assert.equal(code(a), 'not_playable');
  for (const bad of [{ t: 'music.add' }, { t: 'music.seek', pos: 'x' }, { t: 'music.remove' }, { t: 'music.skip' }, { t: 'music.search', q: ' ' }, { t: 'music.search', q: 'x'.repeat(101) }, { t: 'music.time' }, { t: 'music.nothing' }]) {
    a.ws.sent.length = 0;
    await a.say(bad);
    assert.equal(code(a), 'bad_message', JSON.stringify(bad));
  }
});

test('queue starts at once, advances by time and is limited to 30', async (t) => {
  const { people: [a, b] } = await setup(t);
  await a.say({ t: 'music.add', id: ONE });
  assert.deepEqual([state(b).current.id, state(b).current.by, state(b).playing, state(b).pos, state(b).at], [ONE, 'S1001', true, 0, 1_000_000]);
  assert.equal('key' in state(b).current, false);
  await b.say({ t: 'music.add', id: TWO });
  await b.say({ t: 'music.add', id: ONE });
  assert.deepEqual(state(a).queue.map((item) => [item.id, item.key, item.by]), [[TWO, 2, 'S1002'], [ONE, 3, 'S1002']]);
  tick(t, 130);
  await b.say({ t: 'music.join' });
  assert.deepEqual([state(a).current.id, state(a).at, state(a).pos, state(a).queue.length], [TWO, 1_100_000, 0, 1]);
  await a.say({ t: 'music.remove', key: 3 });
  assert.equal(state(a).queue.length, 0);
  for (let i = 0; i < 31; i++) await a.say({ t: 'music.add', id: ONE });
  assert.equal(code(a), 'queue_full');
  assert.equal(state(a).queue.length, 30);
  tick(t, 3600 * 3);
  await b.say({ t: 'music.join' });
  assert.deepEqual([state(a).current, state(a).playing, state(a).queue], [null, false, []]);
});

test('pause, resume and seek keep the position', async (t) => {
  const { people: [a, b] } = await setup(t);
  await a.say({ t: 'music.add', id: ONE });
  tick(t, 10);
  await b.say({ t: 'music.pause' });
  assert.deepEqual([state(a).pos, state(a).playing], [10, false]);
  tick(t, 500);
  await a.say({ t: 'music.play' });
  assert.deepEqual([state(b).pos, state(b).playing, state(b).at], [10, true, 1_510_000]);
  await a.say({ t: 'music.seek', pos: 50 });
  assert.equal(state(b).pos, 50);
  await a.say({ t: 'music.seek', pos: -5 });
  assert.equal(state(b).pos, 0);
  await a.say({ t: 'music.seek', pos: 9999 });
  assert.equal(state(b).current, null);
});

test('skip and ended act once, and ended only near the end', async (t) => {
  const { people: [a, b] } = await setup(t);
  for (const id of [ONE, TWO, ONE]) await a.say({ t: 'music.add', id });
  tick(t, 90);
  await a.say({ t: 'music.ended', id: ONE });
  assert.equal(state(a).current.id, ONE);
  tick(t, 6);
  await a.say({ t: 'music.ended', id: ONE });
  await b.say({ t: 'music.ended', id: ONE });
  assert.deepEqual([state(a).current.id, state(a).queue.length], [TWO, 1]);
  await a.say({ t: 'music.skip', id: TWO });
  await b.say({ t: 'music.skip', id: TWO });
  assert.deepEqual([state(a).current.id, state(a).queue.length], [ONE, 0]);
});

test('a video is skipped once half the listeners cannot play it', async (t) => {
  const { people: [a, b, c, d] } = await setup(t, [A, B, C, G]);
  await a.say({ t: 'music.add', id: ONE });
  await a.say({ t: 'music.add', id: TWO });
  await b.say({ t: 'music.blocked', id: ONE });
  await b.say({ t: 'music.blocked', id: ONE });
  assert.equal(state(a).current.id, ONE);
  await c.say({ t: 'music.blocked', id: ONE });
  assert.equal(state(d).current.id, TWO);
});

test('mute, admin and not_listening rules', async (t) => {
  const { w, people: [a, admin] } = await setup(t, [A, ADMIN]);
  await a.say({ t: 'music.add', id: ONE });
  const outside = await w.join(w.hub(), B);
  for (const m of [{ t: 'music.pause' }, { t: 'music.search', q: 'song' }, { t: 'music.add', id: ONE }, { t: 'music.ended', id: ONE }]) {
    outside.ws.sent.length = 0;
    await outside.say(m);
    assert.equal(code(outside), 'not_listening', m.t);
  }
  await outside.say({ t: 'music.time', t0: 5 });
  assert.deepEqual(outside.ws.last('music.time'), { t: 'music.time', t0: 5, at: 1_000_000 });
  assert.equal(outside.ws.all('music').length, 0);
  await a.say({ t: 'music.clear' });
  assert.equal(code(a), 'not_admin');
  await admin.say({ t: 'mute', uid: 'ua', minutes: 5 });
  for (const m of [{ t: 'music.pause' }, { t: 'music.search', q: 'song' }, { t: 'music.add', id: ONE }, { t: 'music.skip', id: ONE }]) {
    a.ws.sent.length = 0;
    await a.say(m);
    assert.equal(code(a), 'muted', m.t);
  }
  await a.say({ t: 'music.leave' });
  await a.say({ t: 'music.join' });
  assert.equal(state(a).current.id, ONE);
  await admin.say({ t: 'music.clear' });
  assert.deepEqual([state(a).current, state(a).queue], [null, []]);
});

test('listeners leave with their socket and the state survives a new Hub', async (t) => {
  const { w, people: [a, b] } = await setup(t);
  assert.equal(state(a).listeners, 2);
  await a.say({ t: 'music.add', id: ONE });
  await a.say({ t: 'music.add', id: TWO });
  await a.say({ t: 'music.search', q: 'song' });
  await w.drop(b);
  assert.equal(state(a).listeners, 1);
  w.hibernate('hub', 'hub');
  const c = await w.join(w.hub(), C);
  assert.deepEqual(c.ws.last('hello').music, { on: true, listeners: 1 });
  await c.say({ t: 'music.join' });
  assert.deepEqual([state(c).current.id, state(c).queue.length, state(c).listeners], [ONE, 1, 2]);
});

test('without the key everything is off', async () => {
  const w = await world();
  const a = await w.join(w.hub(), A);
  assert.deepEqual(a.ws.last('hello').music, { on: false, listeners: 0 });
  for (const m of [{ t: 'music.join' }, { t: 'music.time', t0: 1 }, { t: 'music.search', q: 'x' }]) {
    a.ws.sent.length = 0;
    await a.say(m);
    assert.equal(code(a), 'music_off', m.t);
  }
});
