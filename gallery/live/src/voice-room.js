// The voice server shared by tables and the common room. Contract: ../CONTRACT.md
// Each person sends one track to Cloudflare Realtime and pulls the others. Membership lives in the socket attachment.
const SFU_BASE = 'https://rtc.live.cloudflare.com/v1/apps/';
const TURN_BASE = 'https://rtc.live.cloudflare.com/v1/turn/keys/';
const STUN = [{ urls: ['stun:stun.cloudflare.com:3478'] }];
const TURN_TTL = 6 * 60 * 60; // seconds
const TIMEOUT_MS = 8000;
const MAX_SDP = 65536;
const MAX_PULL = 30;
const MAX_CLOSE = 64;
const MAX_ID = 128;
const MAX_MID = 32;
const CLIENT_MESSAGES = new Set(['voice.join', 'voice.leave', 'voice.mute', 'voice.signal', 'voice.ice', 'voice.publish', 'voice.ready', 'voice.pull', 'voice.answer', 'voice.close']);

const isText = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;
const isList = (value, max, maxLength) => Array.isArray(value) && value.length > 0 && value.length <= max && value.every((item) => isText(item, maxLength));

// An error code that may be told to the browser. Nothing Cloudflare said travels with it.
class Refused extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

// Only a status number and a plain error code are logged: never a body, a URL or a header.
function log(status, errorCode) {
  console.warn('voice: cloudflare', status, /^\w{1,64}$/.test(errorCode ?? '') ? errorCode : '');
}

function failure(status, errorCode) {
  if (status === 425 || status === 429 || status >= 500) return new Refused('busy');
  if (status === 410 || (status >= 400 && errorCode === 'session_error')) return new Refused('gone');
  log(status, errorCode);
  return new Refused('busy');
}

function cleanIceServers(value) {
  return [value].flat().filter(Boolean).flatMap(({ urls, username, credential }) => {
    // Browsers time out on port 53.
    const usable = [urls].flat().filter((url) => typeof url === 'string' && !/:53(\?|$)/.test(url));
    if (!usable.length) return [];
    return [{ urls: usable, ...(username ? { username, credential } : {}) }];
  });
}

