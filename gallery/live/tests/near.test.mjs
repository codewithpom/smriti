// Near You: the private contact store. Every person and number here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeCtx } from './runtime.mjs';
import { Near } from '../src/near.js';

const KEY = Buffer.alloc(32, 7).toString('base64');
const T0 = Date.UTC(2027, 0, 5, 10);
const PASS = 'copper lantern river 482';
const HERE = { lat: 22.44, lon: 88.4 };
const person = (n, close = {}) => ({ regno: String(n), pid: `S${n}`, name: `Test Person${n}`, close });
const place = (km = 0, area = 'Testpur') => ({ label: 'Home', pin: '700999', area, lat: HERE.lat + km / 111.2, lon: HERE.lon });
const phone = (n) => `98${String(n).padStart(8, '0')}`;
const profile = (n, extra = {}) => ({ phone: phone(n), parentPhone: phone(n + 50000), parentOk: true, instagram: '', places: [place()], trusted: [], password: PASS, ...extra });

async function setup(t, { count = 3, env = {}, roster } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: T0 });
  const ctx = fakeCtx();
  const near = new Near(ctx, { NEAR_KEY: KEY, ...env });
  const raw = (path, body) => near.fetch(new Request(`https://near${path}`, { method: 'POST', body: JSON.stringify(body) }));
  const call = async (path, body) => { const r = await raw(path, body); return { status: r.status, ...(await r.json()) }; };
  const people = roster ?? Array.from({ length: count }, (_, i) => person(1001 + i));
  const save = (n, extra) => call('/save', { regno: String(n), email: `rkmv${n}@gmail.com`, profile: profile(n, extra) });
  let host = 0;
  const login = (who, password = PASS, ip = `10.0.${host >> 8}.${host++ & 255}`) => call('/login', { who: String(who), password, ip });
  const reload = () => new Near(ctx, { NEAR_KEY: KEY, ...env });
  if (!env.skipRoster) assert.equal((await call('/roster', { people })).ok, true);
  return { ctx, near, call, raw, save, login, reload, tick: (ms) => t.mock.timers.tick(ms) };
}
const fails = (answer, status, error) => { assert.equal(answer.status, status, JSON.stringify(answer)); assert.equal(answer.ok, false); assert.equal(answer.error, error); };

test('no usable key means not configured', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: T0 });
  for (const NEAR_KEY of [undefined, '', 'short', Buffer.alloc(16).toString('base64')]) {
    const r = await new Near(fakeCtx(), { NEAR_KEY }).fetch(new Request('https://near/me', { method: 'POST', body: '{"regno":"1001"}' }));
    assert.equal(r.status, 501);
    assert.equal((await r.json()).error, 'not_configured');
  }
});

test('save and read back, with numbers tidied and never the password', async (t) => {
  const w = await setup(t);
  assert.equal((await w.save(1001, { phone: '+91 98765-43210', parentPhone: '09876500000', instagram: '@some.one_1', trusted: ['1002'] })).ok, true);
  const me = await w.call('/me', { regno: '1001' });
  assert.equal(me.member, true);
  assert.equal(me.profile.phone, '919876543210');
  assert.equal(me.profile.parentPhone, '919876500000');
  assert.equal(me.profile.instagram, 'some.one_1');
  assert.deepEqual(me.profile.trusted, ['1002']);
  assert.equal(me.profile.lastUsed, null);
  assert.deepEqual(me.people.map((p) => p.regno), ['1002', '1003']);
  assert.doesNotMatch(JSON.stringify(me), /copper|password|hash|salt/i);
});

test('people for the picker are closest first', async (t) => {
  const w = await setup(t, { roster: [person(1001, { 1003: 4 }), person(1002), person(1003, { 1001: 4 })] });
  assert.deepEqual((await w.call('/me', { regno: '1001' })).people.map((p) => p.regno), ['1003', '1002']);
});

