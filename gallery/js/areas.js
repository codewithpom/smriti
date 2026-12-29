// Indian area lookup for Near You: PIN code to area names and coordinates.
// Data: js/areas/<first two PIN digits>.json, built by gallery/pipeline/build_areas.py
// from the India Post PIN directory (GODL-India), OpenStreetMap (ODbL; the files are offered under ODbL)
// and GeoNames (CC BY 4.0). Files are fetched on demand and cached in memory once loaded.

const PIN = /^[1-9]\d{5}$/;
const WEST_BENGAL = ['70', '71', '72', '73', '74'];
const cache = new Map(); // two-digit prefix -> {pin: rows}; only successful loads are kept

async function loadPrefix(prefix) {
  if (cache.has(prefix)) return cache.get(prefix);
  const res = await fetch(new URL(`./areas/${prefix}.json`, import.meta.url));
  if (res.status === 404) return {};
  if (!res.ok) throw new Error(`areas ${prefix} failed: ${res.status}`);
  const data = await res.json();
  cache.set(prefix, data);
  return data;
}

const shape = (pin, [area, district, lat, lon]) => ({ area, district, pin, lat, lon });

export async function areasForPin(pin) {
  const p = typeof pin === 'number' ? String(pin) : pin;
  if (typeof p !== 'string' || !PIN.test(p)) return [];
  const data = await loadPrefix(p.slice(0, 2));
  if (!Object.hasOwn(data, p)) return [];
  return data[p].map((row) => shape(p, row));
}

export async function findAreas(text) {
  const q = String(text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!q) return [];
  const datas = await Promise.all(WEST_BENGAL.map(loadPrefix));
  const starts = [];
  const inside = [];
  const seen = new Set();
  for (const data of datas) {
    for (const p of Object.keys(data)) {
      for (const row of data[p]) {
        const name = row[0].toLowerCase();
        if (!name.includes(q)) continue;
        const key = `${row[0]}\u0000${row[1]}`;
        if (seen.has(key)) continue;
        seen.add(key);
        (name.startsWith(q) ? starts : inside).push(shape(p, row));
      }
    }
  }
  return [...starts, ...inside].slice(0, 8);
}
