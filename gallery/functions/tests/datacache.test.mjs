import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData, clearSavedData } from '../../js/datacache.js';

const NAMES = ['photos', 'people', 'graph', 'questions'];
const H = { photos: 'a'.repeat(16), people: 'b'.repeat(16), graph: 'c'.repeat(16), questions: 'd'.repeat(16) };

// The parts of the browser's CacheStorage that the module may use.
function fakeCaches() {
  const all = new Map();
  const key = (r) => (typeof r === 'string' ? r : r.url);
  return {
    all,
    async open(name) {
      if (!all.has(name)) all.set(name, new Map());
      const m = all.get(name);
      return {
        async match(r) { return m.get(key(r))?.clone(); },
        async put(r, res) { m.set(key(r), res.clone()); },
        async delete(r) { return m.delete(key(r)); },
        async keys() { return [...m.keys()].map((url) => ({ url })); },
      };
    },
    async delete(name) { return all.delete(name); },
    async keys() { return [...all.keys()]; },
  };
}
const saved = (c) => [...c.all.values()].flatMap((m) => [...m.keys()]);

function server({ hashes = H, status = 200, fail, labelled = true } = {}) {
  const s = { hashes: { ...hashes }, status, fail, versions: 0, downloads: [], auth: [] };
  s.fetcher = async (input, init = {}) => {
    const url = new URL(String(input));
    assert.equal(url.host, 'site.test');
    s.auth.push(new Headers(init.headers).get('authorization'));
    const isList = url.pathname === '/api/versions';
    if (isList) s.versions += 1;
    if (s.status !== 200) return Response.json({ ok: false }, { status: s.status });
    if (isList) return Response.json({ ok: true, files: s.hashes });
    const name = url.pathname.replace('/api/data/', '');
    s.downloads.push(name);
    if (s.fail === name) return new Response('', { status: 500 });
    return Response.json([{ name, hash: s.hashes[name] }], { headers: labelled ? { 'x-data-version': s.hashes[name] } : {} });
  };
  return s;
}
const load = (s, storage, uid = 'u1') => loadData({ names: NAMES, uid, token: 'secret', api: 'https://site.test/api', fetcher: s.fetcher, storage });

test('first visit downloads everything; the next downloads nothing but still asks the server', async () => {
  const s = server(); const c = fakeCaches();
  const first = await load(s, c);
  assert.deepEqual(Object.keys(first).sort(), [...NAMES].sort());
  assert.deepEqual([...s.downloads].sort(), [...NAMES].sort());
  assert.equal(s.versions, 0, 'a first visit makes no extra trip');
  s.downloads.length = 0; s.auth.length = 0;
  assert.deepEqual(await load(s, c), first);
  assert.deepEqual(s.downloads, []);
  assert.deepEqual(s.auth, ['Bearer secret'], 'approval is checked on every visit, with one request');
});

test('after a scan only the changed file downloads and the old copy goes', async () => {
  const s = server(); const c = fakeCaches();
  await load(s, c);
  s.downloads.length = 0;
  s.hashes.people = 'e'.repeat(16);
  const data = await load(s, c);
  assert.deepEqual(s.downloads, ['people']);
  assert.equal(data.people[0].hash, 'e'.repeat(16));
  assert.equal(saved(c).length, 4);
  assert.ok(!saved(c).some((k) => k.includes(H.people)));
});

test('a different account never sees the first account\'s copy, and that copy is removed', async () => {
  const s = server(); const c = fakeCaches();
  await load(s, c, 'u1');
  s.downloads.length = 0;
  await load(s, c, 'u2');
  assert.equal(s.downloads.length, 4);
  assert.ok(!saved(c).some((k) => k.includes('u1')));
});

test('a blocked or signed-out user gets nothing and the phone is wiped', async () => {
  for (const code of [401, 403]) {
    const s = server(); const c = fakeCaches();
    await load(s, c);
    s.status = code;
    assert.equal(await load(s, c), null);
    assert.equal(saved(c).length, 0);
  }
});

test('any other failure returns null so the old route is used, and keeps good copies', async () => {
  const s = server(); const c = fakeCaches();
  await load(s, c);
  s.status = 503;
  assert.equal(await load(s, c), null);
  assert.equal(saved(c).length, 4);
  const broken = server({ fail: 'graph' });
  assert.equal(await load(broken, fakeCaches()), null, 'all or nothing: never a mix of versions');
  assert.equal(await loadData({ names: NAMES, uid: 'u1', token: 't', api: 'https://site.test/api', fetcher: async () => { throw new Error('offline'); }, storage: fakeCaches() }), null);
});

test('a file missing from the list, or a damaged saved copy, is downloaded again', async () => {
  const s = server(); const c = fakeCaches();
  await load(s, c);
  for (const m of c.all.values()) for (const k of m.keys()) if (k.includes(H.photos)) m.set(k, new Response('{broken'));
  delete s.hashes.graph;
  s.downloads.length = 0;
  assert.ok(await load(s, c));
  assert.deepEqual([...s.downloads].sort(), ['graph', 'photos']);
});

test('a site without version labels still loads, and nothing is saved', async () => {
  const c = fakeCaches();
  assert.ok(await load(server({ labelled: false }), c));
  assert.equal(saved(c).length, 0);
});

test('signing out while a download runs leaves nothing behind', async () => {
  const s = server(); const c = fakeCaches();
  const inner = s.fetcher;
  s.fetcher = async (...a) => { const r = await inner(...a); await clearSavedData(c); return r; };
  assert.equal(await load(s, c), null);
  assert.equal(saved(c).length, 0);
});

test('works without saved storage (private window) and when saving fails', async () => {
  assert.ok(await load(server(), undefined));
  const full = fakeCaches();
  const open = full.open;
  full.open = async (n) => ({ ...(await open(n)), put: async () => { throw new Error('QuotaExceededError'); } });
  assert.ok(await load(server(), full));
});

test('signing out clears everything this module saved and nothing else', async () => {
  const c = fakeCaches();
  await (await c.open('someone-else')).put('https://x.test/1', new Response('1'));
  await load(server(), c);
  await clearSavedData(c);
  assert.deepEqual([...c.all.keys()].filter((k) => c.all.get(k).size), ['someone-else']);
  await clearSavedData(undefined);
});