test('only listed members can save, log in or appear', async (t) => {
  const w = await setup(t);
  fails(await w.save(9999), 403, 'not_member');
  const outsider = await w.call('/me', { regno: '9999' });
  assert.equal(outsider.member, false);
  assert.deepEqual(outsider.people, []);
  await w.save(1001); await w.save(1002);
  await w.call('/roster', { people: [person(1001), person(1003)] });
  fails(await w.login(1002), 401, 'wrong_login');
  const { token } = await w.login(1001);
  assert.deepEqual((await w.call('/near', { token, ...HERE })).people, []);
  await w.call('/roster', { people: [person(1001), person(1002)] });
  assert.equal((await w.login(1002)).ok, true, 'the saved profile came back');
});

test('a bad member list changes nothing', async (t) => {
  const w = await setup(t);
  for (const people of [[], null, [{ regno: 'x', name: 'A', pid: 'S1', close: {} }], [{ regno: '1001' }]]) fails(await w.call('/roster', { people }), 400, 'bad_roster');
  assert.equal((await w.call('/me', { regno: '1001' })).member, true);
});

test('save checks every field', async (t) => {
  const w = await setup(t, { count: 9 });
  const bad = [
    [{ phone: '12345' }, 'bad_phone'], [{ phone: '1234567890' }, 'bad_phone'], [{ parentPhone: 'abc' }, 'bad_phone'],
    [{ phone: '', parentPhone: '' }, 'phone_needed'], [{ parentOk: false }, 'parent_ok_needed'], [{ parentOk: 'yes' }, 'parent_ok_needed'],
    [{ instagram: 'no spaces' }, 'bad_instagram'], [{ instagram: 'x'.repeat(31) }, 'bad_instagram'],
    [{ places: [] }, 'place_needed'], [{ places: [place(), place(), place()] }, 'bad_place'],
    [{ places: [{ ...place(), pin: '012345' }] }, 'bad_place'], [{ places: [{ ...place(), lat: 51 }] }, 'bad_place'], [{ places: [{ ...place(), lat: '22' }] }, 'bad_place'],
    [{ places: [{ ...place(), area: '<b>x</b>' }] }, 'bad_place'], [{ places: [{ ...place(), label: 'Secret' }] }, 'bad_place'],
    [{ trusted: ['1001'] }, 'bad_trusted'], [{ trusted: ['9999'] }, 'bad_trusted'], [{ trusted: ['1002', '1002'] }, 'bad_trusted'],
    [{ trusted: ['1002', '1003', '1004', '1005', '1006', '1007'] }, 'bad_trusted'], [{ password: undefined }, 'password_needed'],
  ];
  for (const [extra, error] of bad) fails(await w.save(1001, extra), 400, error);
  assert.equal((await w.call('/me', { regno: '1001' })).profile, null);
  assert.equal((await w.save(1001, { phone: '' })).ok, true, 'a parent number alone is enough');
  assert.equal((await w.save(1001, { parentPhone: '', parentOk: false })).ok, true, 'an own number alone is enough');
});

test('weak passwords are refused with the reason', async (t) => {
  const w = await setup(t);
  for (const [password, why] of [['short 1', 'short'], ['         a', 'short'], ['my 1001 is good', 'personal'], ['hello PERSON1001x', 'personal'],
    ['aaaaaaaaaaaa', 'common'], ['1234567890', 'common'], ['abcdefghij', 'common'], ['Password123!', 'common'], ['narendrapur2027', 'common']]) {
    const r = await w.save(1001, { password });
    fails(r, 400, 'weak_password');
    assert.equal(r.why, why, password);
  }
  fails(await w.save(1001, { password: 'x y '.repeat(30) }), 400, 'weak_password');
});

test('editing without a password keeps the old one; a new one replaces it', async (t) => {
  const w = await setup(t);
  await w.save(1001);
  assert.equal((await w.save(1001, { password: undefined, instagram: 'new' })).ok, true);
  assert.equal((await w.login(1001)).ok, true);
  await w.save(1001, { password: 'velvet harbour 907 moss' });
  fails(await w.login(1001), 401, 'wrong_login');
  assert.equal((await w.login(1001, 'velvet harbour 907 moss')).ok, true);
});

