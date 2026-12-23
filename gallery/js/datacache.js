// Keeps the gallery data on this device and downloads only what changed.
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

// Returns {name: data} for every name, or null for "load without saved copies". The server checks approval on
// every visit: with the version list when copies are saved, otherwise with the downloads themselves.
export async function loadData({ names, uid, token, api, fetcher = fetch, storage = globalThis.caches }) {
  try {
    const started = wipes;
    const cache = await quietly(() => storage.open(CACHE));
    const mine = `${BASE}${encodeURIComponent(uid)}/`;
    const savedUrls = async () => (await quietly(async () => (await cache.keys()).map((request) => request.url))) ?? [];
    const ask = async (path, timeout) => {
      const response = await fetcher(`${api}/${path}`, {
        headers: { authorization: `Bearer ${token}` }, cache: 'no-store', signal: AbortSignal.timeout(timeout),
      });
      if (response.status === 401 || response.status === 403) await clearSavedData(storage);
      if (!response.ok) throw new Error('refused');
      return response;
    };

    const saved = new Set((await savedUrls()).filter((url) => url.startsWith(mine)));
    const current = saved.size ? (await (await ask('versions', 8000)).json()).files : {};
    const kept = new Set();

    const read = async (name) => {
      const key = `${mine}${name}/${current[name]}`;
      if (saved.has(key)) {
        try {
          const data = await (await cache.match(key)).json();
          kept.add(key);
          return data;
        } catch { await quietly(() => cache.delete(key)); /* damaged: download it again */ }
      }
      const response = await ask(`data/${name}`, 30000);
      const text = await response.text();
      const data = JSON.parse(text);
      const version = response.headers.get('x-data-version') ?? '';
      if (HASH.test(version) && started === wipes) {
        const fresh = `${mine}${name}/${version}`;
        await quietly(() => cache.put(fresh, new Response(text, { headers: { 'content-type': 'application/json' } })));
        kept.add(fresh);
      }
      return data;
    };
    const result = Object.fromEntries(await Promise.all(names.map(async (name) => [name, await read(name)])));
    if (started !== wipes) {
      await quietly(() => storage.delete(CACHE)); // a save may have crossed with the wipe
      return null;
    }

    // Drop other accounts' copies and older versions.
    for (const url of await savedUrls()) {
      if (!kept.has(url)) await quietly(() => cache.delete(url));
    }
    return result;
  } catch {
    return null;
  }
}
