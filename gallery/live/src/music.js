// Listen together, used by the Hub. Contract: ../CONTRACT.md
// Only the queue and the position are kept here; every browser plays the video in YouTube's own player.
// Who is listening lives in the socket attachment, the queue and the search cache in SQLite.
const API = 'https://www.googleapis.com/youtube/v3/';
const TIMEOUT_MS = 8000;
const MAX_QUEUE = 30;
const MAX_QUERY = 100;
const MAX_URL = 500;
const SEARCH_COUNT = 6;
const ADD_COUNT = 40;
const SEARCH_MS = 60 * 1000;
const CACHE_MS = 7 * 24 * 60 * 60 * 1000;
const END_SLACK = 5; // seconds
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);
const CLIENT_MESSAGES = new Set(['music.time', 'music.join', 'music.leave', 'music.search', 'music.add', 'music.play', 'music.pause', 'music.seek', 'music.skip', 'music.remove', 'music.ended', 'music.blocked', 'music.clear']);
// What a chat mute stops.
const CONTROLS = new Set(['music.search', 'music.add', 'music.play', 'music.pause', 'music.seek', 'music.skip', 'music.remove', 'music.clear']);
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS music_state (id INTEGER PRIMARY KEY, data TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS music_cache (q TEXT PRIMARY KEY, data TEXT NOT NULL, at INTEGER NOT NULL)',
];

// An error code that may be told to the browser.
class Refused extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