test('changing the password ends open sessions', async (t) => {
  const w = await setup(t);
  await w.save(1001);
  const { token } = await w.login(1001);
  await w.save(1001, { password: 'velvet harbour 907 moss' });
  fails(await w.call('/near', { token, ...HERE }), 401, 'session_over');
});

test('login takes the email or the reg number and answers with the family number', async (t) => {
  const w = await setup(t);
  await w.save(1001);
  const r = await w.login(' RKMV1001@Gmail.com ');
  assert.equal(r.ok, true);
  assert.equal(r.name, 'Test Person1001');
  assert.equal(r.parentPhone, `91${phone(51001)}`);
  assert.equal(r.until, T0 + 600000);
  assert.equal(r.usesLeft, 2);
  assert.ok(r.token.length >= 40);
  assert.equal((await w.login('1001')).ok, true);
  assert.equal((await w.call('/me', { regno: '1001' })).profile.lastUsed, T0);
});

test('unknown, unsaved and wrong all look and cost the same', async (t) => {
  const w = await setup(t);
  await w.save(1001);
  const original = crypto.subtle.deriveBits;
  let hashes = 0;
  crypto.subtle.deriveBits = function (alg, ...rest) { if (alg.name === 'PBKDF2') { hashes++; assert.equal(alg.iterations, 100000); } return original.call(this, alg, ...rest); };
  try {
    const answers = [];
    for (const who of ['1001', '1002', '9999', 'someone@else.com', '', 'x'.repeat(5000)]) {
      hashes = 0;
      answers.push(JSON.stringify(await w.login(who, 'not the password')));
      assert.equal(hashes, 1, who.slice(0, 20));
    }
    assert.equal(new Set(answers).size, 1);
  } finally { crypto.subtle.deriveBits = original; }
});

test('wrong tries wait longer and longer but never lock for good', async (t) => {
  const w = await setup(t);
  await w.save(1001);
  for (let i = 0; i < 5; i++) fails(await w.login(1001, 'wrong wrong 1'), 401, 'wrong_login');
  for (const wait of [60, 120, 240, 480, 900, 900]) {
    const r = await w.login(1001);
    fails(r, 429, 'wait');
    assert.equal(r.retry, wait);
    w.tick(wait * 1000 - 1000);
    const late = await w.login('rkmv1001@gmail.com');
    fails(late, 429, 'wait');
    assert.equal(late.retry, 1, 'refused tries do not lengthen the wait');
    w.tick(1000);
    fails(await w.login(1001, 'wrong wrong 1'), 401, 'wrong_login');
  }
  w.tick(900000);
  assert.equal((await w.login(1001)).ok, true);
  fails(await w.login(1001, 'wrong wrong 1'), 401, 'wrong_login');
  assert.equal((await w.login(1001)).ok, true, 'success cleared the count');
});

test('unknown people wait the same way', async (t) => {
  const w = await setup(t);
  for (let i = 0; i < 5; i++) fails(await w.login(9999), 401, 'wrong_login');
  fails(await w.login(9999), 429, 'wait');
});

test('a day without wrong tries clears the count', async (t) => {
  const w = await setup(t);
  for (let i = 0; i < 4; i++) await w.login(1001, 'wrong wrong 1');
  w.tick(86400001);
  for (let i = 0; i < 5; i++) fails(await w.login(1001, 'wrong wrong 1'), 401, 'wrong_login');
});

test('parallel guesses get no extra tries', async (t) => {
  const w = await setup(t);
  await w.save(1001);
  const answers = await Promise.all(Array.from({ length: 30 }, () => w.login(1001, 'wrong wrong 1')));
  assert.equal(answers.filter((a) => a.status === 401).length, 5);
  assert.equal(answers.filter((a) => a.status === 429).length, 25);
});