export function createVoiceRoom({ env, max, sockets, send, maySpeak = () => true, startMuted }) {
  const configured = () => Boolean(env.SFU_APP_ID && env.SFU_APP_SECRET);
  const queues = new WeakMap(); // ws -> the last SFU task of that socket
  const publishing = new WeakMap(); // ws -> token of the publication being made
  let lastStamp = 0;

  // A time that never repeats: it orders members, tells two memberships apart and numbers publications.
  function stamp() {
    lastStamp = Math.max(Date.now(), lastStamp + 1);
    return lastStamp;
  }

  function inTurn(ws, task) {
    const run = (queues.get(ws) ?? Promise.resolve()).then(task);
    queues.set(ws, run.catch(() => {}));
    return run;
  }

  async function request(url, token, method, body) {
    const init = {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    };
    let response;
    try {
      // fetch is called by its own name: a detached reference can throw "Illegal invocation".
      response = await (env.fetch ? env.fetch(url, init) : fetch(url, init));
    } catch {
      log(0, 'network');
      throw new Refused('busy');
    }
    const data = await response.json().catch(() => null);
    if (!response.ok || data?.errorCode) throw failure(response.status, data?.errorCode);
    if (!data) throw failure(response.status, 'no_json');
    return data;
  }

  const sfu = (method, path, body) => request(`${SFU_BASE}${env.SFU_APP_ID}${path}`, env.SFU_APP_SECRET, method, body);
  const sessionPath = (session, action) => `/sessions/${encodeURIComponent(session)}/${action}`;

  async function newSession() {
    const { sessionId } = await sfu('POST', '/sessions/new');
    if (typeof sessionId !== 'string') throw failure(200, 'no_session');
    return sessionId;
  }

  // Best effort: a track that cannot be closed times out on the SFU by itself.
  async function closeTracks(session, mids) {
    if (!configured() || !mids.length) return;
    try {
      await sfu('PUT', sessionPath(session, 'tracks/close'), { tracks: mids.map((mid) => ({ mid })), force: true });
    } catch {
      // The person is gone either way.
    }
  }

  const closePublication = (pub) => (pub ? closeTracks(pub.session, [pub.n]) : Promise.resolve());

  const members = (closing) => sockets(closing)
    .filter(({ user }) => user.voice)
    .sort((a, b) => a.user.voice.at - b.user.voice.at);

  // The person's membership as it is now; undefined once they left or their socket closed.
  const membership = (ws) => members().find((member) => member.ws === ws)?.user;

  function write(ws, voice) {
    ws.serializeAttachment({ ...ws.deserializeAttachment(), voice });
  }

  const asPeers = (list) => list.map(({ user: { uid, pid, label, voice } }) => ({
    uid, pid, label, muted: voice.muted, ...(voice.live === undefined ? {} : { live: voice.live }),
  }));

  const peers = (closing) => asPeers(members(closing));

  function broadcast(closing) {
    const value = { t: 'voice', peers: peers(closing) };
    for (const { ws } of sockets(closing)) send(ws, value);
  }

  // Takes a socket out of voice without telling anyone; resolves when its track is closed.
  function drop(ws) {
    const voice = ws.deserializeAttachment()?.voice;
    if (!voice) return Promise.resolve();
    write(ws, undefined);
    return closePublication(voice.pub);
  }

  function join(ws, user) {
    // The common room starts muted and has no direct calls, so without the SFU it is off.
    if (startMuted && !configured()) return 'voice_off';
    const all = members();
    const others = all.filter((member) => member.user.uid !== user.uid);
    if (others.length >= max) return 'voice_full';
    const replaced = all.filter((member) => member.user.uid === user.uid && member.ws !== ws);
    const closed = replaced.map((member) => drop(member.ws));
    const current = ws.deserializeAttachment();
    const allowed = maySpeak(current);
    write(ws, current.voice
      ? { ...current.voice, muted: current.voice.muted || !allowed }
      : { muted: Boolean(startMuted) || !allowed, at: stamp() });
    broadcast();
    // A list without its own uid tells a replaced tab to hang up and release the microphone.
    const rest = asPeers(others);
    for (const member of replaced) send(member.ws, { t: 'voice', peers: rest });
    return closed.length ? Promise.all(closed).then(() => undefined) : undefined;
  }

  function leave(ws) {
    if (!ws.deserializeAttachment()?.voice) return undefined;
    const closed = drop(ws);
    broadcast();
    return closed;
  }

  function mute(ws, muted) {
    if (typeof muted !== 'boolean') return 'bad_message';
    const user = ws.deserializeAttachment();
    if (!user.voice) return undefined;
    if (!muted && !maySpeak(user)) return 'voice_muted';
    if (user.voice.muted !== muted) {
      write(ws, { ...user.voice, muted });
      broadcast();
    }
    return undefined;
  }

  // Direct calls, used without the SFU: only the signalling passes through here.
  function signal(ws, { to, data }) {
    const key = data?.description ? 'description' : data?.candidate ? 'candidate' : null;
    if (typeof to !== 'string' || !key || typeof data[key] !== 'object') return 'bad_message';
    const user = membership(ws);
    if (!user || to === user.uid) return undefined;
    const target = members().find((member) => member.user.uid === to);
    if (target) send(target.ws, { t: 'voice.signal', from: user.uid, data: { [key]: data[key] } });
    return undefined;
  }

  async function ice() {
    if (!configured()) return { t: 'voice.ice', sfu: false, iceServers: STUN };
    let iceServers = [];
    if (env.TURN_KEY_ID && env.TURN_KEY_TOKEN) {
      try {
        const data = await request(`${TURN_BASE}${env.TURN_KEY_ID}/credentials/generate-ice-servers`, env.TURN_KEY_TOKEN, 'POST', { ttl: TURN_TTL });
        iceServers = cleanIceServers(data.iceServers);
      } catch {
        // STUN alone connects most people.
      }
    }
    return { t: 'voice.ice', sfu: true, iceServers: iceServers.length ? iceServers : STUN };
  }

  // The caller's membership, or the reason an SFU request is refused.
  function requireMember(ws) {
    const user = membership(ws);
    if (!user) throw new Refused('not_in_voice');
    return user;
  }

  async function publish(ws, { sdp, mid }) {
    const user = requireMember(ws);
    if (!maySpeak(user)) throw new Refused('voice_muted');
    const { at } = user.voice;
    const token = {};
    publishing.set(ws, token);
    // False once they left, rejoined or were silenced while a call was running.
    const stillWanted = () => {
      const now = membership(ws);
      return now?.voice.at === at && publishing.get(ws) === token && maySpeak(now);
    };
    const refusal = () => {
      const now = membership(ws);
      if (!now) return new Refused('not_in_voice');
      return new Refused(maySpeak(now) ? 'gone' : 'voice_muted');
    };
    const session = await newSession();
    if (!stillWanted()) throw refusal();
    const data = await sfu('POST', sessionPath(session, 'tracks/new'), {
      sessionDescription: { type: 'offer', sdp },
      tracks: [{ location: 'local', mid, trackName: 'mic' }],
    });
    const failed = data.tracks?.find((track) => track.errorCode);
    const answer = data.sessionDescription?.sdp;
    if (failed || typeof answer !== 'string') throw failure(200, failed?.errorCode ?? 'no_answer');
    if (!stillWanted()) {
      await closeTracks(session, [mid]);
      throw refusal();
    }
    const { voice } = membership(ws);
    write(ws, { ...voice, live: undefined, pub: { session, n: mid } });
    if (voice.live !== undefined) broadcast();
    await closePublication(voice.pub);
    return { t: 'voice.published', sdp: answer };
  }

  function ready(ws) {
    const user = requireMember(ws);
    if (!maySpeak(user)) throw new Refused('voice_muted');
    if (!user.voice.pub) throw new Refused('gone');
    write(ws, { ...user.voice, live: stamp() });
    broadcast();
    return { t: 'voice.done' };
  }

  // A dead receiving session is forgotten, so the next pull makes a new one.
  async function onReceiver(ws, session, method, action, body) {
    try {
      return await sfu(method, sessionPath(session, action), body);
    } catch (error) {
      const voice = membership(ws)?.voice;
      if (error.code === 'gone' && voice?.sub === session) write(ws, { ...voice, sub: undefined });
      throw error;
    }
  }

  async function pull(ws, { uids, fresh }) {
    const user = requireMember(ws);
    const { at } = user.voice;
    const stillHere = () => membership(ws)?.voice.at === at;
    const speaking = members().filter((member) => member.user.uid !== user.uid && member.user.voice.live !== undefined);
    const wanted = [...new Set(uids)].map((uid) => {
      const source = speaking.find((member) => member.user.uid === uid)?.user.voice;
      return source ? { uid, live: source.live, session: source.pub.session } : { uid };
    });
    const found = wanted.filter((item) => item.session);
    const missing = wanted.filter((item) => !item.session).map(({ uid }) => ({ uid, code: 'not_found' }));
    if (!found.length) return { t: 'voice.offer', sdp: null, tracks: missing };

    let session = fresh ? undefined : user.voice.sub;
    if (!session) {
      session = await newSession();
      if (!stillHere()) throw new Refused('not_in_voice');
      write(ws, { ...membership(ws).voice, sub: session });
    }
    const data = await onReceiver(ws, session, 'POST', 'tracks/new', {
      tracks: found.map((item) => ({ location: 'remote', sessionId: item.session, trackName: 'mic' })),
    });
    const answers = Array.isArray(data.tracks) ? data.tracks : [];
    const tracks = found.map(({ uid, live, session: source }) => {
      const track = answers.find((item) => item.sessionId === source);
      if (track && !track.errorCode && typeof track.mid === 'string') return { uid, live, mid: track.mid };
      return { uid, code: /not_found|session_error/.test(track?.errorCode ?? '') ? 'not_found' : 'busy' };
    });
    const mids = tracks.flatMap((track) => (track.code ? [] : [track.mid]));
    if (!stillHere()) {
      await closeTracks(session, mids);
      throw new Refused('not_in_voice');
    }
    const sdp = mids.length ? data.sessionDescription?.sdp ?? null : null;
    return { t: 'voice.offer', sdp, tracks: [...tracks, ...missing] };
  }

  async function receiver(ws, action, body) {
    const { sub } = requireMember(ws).voice;
    if (!sub) throw new Refused('gone');
    await onReceiver(ws, sub, 'PUT', action, body);
    return { t: 'voice.done' };
  }

  // Sends the outcome of a numbered request. It never rejects.
  async function reply(ws, rid, task) {
    let value;
    try {
      value = await task();
    } catch (error) {
      if (!(error instanceof Refused)) log(0, 'unexpected');
      value = { t: 'voice.error', code: error instanceof Refused ? error.code : 'busy' };
    }
    send(ws, { ...value, rid });
  }

  function numbered(ws, input) {
    const { t, rid } = input;
    if (!Number.isFinite(rid)) return 'bad_message';
    if (t === 'voice.ice') return reply(ws, rid, ice);
    let task;
    let valid = true;
    if (t === 'voice.publish') {
      valid = isText(input.sdp, MAX_SDP) && isText(input.mid, MAX_MID);
      task = () => inTurn(ws, () => publish(ws, input));
    } else if (t === 'voice.ready') {
      task = () => inTurn(ws, () => ready(ws));
    } else if (t === 'voice.pull') {
      valid = isList(input.uids, MAX_PULL, MAX_ID) && typeof input.fresh === 'boolean';
      task = () => inTurn(ws, () => pull(ws, input));
    } else if (t === 'voice.answer') {
      valid = isText(input.sdp, MAX_SDP);
      task = () => inTurn(ws, () => receiver(ws, 'renegotiate', { sessionDescription: { type: 'answer', sdp: input.sdp } }));
    } else {
      valid = isList(input.mids, MAX_CLOSE, MAX_MID);
      task = () => inTurn(ws, () => receiver(ws, 'tracks/close', { tracks: input.mids.map((mid) => ({ mid })), force: true }));
    }
    return reply(ws, rid, async () => {
      if (!configured()) throw new Refused('voice_off');
      if (!valid) throw new Refused('bad_message');
      return task();
    });
  }

  const owns = (t) => CLIENT_MESSAGES.has(t);

  // Returns an error code or nothing, or a promise of that once the SFU calls are done.
  function handle(ws, user, input) {
    switch (input.t) {
      case 'voice.join': return join(ws, user);
      case 'voice.leave': return leave(ws);
      case 'voice.mute': return mute(ws, input.muted);
      case 'voice.signal': return signal(ws, input);
      default: return owns(input.t) ? numbered(ws, input) : 'bad_message';
    }
  }

  // For a socket that closed. Safe to call twice.
  function left(ws) {
    if (!ws.deserializeAttachment()?.voice) return Promise.resolve();
    const closed = drop(ws);
    broadcast(ws);
    return closed;
  }

  function kick(uid) {
    const found = members().filter((member) => member.user.uid === uid);
    if (!found.length) return Promise.resolve();
    const closed = found.map((member) => drop(member.ws));
    for (const { ws } of found) send(ws, { t: 'voice.kicked' });
    broadcast();
    return Promise.all(closed).then(() => undefined);
  }

  // Mutes and drops the track, but leaves them listening.
  function silence(uid) {
    const found = members().filter((member) => member.user.uid === uid);
    if (!found.length) return Promise.resolve();
    const closed = found.map(({ ws, user }) => {
      publishing.delete(ws);
      write(ws, { ...user.voice, muted: true, live: undefined, pub: undefined });
      send(ws, { t: 'voice.silenced' });
      return closePublication(user.voice.pub);
    });
    broadcast();
    return Promise.all(closed).then(() => undefined);
  }

  return { peers, broadcast, handle, left, kick, silence, owns };
}
