// A stand-in for the Cloudflare Realtime SFU and TURN HTTP API: enough to check what the Worker asks for.
export const VOICE_ENV = { SFU_APP_ID: 'app1', SFU_APP_SECRET: 'top-secret-sfu', TURN_KEY_ID: 'turn1', TURN_KEY_TOKEN: 'top-secret-turn' };

const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

export function fakeCloudflare() {
  const calls = [];
  const sessions = new Map(); // id -> {tracks: Map mid -> {trackName, from?}, pending}
  const state = { fail: null, calls, sessions };
  let nextSession = 1;
  let nextMid = 0;

  state.fetch = async (url, init = {}) => {
    const { pathname, host } = new URL(url);
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    const authorization = new Headers(init.headers).get('authorization');
    calls.push({ method, path: pathname, body });
    if (host !== 'rtc.live.cloudflare.com') throw new Error(`unexpected host ${host}`);
    const failed = state.fail?.(method, pathname, body);
    if (failed) return json({ errorCode: failed.code ?? 'session_error', errorDescription: 'top-secret-detail' }, failed.status);
    if (pathname === `/v1/turn/keys/${VOICE_ENV.TURN_KEY_ID}/credentials/generate-ice-servers`) {
      if (authorization !== `Bearer ${VOICE_ENV.TURN_KEY_TOKEN}`) return json({}, 401);
      return json({ iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }, { urls: ['turn:turn.cloudflare.com:3478?transport=udp'], username: 'u', credential: 'p' }] }, 201);
    }
    const match = /^\/v1\/apps\/([^/]+)\/sessions\/([^/]+)(?:\/(.+))?$/.exec(pathname);
    if (!match || match[1] !== VOICE_ENV.SFU_APP_ID || authorization !== `Bearer ${VOICE_ENV.SFU_APP_SECRET}`) return json({}, 401);
    const [, , id, action] = match;
    if (id === 'new') {
      const sessionId = `session${nextSession++}`;
      sessions.set(sessionId, { tracks: new Map(), pending: false });
      return json({ sessionId }, 201);
    }
    const session = sessions.get(id);
    if (!session) return json({ errorCode: 'session_error' }, 410);
    if (action === 'tracks/new' && method === 'POST') {
      if (session.pending) return json({ errorCode: 'session_error' }, 425);
      const local = body.tracks.every((track) => track.location === 'local');
      const tracks = body.tracks.map((track) => {
        if (local) {
          session.tracks.set(track.mid, { trackName: track.trackName });
          return { mid: track.mid, trackName: track.trackName };
        }
        const source = sessions.get(track.sessionId);
        const found = source && [...source.tracks.values()].some((item) => item.trackName === track.trackName && !item.from);
        if (!found) return { sessionId: track.sessionId, trackName: track.trackName, errorCode: 'not_found_track_error', errorDescription: 'x' };
        const mid = String(nextMid++);
        session.tracks.set(mid, { trackName: track.trackName, from: track.sessionId });
        return { sessionId: track.sessionId, trackName: track.trackName, mid };
      });
      const offered = !local && tracks.some((track) => !track.errorCode);
      session.pending = offered;
      return json({
        requiresImmediateRenegotiation: offered,
        tracks,
        ...(local ? { sessionDescription: { type: 'answer', sdp: `answer-${id}` } } : {}),
        ...(offered ? { sessionDescription: { type: 'offer', sdp: `offer-${id}` } } : {}),
      });
    }
    if (action === 'renegotiate' && method === 'PUT') {
      if (body.sessionDescription.type !== 'answer') return json({ errorCode: 'invalid_session_description' }, 400);
      session.pending = false;
      return json({});
    }
    if (action === 'tracks/close' && method === 'PUT') {
      const tracks = body.tracks.map(({ mid }) => (session.tracks.delete(mid) ? { mid } : { mid, errorCode: 'close_track_error' }));
      return json({ tracks });
    }
    return json({}, 404);
  };
  return state;
}