test('one address gets 20 wrong tries an hour, over all names', async (t) => {
  const w = await setup(t);
  await w.save(1001);
  for (let i = 0; i < 20; i++) fails(await w.login(2000 + i, 'wrong wrong 1', '2001:db8:1:2::' + i), 401, 'wrong_login');
  fails(await w.login(1001, PASS, '2001:db8:1:2:ffff::1'), 429, 'wait');
  assert.equal((await w.login(1001, PASS, '2001:db8:1:3::1')).ok, true);
  w.tick(3600001);
  assert.equal((await w.login(1001, PASS, '2001:db8:1:2::1')).ok, true);
});

test('limits survive the object being rebuilt', async (t) => {
  const w = await setup(t);
  await w.save(1001);
  for (let i = 0; i < 5; i++) await w.login(1001, 'wrong wrong 1');
  const r = await w.reload().fetch(new Request('https://near/login', { method: 'POST', body: JSON.stringify({ who: '1001', password: PASS, ip: '1.1.1.1' }) }));
  assert.equal(r.status, 429);
});

test('three uses in 24 hours', async (t) => {
  const w = await setup(t);
  await w.save(1001);
  for (const left of [2, 1, 0]) assert.equal((await w.login(1001)).usesLeft, left);
  fails(await w.login(1001, 'wrong wrong 1'), 401, 'wrong_login');
  fails(await w.login(1001), 429, 'daily_limit');
  await w.save(1001);
  fails(await w.login(1001), 429, 'daily_limit');
  w.tick(86400001);
  assert.equal((await w.login(1001)).ok, true);
});

test('deleting and saving again does not reset the daily uses', async (t) => {
  const w = await setup(t);
  await w.save(1001);
  for (let i = 0; i < 3; i++) await w.login(1001);
  await w.call('/forget', { regno: '1001' });
  await w.save(1001);
  fails(await w.login(1001), 429, 'daily_limit');
});

test('a session ends after 10 minutes, after two looks, and on end', async (t) => {
  const w = await setup(t);
  await w.save(1001); await w.save(1002);
  const a = await w.login(1001);
  fails(await w.call('/near', { token: a.token, lat: 'x', lon: 88 }), 400, 'bad_location');
  assert.equal((await w.call('/near', { token: a.token, ...HERE })).looksLeft, 1, 'a bad location costs nothing');
  assert.equal((await w.call('/near', { token: a.token, ...HERE })).looksLeft, 0);
  fails(await w.call('/near', { token: a.token, ...HERE }), 429, 'no_looks_left');
  const b = await w.login(1001);
  w.tick(600001);
  fails(await w.call('/near', { token: b.token, ...HERE }), 401, 'session_over');
  const c = await w.login(1001);
  assert.equal((await w.call('/end', { token: c.token })).ok, true);
  fails(await w.call('/near', { token: c.token, ...HERE }), 401, 'session_over');
  for (const token of [undefined, '', 'nope', 5]) fails(await w.call('/near', { token, ...HERE }), 401, 'session_over');
  assert.equal((await w.call('/end', { token: 'nope' })).ok, true);
});

test('parallel looks cannot pass the limit', async (t) => {
  const w = await setup(t);
  await w.save(1001);
  const { token } = await w.login(1001);
  const answers = await Promise.all(Array.from({ length: 8 }, () => w.call('/near', { token, ...HERE })));
  assert.equal(answers.filter((a) => a.ok).length, 2);
});

