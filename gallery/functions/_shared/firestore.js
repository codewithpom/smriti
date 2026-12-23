// Small Firestore REST adapter for Workers, signed with the service account so the server can write what the rules
// keep from students. Same token flow as gcs.js, but its own scope and cache, and no bucket needed.
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FIRESTORE_API = 'https://firestore.googleapis.com/v1';
const FIRESTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';
const TOKEN_LIFETIME_SECONDS = 3600;
const PAGE_SIZE = 300;
const tokenCache = new Map();

const notConfigured = () => new Error('firestore_not_configured');
const unavailable = () => new Error('firestore_unavailable');

const base64url = (bytes) => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
};

function jsonPart(value) {
  return base64url(new TextEncoder().encode(JSON.stringify(value)));
}

function credentials(env) {
  let value;
  try { value = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON ?? ''); } catch { throw notConfigured(); }
  if (!value || typeof value.client_email !== 'string' || !value.client_email.includes('@') ||
      typeof value.private_key !== 'string' || !value.private_key.includes('PRIVATE KEY')) {
    throw notConfigured();
  }
  const project = env.FIREBASE_PROJECT_ID;
  if (typeof project !== 'string' || !/^[a-z0-9][a-z0-9-]{3,62}$/.test(project)) throw notConfigured();
  return { clientEmail: value.client_email, privateKey: value.private_key, project };
}

async function accessToken(creds, fetcher, now) {
  const cached = tokenCache.get(creds.clientEmail);
  if (cached && now < cached.expiresAt) return cached.value;

  let key;
  try {
    const body = creds.privateKey.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, '');
    key = await crypto.subtle.importKey(
      'pkcs8', Uint8Array.from(atob(body), char => char.charCodeAt(0)),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'],
    );
  } catch { throw notConfigured(); }
  const issuedAt = Math.floor(now / 1000);
  const head = jsonPart({ alg: 'RS256', typ: 'JWT' });
  const claims = jsonPart({
    iss: creds.clientEmail,
    scope: FIRESTORE_SCOPE,
    aud: TOKEN_URL,
    iat: issuedAt,
    exp: issuedAt + TOKEN_LIFETIME_SECONDS,
  });
  const unsigned = `${head}.${claims}`;
  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));
  let result;
  try {
    const response = await fetcher(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${unsigned}.${base64url(signature)}`,
      }),
    });
    if (!response.ok) throw unavailable();
    result = await response.json();
  } catch { throw unavailable(); }
  if (typeof result.access_token !== 'string' || !Number.isFinite(Number(result.expires_in))) throw unavailable();
  const expiresIn = Math.max(60, Math.min(Number(result.expires_in), TOKEN_LIFETIME_SECONDS));
  tokenCache.set(creds.clientEmail, { value: result.access_token, expiresAt: now + (expiresIn - 60) * 1000 });
  return result.access_token;
}

function encode(value) {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') return Number.isSafeInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
  return { mapValue: { fields: encodeFields(value) } };
}

function encodeFields(object) {
  return Object.fromEntries(Object.entries(object).map(([name, value]) => [name, encode(value)]));
}

function decode(value) {
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('timestampValue' in value) return new Date(value.timestampValue);
  if ('arrayValue' in value) return (value.arrayValue.values ?? []).map(decode);
  if ('mapValue' in value) return decodeFields(value.mapValue.fields);
  return null;
}

function decodeFields(fields = {}) {
  return Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, decode(value)]));
}

const withId = (document) => ({ id: document.name.split('/').pop(), ...decodeFields(document.fields) });

// Question ids such as fp3:0 are not plain identifiers, so Firestore needs them backtick-quoted in a field path.
const quoteSegment = (segment) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(segment) ? segment : `\`${segment.replace(/\\/g, '\\\\').replace(/`/g, '\\`')}\``);

export function firestoreDb(env, fetcher = fetch) {
  const creds = credentials(env);
  const root = `projects/${creds.project}/databases/(default)/documents`;
  const base = `${FIRESTORE_API}/${root}`;
  const urlFor = (path) => `${base}/${path.split('/').map(encodeURIComponent).join('/')}`;

  async function call(url, body, { missingOk = false } = {}) {
    const token = await accessToken(creds, fetcher, Date.now());
    try {
      const response = await fetcher(url, {
        method: body ? 'POST' : 'GET',
        headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (missingOk && response.status === 404) return null;
      if (!response.ok) throw unavailable();
      return await response.json();
    } catch { throw unavailable(); }
  }

  return {
    async get(path) {
      const document = await call(urlFor(path), null, { missingOk: true });
      return document ? decodeFields(document.fields) : null;
    },

    async getMany(paths) {
      const found = Object.fromEntries(paths.map((path) => [path, null]));
      if (!paths.length) return found;
      const rows = await call(`${base}:batchGet`, { documents: Object.keys(found).map((path) => `${root}/${path}`) });
      for (const row of rows) {
        if (row.found) found[row.found.name.slice(root.length + 1)] = decodeFields(row.found.fields);
      }
      return found;
    },

    async query(collection, field, value) {
      const rows = await call(`${base}:runQuery`, {
        structuredQuery: {
          from: [{ collectionId: collection }],
          where: { fieldFilter: { field: { fieldPath: quoteSegment(field) }, op: 'EQUAL', value: encode(value) } },
        },
      });
      return rows.filter((row) => row.document).map((row) => withId(row.document));
    },

    async list(collection) {
      const documents = [];
      let pageToken;
      do {
        const url = new URL(urlFor(collection));
        url.searchParams.set('pageSize', String(PAGE_SIZE));
        if (pageToken) url.searchParams.set('pageToken', pageToken);
        const page = await call(url.toString());
        documents.push(...(page.documents ?? []).map(withId));
        pageToken = page.nextPageToken;
      } while (pageToken);
      return documents;
    },

    async merge(path, sets, { union = {}, remove = {} } = {}) {
      const data = {};
      for (const [segments, value] of sets) {
        let node = data;
        for (const segment of segments.slice(0, -1)) node = node[segment] ??= {};
        node[segments.at(-1)] = value;
      }
      const transforms = (changes, kind) => Object.entries(changes)
        .filter(([, values]) => values.length)
        .map(([field, values]) => ({ fieldPath: quoteSegment(field), [kind]: { values: values.map(encode) } }));
      const updateTransforms = [...transforms(union, 'appendMissingElements'), ...transforms(remove, 'removeAllFromArray')];
      // The mask limits the write to the listed fields; with no precondition a missing document is created.
      await call(`${base}:commit`, {
        writes: [{
          update: { name: `${root}/${path}`, fields: encodeFields(data) },
          updateMask: { fieldPaths: sets.map(([segments]) => segments.map(quoteSegment).join('.')) },
          ...(updateTransforms.length ? { updateTransforms } : {}),
        }],
      });
    },
  };
}

export function resetFirestoreTokenCache() { tokenCache.clear(); }
