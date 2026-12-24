// Table voice chat: peer-to-peer WebRTC audio, with the Table passing the signalling. Contract: ../live/CONTRACT.md
const ICE_SERVERS = [{ urls: 'stun:stun.cloudflare.com:3478' }];
const LEVEL_MS = 150;
const LEVEL = 0.02; // RMS of samples in [-1, 1] that counts as speech
const HOLD_MS = 450; // keeps the mark from flickering between words
const GESTURES = ['pointerdown', 'keydown'];
const ICE_WAIT_MS = 5000; // no answer to voice.ice in this time: use the direct calls

export function createVoice({ send, uid, onChange }) {
  let joined = false;
  let muted = false;
  let announced = false; // the server has listed us since the last voice.join
  let destroyed = false;
  let error = null;
  let peers = [];
  let speaking = new Set();
  const failed = new Set();
  const conns = new Map(); // uid -> {pc, audio, meter, queue, chain}
  let local = null; // the microphone stream
  let localMeter = null;
  let context = null;
  let timer = null;
  let joining = null;
  let attempt = 0; // bumped by every hang-up, so a late microphone answer is thrown away
  let waitingForGesture = false;

  const changed = () => {
    if (!destroyed) onChange?.();
  };

  // ---- autoplay: play again on the next tap or key press ----
  function onGesture() {
    stopWaiting();
    context?.resume().catch(() => {});
    for (const { audio } of conns.values()) if (audio) play(audio);
  }

  function waitForGesture() {
    if (waitingForGesture) return;
    waitingForGesture = true;
    for (const type of GESTURES) document.addEventListener(type, onGesture, true);
  }

  function stopWaiting() {
    if (!waitingForGesture) return;
    waitingForGesture = false;
    for (const type of GESTURES) document.removeEventListener(type, onGesture, true);
  }

  function play(audio) {
    audio.play()?.catch((reason) => {
      if (reason?.name === 'NotAllowedError' && joined) waitForGesture();
    });
  }

  // ---- speaking ----
  function meter(stream) {
    if (!context) return null;
    try {
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      return { source, analyser, samples: new Uint8Array(analyser.fftSize), until: 0 };
    } catch {
      return null; // the call works without the speaking marks
    }
  }

  function loud(item, now) {
    if (!item) return false;
    item.analyser.getByteTimeDomainData(item.samples);
    let sum = 0;
    for (const sample of item.samples) sum += ((sample - 128) / 128) ** 2;
    if (Math.sqrt(sum / item.samples.length) > LEVEL) item.until = now + HOLD_MS;
    return now < item.until;
  }

  function measure() {
    const now = Date.now();
    const next = new Set();
    if (loud(localMeter, now) && !muted) next.add(uid());
    for (const [id, conn] of conns) {
      if (loud(conn.meter, now) && !peers.find((peer) => peer.uid === id)?.muted) next.add(id);
    }
    if (next.size === speaking.size && [...next].every((id) => speaking.has(id))) return;
    speaking = next;
    changed();
  }

  // ---- connections ----
  function drop(id) {
    const conn = conns.get(id);
    if (!conn) return;
    conns.delete(id);
    failed.delete(id);
    conn.pc.onicecandidate = conn.pc.ontrack = conn.pc.onconnectionstatechange = null;
    conn.pc.close();
    conn.meter?.source.disconnect();
    if (conn.audio) {
      conn.audio.srcObject = null;
      conn.audio.remove();
    }
  }

  function dropAll() {
    for (const id of [...conns.keys()]) drop(id);
    failed.clear();
    speaking = new Set();
  }

  function connection(id) {
    drop(id);
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    // `queue` holds candidates that arrive before the remote description is set.
    const conn = { pc, audio: null, meter: null, queue: [], chain: Promise.resolve() };
    conns.set(id, conn);
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) send({ t: 'voice.signal', to: id, data: { candidate: candidate.toJSON?.() ?? candidate } });
    };
    pc.ontrack = ({ track, streams }) => {
      const stream = streams[0] ?? new MediaStream([track]);
      if (!conn.audio) {
        conn.audio = document.createElement('audio');
        conn.audio.autoplay = true;
        conn.audio.hidden = true;
        document.body.append(conn.audio);
      }
      conn.audio.srcObject = stream;
      play(conn.audio);
      conn.meter?.source.disconnect();
      conn.meter = meter(stream);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') failed.add(id);
      else if (pc.connectionState === 'connected') failed.delete(id);
      else return;
      changed();
    };
    return conn;
  }

  const current = (id, conn) => joined && conns.get(id) === conn;

  // Steps on one connection run one after another, in the order the messages arrived.
  function queued(id, conn, step) {
    conn.chain = conn.chain.then(async () => {
      if (current(id, conn)) await step();
    }).catch(() => {
      if (!current(id, conn)) return;
      failed.add(id);
      changed();
    });
  }

  function addMicrophone(pc) {
    for (const track of local.getTracks()) pc.addTrack(track, local);
  }

  async function describe(id, conn, description) {
    await conn.pc.setLocalDescription(description);
    if (!current(id, conn)) return;
    const { type, sdp } = conn.pc.localDescription;
    send({ t: 'voice.signal', to: id, data: { description: { type, sdp } } });
  }

  function offer(id) {
    const conn = connection(id);
    queued(id, conn, async () => {
      addMicrophone(conn.pc);
      await describe(id, conn, await conn.pc.createOffer());
    });
  }

  async function addCandidate(pc, candidate) {
    try {
      await pc.addIceCandidate(candidate);
    } catch {
      // One unusable candidate does not end the call; the others are still tried.
    }
  }

  async function setRemote(conn, description) {
    await conn.pc.setRemoteDescription(description);
    for (const candidate of conn.queue.splice(0)) await addCandidate(conn.pc, candidate);
  }

  function signal(id, data) {
    let conn = conns.get(id);
    const description = data?.description;
    if (description?.type === 'offer') {
      // Always a fresh connection: an offer means the other side started from scratch (new, rejoined or a new tab).
      conn = connection(id);
      queued(id, conn, async () => {
        await setRemote(conn, description);
        if (!current(id, conn)) return;
        addMicrophone(conn.pc);
        await describe(id, conn, await conn.pc.createAnswer());
      });
      changed();
    } else if (description?.type === 'answer') {
      if (conn) {
        queued(id, conn, async () => {
          if (conn.pc.signalingState === 'have-local-offer') await setRemote(conn, description);
        });
      }
    } else if (data?.candidate && conn) {
      queued(id, conn, async () => {
        if (conn.pc.remoteDescription) await addCandidate(conn.pc, data.candidate);
        else conn.queue.push(data.candidate);
      });
    }
  }

  // ---- joining and leaving ----
  function release() {
    attempt += 1;
    joining = null;
    joined = false;
    muted = false;
    announced = false;
    dropAll();
    clearInterval(timer);
    timer = null;
    stopWaiting();
    localMeter?.source.disconnect();
    localMeter = null;
    for (const track of local?.getTracks() ?? []) {
      track.onended = null;
      track.stop();
    }
    local = null;
    context?.close().catch(() => {});
    context = null;
  }

  function hangUp(reason = null) {
    if (joined) send({ t: 'voice.leave' });
    release();
    peers = peers.filter((peer) => peer.uid !== uid());
    error = reason;
    changed();
  }

  async function start() {
    const mine = attempt;
    error = null;
    if (!globalThis.navigator?.mediaDevices?.getUserMedia || !globalThis.RTCPeerConnection) {
      error = 'unsupported';
      changed();
      return;
    }
    // Made before the first await, while the tap that called join() still counts for autoplay.
    const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    try {
      context = Context ? new Context() : null;
      context?.resume().catch(() => {});
    } catch {
      context = null;
    }
    changed();
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch {
      if (mine === attempt) hangUp('mic');
      return;
    }
    if (mine !== attempt) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    local = stream;
    // The device was unplugged or the permission withdrawn.
    for (const track of local.getTracks()) track.onended = () => hangUp('mic');
    localMeter = meter(local);
    timer = setInterval(measure, LEVEL_MS);
    joined = true;
    send({ t: 'voice.join' });
    changed();
  }

  function onList(list) {
    peers = list;
    if (joined) {
      const self = uid();
      const listed = peers.some((peer) => peer.uid === self);
      if (listed && !announced) {
        // We joined last, so we make the offers.
        announced = true;
        for (const peer of peers) if (peer.uid !== self) offer(peer.uid);
      } else if (!listed && announced) {
        // Another tab or device of ours took the voice place.
        hangUp();
        return;
      }
    }
    for (const id of [...conns.keys()]) if (!peers.some((peer) => peer.uid === id)) drop(id);
    speaking = new Set([...speaking].filter((id) => peers.some((peer) => peer.uid === id && !peer.muted)));
    changed();
  }

  return {
    join() {
      if (destroyed || joined) return Promise.resolve();
      if (!joining) {
        const task = start().finally(() => {
          if (joining === task) joining = null;
        });
        joining = task;
      }
      return joining;
    },
    leave() {
      if (joined || joining) hangUp();
    },
    setMuted(value) {
      if (!joined || muted === Boolean(value)) return;
      muted = Boolean(value);
      for (const track of local.getTracks()) track.enabled = !muted;
      if (muted) speaking.delete(uid());
      send({ t: 'voice.mute', muted });
      changed();
    },
    handle(msg) {
      if (destroyed) return;
      if (msg?.t === 'voice' && Array.isArray(msg.peers)) onList(msg.peers);
      else if (msg?.t === 'voice.signal' && joined) signal(msg.from, msg.data);
      else if (msg?.t === 'error' && msg.code === 'voice_full' && (joined || joining)) {
        release();
        error = 'full';
        changed();
      }
    },
    // The new socket is not in voice yet, and every old connection has been closed by the others.
    reconnected() {
      if (destroyed) return;
      peers = [];
      if (joined) {
        dropAll();
        announced = false;
        send({ t: 'voice.join' });
        if (muted) send({ t: 'voice.mute', muted: true });
      }
      changed();
    },
    destroy() {
      if (destroyed) return;
      if (joined || joining) hangUp();
      peers = [];
      destroyed = true;
    },
    get joined() { return joined; },
    get muted() { return muted; },
    get peers() { return peers.slice(); },
    get speaking() { return new Set(speaking); },
    get failed() { return new Set(failed); },
    get error() { return error; },
  };
}