test('order: trusted, then distance step, then closeness; ten at most', async (t) => {
  const roster = [person(1001, { 1004: 9, 1005: 3 }), ...Array.from({ length: 14 }, (_, i) => person(1002 + i))];
  const w = await setup(t, { roster });
  await w.save(1001, { trusted: ['1002', '1003'] });
  await w.save(1002, { places: [place(80, 'Far')] });
  await w.save(1003, { places: [place(12, 'Middle')] });
  await w.save(1004, { places: [place(3.5)] });
  await w.save(1005, { places: [place(2.5)] });
  await w.save(1006, { places: [place(60, 'Away'), { ...place(1, 'Close by'), label: 'Hostel' }] });
  for (let n = 1007; n <= 1015; n++) await w.save(n, { places: [place(30)] });
  const { token } = await w.login(1001);
  const { people } = await w.call('/near', { token, ...HERE });
  assert.equal(people.length, 10);
  assert.deepEqual(people.slice(0, 5).map((p) => [p.name.slice(-4), p.distance, p.trusted]), [
    ['1003', 'about 10 km', true], ['1002', '50+ km', true], ['1006', 'under 2 km', false], ['1004', 'about 3 km', false], ['1005', 'about 3 km', false]]);
  assert.equal(people[2].area, 'Close by');
  assert.deepEqual(Object.keys(people[0]).sort(), ['area', 'distance', 'instagram', 'name', 'parentPhone', 'phone', 'trusted']);
  assert.ok(people.every((p) => p.name !== 'Test Person1001'));
});

test('distance steps', async () => {
  const { distanceText, kmBetween } = await import('../src/near-rank.js');
  assert.deepEqual([0, 1.9, 2, 3.9, 4, 7.4, 7.5, 14.9, 15, 26.9, 27, 49.9, 50, 900].map(distanceText),
    ['under 2 km', 'under 2 km', 'about 3 km', 'about 3 km', 'about 5 km', 'about 5 km', 'about 10 km', 'about 10 km', 'about 20 km', 'about 20 km', 'about 35 km', 'about 35 km', '50+ km', '50+ km']);
  assert.ok(Math.abs(kmBetween({ lat: 22.57, lon: 88.36 }, { lat: 28.61, lon: 77.21 }) - 1305) < 15);
});

test('forget and block remove the person everywhere', async (t) => {
  const w = await setup(t);
  await w.save(1001); await w.save(1002); await w.save(1003);
  const open = await w.login(1002);
  await w.call('/forget', { regno: '1002' });
  fails(await w.call('/near', { token: open.token, ...HERE }), 401, 'session_over');
  fails(await w.login(1002), 401, 'wrong_login');
  assert.equal((await w.call('/me', { regno: '1002' })).profile, null);
  await w.call('/block', { regno: '1003', blocked: true });
  fails(await w.save(1003), 403, 'blocked');
  assert.equal((await w.call('/me', { regno: '1003' })).blocked, true);
  const { token } = await w.login(1001);
  assert.deepEqual((await w.call('/near', { token, ...HERE })).people, []);
  await w.call('/block', { regno: '1003', blocked: false });
  assert.equal((await w.save(1003)).ok, true);
});

test('nothing private is stored readable', async (t) => {
  const w = await setup(t);
  await w.save(1001, { instagram: 'findme_please', trusted: ['1002'], places: [place(0, 'Secretpara')] });
  const { token } = await w.login(1001, PASS, '203.0.113.77');
  await w.login(1001, 'wrong wrong 1', '203.0.113.77');
  await w.call('/near', { token, lat: 22.4361, lon: 88.4123 });
  const tables = w.ctx.storage.sql.exec("SELECT name FROM sqlite_master WHERE type='table'").toArray();
  let dump = JSON.stringify([...w.ctx.kv]);
  for (const { name } of tables) {
    for (const row of w.ctx.storage.sql.exec(`SELECT * FROM "${name}"`).toArray()) {
      for (const value of Object.values(row)) dump += ` ${value instanceof Uint8Array ? Buffer.from(value).toString('latin1') : value}`;
    }
  }
  for (const secret of [phone(1001), phone(51001), 'findme_please', 'Secretpara', 'gmail.com', PASS, 'wrong wrong', token, '203.0.113.77', '22.43', '88.41', KEY]) assert.ok(!dump.includes(secret), `stored in the clear: ${secret}`);
});

