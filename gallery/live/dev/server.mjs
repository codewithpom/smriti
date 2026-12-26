// Local try-out of the whole site with the real Hub and Table, fabricated demo data and pretend logins.
//   node gallery/live/dev/server.mjs [port]      then open http://localhost:8790/?as=ua#/games
// ?as= takes ua ub uc ud ue uf ug uh (students) or adm (an admin). Each browser tab keeps its own login.
// Set FAKE_SFU=1 to switch the pretend voice server on (signalling only, no sound).
// Set the four voice secrets of the Worker (SFU_APP_ID and so on) in the environment to try real voice.
// Set YOUTUBE_API_KEY to try Listen together for real, or FAKE_YOUTUBE=1 for a pretend search over a few videos.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { world } from '../tests/runtime.mjs';
import { fakeCloudflare, VOICE_ENV } from '../tests/fake-cloudflare.mjs';
import { fakeYouTube, YOUTUBE_ENV } from '../tests/fake-youtube.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PORT = Number(process.argv[2]) || 8790;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
};
// Real photos and names may lie in gallery/img and gallery/data on this computer. They are never served here.
const PUBLIC = /^\/(index\.html|manifest\.webmanifest|js\/|css\/|icons\/)/;

const people = JSON.parse(await readFile(`${ROOT}demo/data/people.json`, 'utf8'));
const students = (Array.isArray(people) ? people : people.people).filter((person) => /^S\d+$/.test(person.id));
const USERS = Object.fromEntries(['ua', 'ub', 'uc', 'ud', 'ue', 'uf', 'ug', 'uh'].map((uid, i) => [uid, { uid, pid: students[i]?.id ?? `S${1001 + i}` }]));
USERS.adm = { uid: 'adm', pid: '', label: 'boss', admin: true };

const { SFU_APP_ID, SFU_APP_SECRET, TURN_KEY_ID, TURN_KEY_TOKEN } = process.env;
const realVoice = { SFU_APP_ID, SFU_APP_SECRET, TURN_KEY_ID, TURN_KEY_TOKEN };
const env = { ...(process.env.FAKE_SFU ? VOICE_ENV : SFU_APP_ID ? realVoice : {}) };
const { YOUTUBE_API_KEY, FAKE_YOUTUBE } = process.env;
if (YOUTUBE_API_KEY) env.YOUTUBE_API_KEY = YOUTUBE_API_KEY;
else if (FAKE_YOUTUBE === '1') Object.assign(env, YOUTUBE_ENV);
// Each pretend service answers only for its own host; everything else goes out as usual.
const fakes = {};
if (process.env.FAKE_SFU) fakes['rtc.live.cloudflare.com'] = fakeCloudflare().fetch;
if (!YOUTUBE_API_KEY && FAKE_YOUTUBE === '1') fakes['www.googleapis.com'] = fakeYouTube().fetch;
env.fetch = (url, init) => (fakes[new URL(url).host] ?? fetch)(url, init);
const w = await world(env);
const sockets = new Map(); // id -> {conn, res, sent}
let nextSocket = 1;

// The Table and Hub ask for alarms; the fake runtime only notes the time.
setInterval(async () => {
  for (const item of w.objects()) {
    if (item.ctxForTest.alarm && item.ctxForTest.alarm <= Date.now()) {
      item.ctxForTest.alarm = null;
      await item.alarm?.();
    }
  }
}, 250);

const AUTH = `
const params = new URLSearchParams(location.search);
const uid = params.get('as') || sessionStorage.getItem('as') || 'ua';
sessionStorage.setItem('as', uid);
const users = ${JSON.stringify(USERS)};
const user = users[uid] || users.ua;
const profile = { uid, email: uid + '@example.test', regno: user.pid.replace('S', ''), status: 'approved', name: uid };
export const onUser = (cb) => { queueMicrotask(() => cb(profile)); return () => {}; };
export const signIn = async () => {};
export const signOut = async () => {};
export const currentUid = () => uid;
export const getToken = async () => uid;
export const currentProfile = async () => profile;
export const fetchMe = async () => ({ ok: true, state: 'ok', admin: !!user.admin, status: 'approved', ...profile });
export const isAdmin = async () => !!user.admin;
`;

// Votes and presence need Firestore, which the pretend login does not have.
const VOTES = async () => {
  const source = await readFile(`${ROOT}js/votes.js`, 'utf8');
  const names = [...source.matchAll(/^export (?:async )?(?:function|const|let) (\w+)/gm)].map((match) => match[1]);
  return names.map((name) => `export const ${name} = ${/^watch/.test(name) ? '() => () => {}' : 'async () => ({})'};`).join('\n');
};