// The same interface, but on join it asks the server which kind of voice there is: through the voice
// server (voice-sfu.js) or directly between the browsers (createVoice). Who is talking is known before that.
export function openVoice({ send, uid, onChange, startMuted = false, load = () => import('./voice-sfu.js') }) {
  let voice = null; // the version in use, from the first join on
  let server = false; // `voice` goes through the voice server
  let peers = [];
  let joining = null;
  let iceWait = null; // {rid, done} while voice.ice is unanswered
  let attempt = 0; // bumped by leave and destroy
  let hold = false; // only for direct calls; the voice server version keeps its own
  let failure = null; // why there is no `voice` after a join
  let destroyed = false;
  const volumes = new Map();

  const changed = () => {
    if (!destroyed) onChange?.();
  };

  function askIce() {
    return new Promise((resolve) => {
      const rid = attempt;
      const done = (answer) => {
        clearTimeout(timer);
        iceWait = null;
        resolve(answer);
      };
      const timer = setTimeout(done, ICE_WAIT_MS, null);
      iceWait = { rid, done };
      send({ t: 'voice.ice', rid });
    });
  }

  async function start() {
    const mine = attempt;
    voice?.destroy();
    voice = null;
    server = false;
    hold = false;
    failure = null;
    changed();
    const ice = await askIce();
    if (mine !== attempt) return;
    let create = createVoice;
    // The common room starts muted and has no direct calls: without an answer the voice server is tried anyway.
    if (ice?.sfu || startMuted) {
      try {
        create = (await load()).createVoiceSfu;
        server = true;
      } catch {
        // The file could not be fetched; the direct calls need nothing more.
        if (startMuted && mine === attempt) {
          failure = 'off';
          changed();
        }
      }
      if (mine !== attempt || failure) return;
    }
    voice = create({ send, uid, onChange, ice, startMuted });
    for (const [id, value] of volumes) voice.setVolume?.(id, value);
    voice.handle({ t: 'voice', peers });
    await voice.join();
  }

  function stop() {
    attempt += 1;
    joining = null;
    iceWait?.done(null);
    hold = false;
  }

  function setMuted(value) {
    return voice?.setMuted(value) ?? Promise.resolve();
  }

  return {
    join() {
      if (destroyed || voice?.joined) return Promise.resolve();
      if (!joining) {
        const task = start().finally(() => {
          if (joining === task) joining = null;
        });
        joining = task;
      }
      return joining;
    },
    leave() {
      stop();
      voice?.leave();
    },
    setMuted,
    handle(msg) {
      if (destroyed) return;
      if (msg?.t === 'voice.ice' && iceWait && msg.rid === iceWait.rid) {
        iceWait.done(msg);
        return;
      }
      if (msg?.t === 'voice' && Array.isArray(msg.peers)) {
        peers = msg.peers;
        if (!voice) changed();
      }
      voice?.handle(msg);
    },
    reconnected() {
      if (destroyed) return;
      peers = [];
      if (voice) voice.reconnected();
      else changed();
    },
    destroy() {
      if (destroyed) return;
      stop();
      voice?.destroy();
      peers = [];
      destroyed = true;
    },
    setHold(value) {
      if (server) {
        voice.setHold(value);
        return;
      }
      hold = Boolean(value) && Boolean(voice?.joined);
      if (hold) setMuted(true);
      changed();
    },
    press(pressed) {
      if (server) voice.press(pressed);
      else if (hold) setMuted(!pressed);
    },
    setVolume(id, value) {
      volumes.set(id, value);
      voice?.setVolume?.(id, value);
    },
    devices: () => voice?.devices?.() ?? Promise.resolve([]),
    setDevice: (id) => voice?.setDevice?.(id) ?? Promise.resolve(),
    get joined() { return voice?.joined ?? false; },
    get muted() { return voice?.muted ?? false; },
    get peers() { return voice ? voice.peers : peers.slice(); },
    get speaking() { return voice?.speaking ?? new Set(); },
    get failed() { return voice?.failed ?? new Set(); },
    get error() { return voice?.error ?? failure; },
    get canSetVolume() { return voice?.canSetVolume ?? false; },
    get device() { return voice?.device ?? ''; },
    get hold() { return server ? voice.hold : hold && Boolean(voice?.joined); },
    get quality() { return voice?.quality ?? null; },
  };
}
