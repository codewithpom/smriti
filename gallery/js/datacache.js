// Keeps the gallery data on this device and downloads only what changed, straight from storage.
// No imports, so the tests can load it in Node.
const CACHE = 'smriti-data-v1';
const BASE = 'https://smriti.invalid/data/'; // only a key inside the cache, never requested
const HASH = /^[0-9a-f]{16}$/;

// Goes up on every wipe, so a download that was still running cannot save the data again afterwards.
let wipes = 0;

export async function clearSavedData(storage = globalThis.caches) {
  wipes += 1;
  try { await storage?.delete(CACHE); } catch { /* nothing was saved, or storage is unavailable */ }
}

// Every cache call may fail (private window, full disk), and none of that may stop the gallery loading.
async function quietly(action) {
  try { return await action(); } catch { return undefined; }
}

// Returns {name: data} for every name, or null for "use the old route". All or nothing, so versions never mix.
export async function loadDirect({ names, uid, token, api, fetcher = fetch, storage = globalThis.caches }) {
  try {
    const started = wipes;
    const cache = await quietly(() => storage.open(CACHE));
    const mine = `${BASE}${encodeURIComponent(uid)}/`;
    const entry = (name, hash) => `${mine}${name}/${hash}`;
    const savedUrls = async () => (await quietly(async () => (await cache.keys()).map((request) => request.url))) ?? [];

    const have = new Map();
    for (const url of await savedUrls()) {
      if (!url.startsWith(mine)) continue;
      const [name, hash] = url.slice(mine.length).split('/');
      if (names.includes(name) && HASH.test(hash)) have.set(name, hash);
    }
    const query = [...have].map(([name, hash]) => `${name}:${hash}`).join(',');

    // Asked on every visit, even with everything saved: this is where approval is checked.
    const response = await fetcher(`${api}/links?have=${query}`, {
      headers: { authorization: `Bearer ${token}` }, cache: 'no-store', signal: AbortSignal.timeout(8000),
    });
    if (response.status === 401 || response.status === 403) {
      await clearSavedData(storage);
      return null;
    }
    if (!response.ok) return null;
    const { ok, files } = await response.json();
    if (!ok || !names.every((name) => HASH.test(files?.[name]?.hash))) return null;

    const read = async (name) => {
      const { hash, url } = files[name];
      const key = entry(name, hash);
      if (!url) {
        const saved = await cache.match(key);
        if (!saved) throw new Error('not_saved');
        try {
          return await saved.json();
        } catch (error) {
          await quietly(() => cache.delete(key));
          throw error;
        }
      }
      // The link is its own permission: the login token stays with our own site.
      const download = await fetcher(url, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(20000) });
      if (!download.ok) throw new Error('download_failed');
      const text = await download.text();
      const data = JSON.parse(text);
      if (started === wipes) await quietly(() => cache.put(key, new Response(text, { headers: { 'content-type': 'application/json' } })));
      return data;
    };
    const result = Object.fromEntries(await Promise.all(names.map(async (name) => [name, await read(name)])));
    if (started !== wipes) return null;

    // Drop other accounts' copies and older versions.
    const wanted = new Set(names.map((name) => entry(name, files[name].hash)));
    for (const url of await savedUrls()) {
      if (!wanted.has(url)) await quietly(() => cache.delete(url));
    }
    return result;
  } catch {
    return null;
  }
}
