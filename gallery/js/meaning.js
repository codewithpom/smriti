// Search by meaning: compares the vector of the search words with the photo vectors (pipeline/vectors.py).
// No imports, so the tests can load it in Node.
const TIMEOUT_MS = 2500;
const REMEMBERED = 30;

// Returns null for a damaged or unknown file, so search simply stays word-based.
export function decodeVectors(file) {
  try {
    const { version, dims, ids, data } = file;
    if (version !== 1 || !Number.isInteger(dims) || dims < 1 || !Array.isArray(ids) || typeof data !== 'string') return null;
    const raw = atob(data);
    if (raw.length !== ids.length * dims) return null;
    const rows = new Int8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) rows[i] = raw.charCodeAt(i);
    return { dims, ids, rows };
  } catch {
    return null;
  }
}

// Map(photo id -> cosine similarity).
export function scores(decoded, vector) {
  const out = new Map();
  if (!decoded || vector?.length !== decoded.dims) return out;
  const { dims, ids, rows } = decoded;
  const length = Math.hypot(...vector);
  ids.forEach((id, row) => {
    let dot = 0;
    let square = 0;
    for (let i = 0; i < dims; i += 1) {
      const value = rows[row * dims + i];
      dot += value * vector[i];
      square += value * value;
    }
    out.set(id, square && length ? dot / (Math.sqrt(square) * length) : 0);
  });
  return out;
}

export function createMeaning({ api, getToken, fetcher = fetch }) {
  const recent = new Map();
  return {
    // The vector for q, or null on any failure.
    async lookup(q) {
      const words = String(q ?? '').trim();
      if (!words) return null;
      if (recent.has(words)) return recent.get(words);
      try {
        const signal = AbortSignal.timeout(TIMEOUT_MS);
        const response = await fetcher(`${api}/meaning`, {
          method: 'POST',
          headers: { authorization: `Bearer ${await getToken()}`, 'content-type': 'application/json' },
          body: JSON.stringify({ q: words }),
          cache: 'no-store',
          signal,
        });
        if (!response.ok) return null;
        const { vector } = await response.json();
        if (!Array.isArray(vector) || !vector.every(Number.isFinite)) return null;
        if (recent.size >= REMEMBERED) recent.delete(recent.keys().next().value);
        recent.set(words, vector);
        return vector;
      } catch {
        return null;
      }
    },
  };
}