test('errors and logs carry nothing private', async (t) => {
  const w = await setup(t);
  const lines = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) t.mock.method(console, level, (...a) => lines.push(a.map(String).join(' ')));
  await w.save(1001);
  await w.save(1001, { phone: '98xx000077' });
  await w.login(1001, 'mistyped lantern 5');
  const r = await w.near.fetch(new Request('https://near/login', { method: 'POST', body: '{"password":"half' }));
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error, 'bad_request');
  assert.equal((await w.near.fetch(new Request('https://near/nothing', { method: 'POST', body: '{}' }))).status, 404);
  assert.deepEqual(lines, []);
});

test('the owner gets a mail, and a broken mailer changes nothing', async (t) => {
  const sent = [];
  let broken = false;
  t.mock.method(globalThis, 'fetch', async (url, init) => { if (broken) throw new Error('down'); sent.push([String(url), JSON.parse(init.body)]); return new Response('ok'); });
  const w = await setup(t, { env: { NEAR_MAIL_URL: 'https://mail.example/run', NEAR_MAIL_KEY: 'k' } });
  await w.save(1001);
  await w.login(1001, 'wrong wrong 1');
  assert.equal(sent.length, 0);
  assert.equal((await w.login(1001)).ok, true);
  await Promise.all(w.ctx.pending.splice(0));
  assert.deepEqual(sent, [['https://mail.example/run', { key: 'k', to: 'rkmv1001@gmail.com', when: T0 }]]);
  broken = true;
  assert.equal((await w.login(1001)).ok, true);
  await Promise.all(w.ctx.pending.splice(0));
});

test('one unreadable profile does not break the list for the others', async (t) => {
  const w = await setup(t);
  for (const n of [1001, 1002, 1003]) await w.save(n);
  w.ctx.storage.sql.exec('UPDATE profiles SET data = ? WHERE regno = ?', new Uint8Array(40), '1002');
  const { token } = await w.login(1001);
  const r = await w.call('/near', { token, ...HERE });
  assert.deepEqual(r.people.map((p) => p.name), ['Test Person1003']);
});

test('one address cannot keep a student locked out', async (t) => {
  const w = await setup(t);
  await w.save(1001);
  let refused = 0;
  for (let minute = 0; minute < 24 * 60; minute++) {
    const r = await w.call('/login', { who: '1001', password: 'wrong wrong 1', ip: '6.6.6.6' });
    if (r.status === 429) refused++;
    w.tick(60000);
    if (minute === 45) assert.equal((await w.login(1001)).ok, true, 'the owner gets in while the attack goes on');
  }
  assert.ok(refused > 1400, String(refused));
  assert.equal((await w.login(1001)).ok, true);
});

test('one password reveals few new people a day and a week, and never hides trusted ones', async (t) => {
  const w = await setup(t, { count: 121 });
  await w.save(1001, { trusted: ['1121'] });
  for (let i = 0; i < 120; i++) await w.save(1002 + i, { places: [place(i * 5)] });
  const seen = new Set();
  const day = async (d) => {
    for (let use = 0; use < 3; use++) {
      const { token } = await w.login(1001);
      for (let look = 0; look < 2; look++) {
        const { people } = await w.call('/near', { token, lat: HERE.lat + (d * 6 + use * 2 + look) * 0.5, lon: HERE.lon });
        assert.equal(people.length, 10);
        assert.equal(people[0].name, 'Test Person1121');
        for (const p of people) if (!p.trusted) seen.add(p.name);
      }
    }
  };
  await day(0);
  assert.equal(seen.size, 20);
  for (let d = 1; d < 6; d++) { w.tick(86400001); await day(d); }
  assert.equal(seen.size, 40);
  w.tick(86400001 * 7);
  await day(0.5);
  assert.equal(seen.size > 40, true, 'after a week new people can be seen again');
});

