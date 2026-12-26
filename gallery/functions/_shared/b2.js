// Backblaze B2 through its S3-compatible API, with the same R2-shaped calls as the other stores.
// The application key stays in Pages secrets.
const encoder = new TextEncoder();
const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (data) => hex(await crypto.subtle.digest('SHA-256', data));

async function hmac(key, data) {
  const imported = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', imported, encoder.encode(data));
}

// AWS URI encoding: everything except A-Z a-z 0-9 - . _ ~
const encode = (value) => encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** AWS Signature Version 4. Returns the headers to send (without host, which fetch adds). */
export async function signV4({ method, url, headers = {}, payload = new Uint8Array(), keyId, secret, region, now }) {
  const stamp = new Date(now).toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = stamp.slice(0, 8);
  const all = { ...headers, host: url.host, 'x-amz-content-sha256': await sha256(payload), 'x-amz-date': stamp };
  const names = Object.keys(all).map((n) => n.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(all).map(([n, v]) => [n.toLowerCase(), String(v).trim()]));
  const query = [...url.searchParams].map(([k, v]) => `${encode(k)}=${encode(v)}`).sort().join('&');
  const signed = names.join(';');
  const canonical = [method, url.pathname, query, names.map((n) => `${n}:${lower[n]}\n`).join(''), signed,
    lower['x-amz-content-sha256']].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, await sha256(encoder.encode(canonical))].join('\n');
  let key = encoder.encode(`AWS4${secret}`);
  for (const part of [day, region, 's3', 'aws4_request']) key = await hmac(key, part);
  const signature = hex(await hmac(key, toSign));
  const { host, ...sent } = lower;
  return { ...sent, authorization: `AWS4-HMAC-SHA256 Credential=${keyId}/${scope},SignedHeaders=${signed},Signature=${signature}` };
}

function settings(env) {
  const { B2_ENDPOINT: endpoint, B2_BUCKET: bucket, B2_KEY_ID: keyId, B2_APPLICATION_KEY: secret } = env;
  const region = /^s3\.([a-z0-9-]+)\.backblazeb2\.com$/.exec(endpoint ?? '')?.[1];
  if (!region || !/^[a-zA-Z0-9-]{6,63}$/.test(bucket ?? '') || !keyId || !secret) throw new Error('b2_storage_not_configured');
  return { endpoint, bucket, keyId, secret, region };
}

const unescapeXml = (text) => text.replace(/&(lt|gt|quot|apos|amp);/g, (_, n) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[n]);
const tag = (xml, name) => {
  const found = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return found ? unescapeXml(found[1]) : undefined;
};

export function b2Storage(env, { fetcher = fetch, now = Date.now } = {}) {
  const config = settings(env);
  const base = `https://${config.endpoint}/${config.bucket}`;
  const objectUrl = (key) => new URL(`${base}/${key.split('/').map(encode).join('/')}`);

  async function send(method, url, { body, headers } = {}) {
    const signed = await signV4({ ...config, method, url, headers, payload: body, now: now() });
    try { return await fetcher(url.toString(), { method, headers: signed, body }); }
    catch { throw new Error('b2_storage_unavailable'); }
  }

  return {
    async get(key) {
      const response = await send('GET', objectUrl(key));
      if (response.status === 404) return null;
      if (!response.ok) throw new Error('b2_storage_unavailable');
      const body = await response.arrayBuffer();
      return { body, httpMetadata: { contentType: response.headers.get('content-type') ?? undefined }, size: body.byteLength };
    },

    async put(key, body, options = {}) {
      const bytes = typeof body === 'string' ? encoder.encode(body) : body;
      const response = await send('PUT', objectUrl(key), {
        body: bytes, headers: { 'content-type': options.httpMetadata?.contentType ?? 'application/octet-stream' } });
      if (!response.ok) throw new Error('b2_storage_unavailable');
    },

    async list({ prefix = '', cursor } = {}) {
      const url = new URL(base);
      url.searchParams.set('list-type', '2');
      if (prefix) url.searchParams.set('prefix', prefix);
      if (cursor) url.searchParams.set('continuation-token', cursor);
      const response = await send('GET', url);
      if (!response.ok) throw new Error('b2_storage_unavailable');
      const xml = await response.text();
      const objects = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)]
        .map(([, item]) => ({ key: tag(item, 'Key'), size: Number(tag(item, 'Size')) || 0 }));
      const next = tag(xml, 'NextContinuationToken');
      return { objects, truncated: tag(xml, 'IsTruncated') === 'true' && !!next, cursor: next };
    },

    async delete(key) {
      const response = await send('DELETE', objectUrl(key));
      if (!response.ok && response.status !== 404) throw new Error('b2_storage_unavailable');
    },
  };
}