// The video id in a YouTube link, or null.
export function videoId(link) {
  if (typeof link !== 'string' || link.length > MAX_URL) return null;
  const text = link.trim();
  let url;
  try {
    url = new URL(text.includes('://') ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  let id = null;
  if (url.hostname === 'youtu.be') id = url.pathname.split('/')[1];
  else if (HOSTS.has(url.hostname)) {
    if (url.pathname === '/watch') id = url.searchParams.get('v');
    else id = /^\/shorts\/([^/]+)\/?$/.exec(url.pathname)?.[1];
  }
  return VIDEO_ID.test(id ?? '') ? id : null;
}

// Seconds in an ISO 8601 duration such as PT1H2M3S.
function seconds(value) {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value ?? '');
  if (!match) return 0;
  const [, d = 0, h = 0, m = 0, s = 0] = match;
  return ((Number(d) * 24 + Number(h)) * 60 + Number(m)) * 60 + Number(s);
}

// The track for a videos.list item, or null when it cannot be played here.
function asTrack(item) {
  const { id, snippet, contentDetails, status } = item ?? {};
  const duration = seconds(contentDetails?.duration);
  const region = contentDetails?.regionRestriction;
  if (!VIDEO_ID.test(id ?? '') || !duration || !snippet) return null;
  if (status?.embeddable !== true || status.privacyStatus !== 'public') return null;
  if (snippet.liveBroadcastContent && snippet.liveBroadcastContent !== 'none') return null;
  if (region?.blocked?.includes('IN') || (region?.allowed && !region.allowed.includes('IN'))) return null;
  return { id, title: snippet.title, channel: snippet.channelTitle, duration, thumb: (snippet.thumbnails?.medium ?? snippet.thumbnails?.default)?.url ?? '' };
}

const position = (state, now) => state.pos + (state.playing ? (now - state.at) / 1000 : 0);

function playNext(state, at) {
  const item = state.queue.shift();
  if (item) {
    const { key, ...track } = item;
    state.current = track;
  } else state.current = null;
  Object.assign(state, { pos: 0, at, playing: Boolean(item), blocked: [] });
}

// Moves past every video that has ended since the state was saved. True when something changed.
function advance(state, now) {
  let changed = false;
  while (state.current && state.playing && position(state, now) >= state.current.duration) {
    playNext(state, state.at + (state.current.duration - state.pos) * 1000);
    changed = true;
  }
  return changed;
}

export function createMusicRoom({ env, sql, sockets, send, isMuted }) {
  for (const statement of SCHEMA) sql(statement);
  const searched = new Map(); // uid -> recent search times, in memory only
  const added = new Map();
  const on = () => Boolean(env.YOUTUBE_API_KEY);
  const listening = () => sockets().filter(({ user }) => user.listening);
  const count = () => new Set(listening().map(({ user }) => user.uid)).size;

  function load() {
    const [row] = sql('SELECT data FROM music_state WHERE id = 1');
    return row ? JSON.parse(row.data) : { current: null, at: 0, pos: 0, playing: false, queue: [], blocked: [], seq: 0 };
  }

  function save(state) {
    sql('INSERT INTO music_state (id, data) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data', JSON.stringify(state));
  }

  function broadcast(state) {
    const { current, at, pos, playing, queue } = state;
    const value = { t: 'music', listeners: count(), current, at, pos, playing, queue };
    for (const { ws } of listening()) send(ws, value);
  }

  // Brings the state up to date, applies `change` (true when it changed something) and tells the listeners.
  function update(change = () => false) {
    const now = Date.now();
    const state = load();
    const moved = advance(state, now);
    if (!change(state, now) && !moved) return;
    advance(state, now);
    save(state);
    broadcast(state);
  }

  // The key goes in a header, so it is never part of a URL. Only a status and a plain reason are logged.
  async function api(path, params) {
    const url = `${API}${path}?${new URLSearchParams(params)}`;
    const init = { headers: { 'x-goog-api-key': env.YOUTUBE_API_KEY }, signal: AbortSignal.timeout(TIMEOUT_MS) };
    let response;
    try {
      response = await (env.fetch ? env.fetch(url, init) : fetch(url, init));
    } catch {
      console.warn('music: youtube', 0, 'network');
      throw new Refused('busy');
    }
    const data = await response.json().catch(() => null);
    if (response.ok && Array.isArray(data?.items)) return data.items;
    const reason = data?.error?.errors?.[0]?.reason;
    console.warn('music: youtube', response.status, /^\w{1,64}$/.test(reason ?? '') ? reason : '');
    throw new Refused(reason === 'quotaExceeded' || reason === 'dailyLimitExceeded' ? 'no_quota' : 'busy');
  }

  // The playable tracks among these ids, in the order asked.
  async function details(ids) {
    if (!ids.length) return [];
    const items = await api('videos', { part: 'snippet,contentDetails,status', id: ids.join(',') });
    return ids.map((id) => asTrack(items.find((item) => item.id === id))).filter(Boolean);
  }

  async function search(ws, user, { q }) {
    const query = typeof q === 'string' ? q.trim().toLowerCase() : '';
    if (!query || q.length > MAX_QUERY) return 'bad_message';
    const now = Date.now();
    const recent = (searched.get(user.uid) ?? []).filter((at) => at > now - SEARCH_MS);
    if (recent.length >= SEARCH_COUNT) return 'rate_limited';
    searched.set(user.uid, [...recent, now]);
    const [row] = sql('SELECT data FROM music_cache WHERE q = ? AND at > ?', query, now - CACHE_MS);
    let results = row && JSON.parse(row.data);
    if (!results) {
      const found = await api('search', { part: 'snippet', type: 'video', videoEmbeddable: 'true', videoSyndicated: 'true', videoCategoryId: '10', safeSearch: 'none', regionCode: 'IN', maxResults: '15', q: query });
      results = await details(found.map((item) => item.id?.videoId).filter((id) => VIDEO_ID.test(id ?? '')));
      sql('DELETE FROM music_cache WHERE at <= ?', now - CACHE_MS);
      sql('INSERT INTO music_cache (q, data, at) VALUES (?, ?, ?) ON CONFLICT (q) DO UPDATE SET data = excluded.data, at = excluded.at', query, JSON.stringify(results), Date.now());
    }
    send(ws, { t: 'music.results', q, results });
  }

  async function add(user, input) {
    if (typeof input.id !== 'string' && typeof input.url !== 'string') return 'bad_message';
    const id = typeof input.id === 'string' ? (VIDEO_ID.test(input.id) ? input.id : null) : videoId(input.url);
    if (!id) return 'not_playable';
    // Each add costs a video lookup, so it has its own limit.
    const now = Date.now();
    const recent = (added.get(user.uid) ?? []).filter((at) => at > now - SEARCH_MS);
    if (recent.length >= ADD_COUNT) return 'rate_limited';
    added.set(user.uid, [...recent, now]);
    update();
    if (load().queue.length >= MAX_QUEUE) return 'queue_full';
    const [track] = await details([id]);
    if (!track) return 'not_playable';
    let code;
    // The state is read again: others may have added while YouTube was answering.
    update((state, now) => {
      if (state.queue.length >= MAX_QUEUE) {
        code = 'queue_full';
        return false;
      }
      state.queue.push({ ...track, by: user.pid || user.label, key: ++state.seq });
      if (!state.current) playNext(state, now);
      return true;
    });
    return code;
  }

  function control(user, input) {
    const { t, id, pos, key } = input;
    if ((t === 'music.skip' || t === 'music.ended' || t === 'music.blocked') && typeof id !== 'string') return 'bad_message';
    if (t === 'music.seek' && !Number.isFinite(pos)) return 'bad_message';
    if (t === 'music.remove' && !Number.isInteger(key)) return 'bad_message';
    update((state, now) => {
      if (t === 'music.clear') {
        state.queue = [];
        playNext(state, now);
        return true;
      }
      if (t === 'music.remove') {
        const length = state.queue.length;
        state.queue = state.queue.filter((item) => item.key !== key);
        return state.queue.length !== length;
      }
      const { current } = state;
      if (!current) return false;
      if (t === 'music.play' || t === 'music.pause') {
        const playing = t === 'music.play';
        if (state.playing === playing) return false;
        Object.assign(state, { pos: position(state, now), at: now, playing });
        return true;
      }
      if (t === 'music.seek') {
        Object.assign(state, { pos: Math.min(Math.max(pos, 0), current.duration), at: now });
        return true;
      }
      if (current.id !== id) return false;
      if (t === 'music.ended' && position(state, now) < current.duration - END_SLACK) return false;
      if (t === 'music.blocked') {
        if (state.blocked.includes(user.uid)) return false;
        state.blocked.push(user.uid);
        const here = new Set(listening().map((member) => member.user.uid));
        // Saved either way; skipped once half of those listening could not play it.
        if (state.blocked.filter((uid) => here.has(uid)).length * 2 < here.size) return true;
      }
      playNext(state, now);
      return true;
    });
    return undefined;
  }

  function setListening(ws, value) {
    ws.serializeAttachment({ ...ws.deserializeAttachment(), listening: value });
  }

  // Tells the listeners the new count, and the newcomer the state.
  function announce() {
    const state = load();
    if (advance(state, Date.now())) save(state);
    broadcast(state);
  }

  async function run(ws, user, input) {
    const { t } = input;
    if (!on()) return 'music_off';
    if (t === 'music.time') {
      if (!Number.isFinite(input.t0)) return 'bad_message';
      send(ws, { t, t0: input.t0, at: Date.now() });
      return undefined;
    }
    const joined = Boolean(ws.deserializeAttachment().listening);
    if (t === 'music.join') {
      setListening(ws, true);
      return announce();
    }
    if (t === 'music.leave') {
      if (!joined) return undefined;
      setListening(ws, false);
      return announce();
    }
    if (!joined) return 'not_listening';
    if (t === 'music.clear' && !user.admin) return 'not_admin';
    if (isMuted(user.uid)) {
      if (CONTROLS.has(t)) return 'muted';
      // A muted person's player report does not skip the video for others.
      if (t === 'music.blocked') return undefined;
    }
    try {
      if (t === 'music.search') return await search(ws, user, input);
      if (t === 'music.add') return await add(user, input);
    } catch (error) {
      if (error instanceof Refused) return error.code;
      throw error;
    }
    return control(user, input);
  }

  return {
    owns: (t) => CLIENT_MESSAGES.has(t),
    // Resolves to an error code, or nothing when the message was accepted.
    handle: run,
    // For a socket that closed and is already marked gone.
    left(ws) {
      if (on() && ws.deserializeAttachment()?.listening) announce();
    },
    hello: () => ({ on: on(), listeners: on() ? count() : 0 }),
  };
}