test('deleting and saving again does not reset who has been seen', async (t) => {
  const w = await setup(t, { count: 61 });
  await w.save(1001);
  for (let i = 0; i < 60; i++) await w.save(1002 + i, { places: [place(i * 5)] });
  const seen = new Set();
  for (let use = 0; use < 3; use++) {
    const { token } = await w.login(1001);
    for (const step of [0, 1]) for (const p of (await w.call('/near', { token, lat: HERE.lat + (use * 2 + step) * 0.5, lon: HERE.lon })).people) seen.add(p.name);
    await w.call('/forget', { regno: '1001' });
    await w.save(1001);
  }
  assert.equal(seen.size, 20);
});

test('blocking, deleting and the member list work without a key', async (t) => {
  const w = await setup(t);
  await w.save(1001);
  const bare = new Near(w.ctx, {});
  const post = async (path, body) => (await bare.fetch(new Request(`https://near${path}`, { method: 'POST', body: JSON.stringify(body) }))).status;
  assert.equal(await post('/block', { regno: '1001', blocked: true }), 200);
  assert.equal(await post('/forget', { regno: '1002' }), 200);
  assert.equal(await post('/roster', { people: [person(1001), person(1002)] }), 200);
  assert.equal(await post('/login', { who: '1001', password: PASS, ip: '1.1.1.1' }), 501);
  fails(await w.login(1001), 401, 'wrong_login');
});

test('a password holding an own or parent number is refused', async (t) => {
  const w = await setup(t);
  for (const password of [phone(1001), `call ${phone(51001)}`, `98000 01001 ok`]) {
    const r = await w.save(1001, { password });
    fails(r, 400, 'weak_password');
    assert.equal(r.why, 'personal', password);
  }
});

test('after a lost key people can set up again', async (t) => {
  const w = await setup(t);
  await w.save(1001);
  const other = new Near(w.ctx, { NEAR_KEY: Buffer.alloc(32, 9).toString('base64') });
  const call = async (path, body) => { const r = await other.fetch(new Request(`https://near${path}`, { method: 'POST', body: JSON.stringify(body) })); return { status: r.status, ...(await r.json()) }; };
  const me = await call('/me', { regno: '1001' });
  assert.equal(me.status, 200);
  assert.equal(me.profile, null);
  assert.equal((await call('/save', { regno: '1001', email: 'rkmv1001@gmail.com', profile: profile(1001) })).ok, true);
  assert.equal((await call('/login', { who: '1001', password: PASS, ip: '1.1.1.1' })).ok, true);
});

test('a new password from the owner ends the wait', async (t) => {
  const w = await setup(t);
  await w.save(1001);
  for (let i = 0; i < 5; i++) await w.login(1001, 'wrong wrong 1');
  fails(await w.login(1001), 429, 'wait');
  await w.save(1001, { password: undefined });
  fails(await w.login(1001), 429, 'wait');
  await w.save(1001);
  assert.equal((await w.login(1001)).ok, true);
});

test('a right password over the daily limit still tells the owner, once a day', async (t) => {
  let mails = 0;
  t.mock.method(globalThis, 'fetch', async () => { mails++; return new Response('ok'); });
  const w = await setup(t, { env: { NEAR_MAIL_URL: 'https://mail.example/run', NEAR_MAIL_KEY: 'k' } });
  await w.save(1001);
  for (let i = 0; i < 3; i++) await w.login(1001);
  w.tick(3600000);
  for (let i = 0; i < 4; i++) fails(await w.login(1001), 429, 'daily_limit');
  await Promise.all(w.ctx.pending.splice(0));
  assert.equal(mails, 4);
  assert.equal((await w.call('/me', { regno: '1001' })).profile.lastUsed, T0 + 3600000);
});

test('the tables that every call cleans have indexes', async (t) => {
  const w = await setup(t);
  for (const [table, column] of [['tries', 'at'], ['address_tries', 'at'], ['uses', 'at'], ['sessions', 'until'], ['seen', 'at']]) {
    const plan = w.ctx.storage.sql.exec(`EXPLAIN QUERY PLAN DELETE FROM ${table} WHERE ${column} <= ?`, 5).toArray();
    assert.match(JSON.stringify(plan), /USING .*INDEX/, table);
  }
});