// Replaces WebSocket in the page: messages go up by POST and come down as server-sent events.
const SHIM = `<script>
window.WebSocket = class {
  static OPEN = 1;
  readyState = 0;
  constructor(url, protocols) {
    const path = new URL(url).pathname;
    this.stream = new EventSource('/dev/socket?path=' + encodeURIComponent(path) + '&as=' + encodeURIComponent(protocols[1]));
    this.stream.addEventListener('ready', (event) => { this.id = event.data; this.readyState = 1; this.onopen?.({}); });
    this.stream.addEventListener('gone', (event) => { this.shut(Number(event.data)); });
    this.stream.onmessage = (event) => this.onmessage?.({ data: event.data });
    this.stream.onerror = () => this.shut(1006);
    this.queue = Promise.resolve();
  }
  shut(code) { if (this.readyState === 3) return; this.readyState = 3; this.stream.close(); this.onclose?.({ code }); }
  send(data) { this.queue = this.queue.then(() => fetch('/dev/send?id=' + this.id, { method: 'POST', body: data })).catch(() => {}); }
  close(code) { this.shut(code ?? 1000); }
};
</script>`;

async function openSocket(url, req, res) {
  const user = USERS[url.searchParams.get('as')];
  const path = url.searchParams.get('path');
  const table = /^\/api\/live\/table\/([a-z0-9]{10})$/.exec(path)?.[1];
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
  const conn = user && (path === '/api/live/hub' || table) ? await w.join(table ? w.table(table) : w.hub(), user) : null;
  if (!conn?.ws) {
    res.end('event: gone\ndata: 1006\n\n');
    return;
  }
  const id = String(nextSocket++);
  sockets.set(id, conn);
  const write = (value) => res.write(`data: ${JSON.stringify(value)}\n\n`);
  res.write(`event: ready\ndata: ${id}\n\n`);
  conn.ws.sent.forEach(write);
  conn.ws.sent = { push: write, filter: () => [], at: () => undefined };
  const { ws } = conn;
  const close = ws.close.bind(ws);
  ws.close = (code, reason) => {
    close(code, reason);
    res.end(`event: gone\ndata: ${code ?? 1000}\n\n`);
  };
  if (ws.closed) res.end(`event: gone\ndata: ${ws.closed.code}\n\n`);
  req.on('close', async () => {
    sockets.delete(id);
    if (!ws.closed) await w.drop(conn);
  });
}

async function body(req) {
  const parts = [];
  for await (const part of req) parts.push(part);
  return Buffer.concat(parts).toString('utf8');
}

function text(res, value, type, status = 200) {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(value);
}

async function file(res, path) {
  const full = resolve(ROOT, `.${normalize(path)}`);
  if (!full.startsWith(resolve(ROOT) + sep)) throw new Error('outside');
  text(res, await readFile(full), TYPES[extname(full)] ?? 'application/octet-stream');
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const path = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  try {
    if (path === '/dev/socket') return await openSocket(url, req, res);
    if (path === '/dev/send') {
      const conn = sockets.get(url.searchParams.get('id'));
      const message = await body(req);
      if (message !== 'ping') await conn?.say(message);
      return text(res, 'ok', 'text/plain');
    }
    if (path === '/js/auth.js') return text(res, AUTH, TYPES['.js']);
    if (path === '/js/votes.js') return text(res, await VOTES(), TYPES['.js']);
    if (path === '/index.html') return text(res, (await readFile(`${ROOT}index.html`, 'utf8')).replace('<head>', `<head>${SHIM}`), TYPES['.html']);
    if (path === '/api/versions') return text(res, '{"ok":true,"files":{}}', TYPES['.json']);
    const data = /^\/api\/data\/([a-z]+)$/.exec(path);
    if (data) return await file(res, `/demo/data/${data[1]}.json`);
    const image = /^\/(?:img|avatars)\/(.+)$/.exec(path);
    if (image) return await file(res, `/demo/img/${image[1]}`);
    if (PUBLIC.test(path)) return await file(res, path);
    return text(res, '{"ok":false}', TYPES['.json'], 404);
  } catch {
    if (!res.headersSent) text(res, '{"ok":false}', TYPES['.json'], 404);
    else res.end();
  }
}).listen(PORT, '127.0.0.1', () => console.log(`http://localhost:${PORT}/?as=ua#/games`));
