// Voice through Cloudflare's voice server (SFU): one connection sends our microphone, a second one receives
// everybody else. The game server makes every SFU call for us. Contract: ../live/CONTRACT.md, "Voice server".
// No static imports: the tests load this file from a data: URL. SDP and ICE credentials are never logged.
const REQUEST_MS = 10000;
const GATHER_MS = 2000;
const CONNECT_MS = 15000;
const LOST_MS = 5000; // how long 'disconnected' may last before we start over
const STABLE_MS = 30000; // connected this long: the next failure starts again with the short wait
const REBUILD_WAITS = [1000, 2000, 4000, 8000, 15000];
const PERSON_WAITS = [1000, 2000, 4000, 8000];
const ICE_REFRESH_MS = 5 * 60 * 60 * 1000; // the TURN credentials live for 6 hours
const LEVEL_MS = 150;
const LEVEL = 0.02; // audio level in [0, 1] that counts as speech
const HOLD_MS = 450; // keeps the mark from flickering between words
const STATS_MS = 4000;
const WEAK_LOSS = 0.05;
const WEAK_ROUND_TRIP = 0.4; // seconds
const BITRATE = 48000;
const OPUS = { maxaveragebitrate: BITRATE, useinbandfec: 1, usedtx: 1, stereo: 0 };
const MICROPHONE = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1, sampleRate: 48000 };
const DEVICE_KEY = 'voice-device';
const GESTURES = ['pointerdown', 'keydown'];
const REPLIES = ['voice.ice', 'voice.published', 'voice.offer', 'voice.done', 'voice.error'];

let requests = 0; // shared by every instance, so a late answer never matches a newer request

const failure = (code) => Object.assign(new Error(code), { code });

function tuneOpus(sdp) {
  let tuned = sdp;
  for (const [rtpmap, type] of sdp.matchAll(/a=rtpmap:(\d+) opus\/48000[^\r\n]*/gi)) {
    const line = new RegExp(`a=fmtp:${type} ([^\\r\\n]*)`);
    const found = tuned.match(line);
    const settings = new Map();
    for (const part of found?.[1].split(';') ?? []) {
      const [name, value] = part.trim().split('=');
      if (name) settings.set(name, value);
    }
    for (const [name, value] of Object.entries(OPUS)) settings.set(name, value);
    const fmtp = `a=fmtp:${type} ${[...settings].map(([name, value]) => (value === undefined ? name : `${name}=${value}`)).join(';')}`;
    tuned = found ? tuned.replace(line, fmtp) : tuned.replace(rtpmap, `${rtpmap}\r\n${fmtp}`);
  }
  return tuned;
}

function savedDevice() {
  try {
    return globalThis.localStorage?.getItem(DEVICE_KEY) || null;
  } catch {
    return null; // storage may be blocked
  }
}

function saveDevice(id) {
  try {
    if (id) globalThis.localStorage?.setItem(DEVICE_KEY, id);
    else globalThis.localStorage?.removeItem(DEVICE_KEY);
  } catch {
    // The choice then lasts only as long as this page.
  }
}

export function createVoiceSfu({ send, uid, onChange, ice, startMuted = false }) {
  let joined = false;
  let muted = false;
  let wantMuted = false; // the last thing asked for, while the microphone question is still open
  let serverMuted = false; // what the server has been told
  let silenced = false; // an admin took us off the air
  let listed = false; // the server has listed us since the last voice.join
  let destroyed = false;
  let error = null;
  let quality = null;
  let hold = false;
  let peers = [];
  let speaking = new Set();
  let iceServers = ice?.iceServers ?? [];
  let chosen = savedDevice();
  let local = null; // the microphone stream
  let localMeter = null;
  let localUntil = 0;
  let micTask = null;
  let joining = null;
  let context = null;
  let volumeWorks = null;
  let meterTimer = null;
  let statsTimer = null;
  let iceTimer = null;
  let attempt = 0; // bumped by every hang-up, so a late microphone answer is thrown away
  let waitingForGesture = false;
  let listening = Promise.resolve(); // requests on the receiving side run one after another
  let listenQueued = false;
  const pending = new Map(); // rid -> {resolve, reject, timer}
  const retries = new Map(); // uid -> {tries, live, until, timer} for someone who could not be pulled
  const volumes = new Map(); // uid -> 0..1
  const packets = new Map(); // stats id -> {received, lost} at the last look

  const newSide = () => ({ pc: null, timer: null, lost: null, stable: null, wake: null, failures: 0 });
  const up = { ...newSide(), sender: null, ready: false, run: publish };
  const down = { ...newSide(), fresh: true, pulled: new Map(), run: sync }; // pulled: uid -> {live, mid, audio, ...}

  const changed = () => {
    if (!destroyed) onChange?.();
  };

  // ---- requests: each has a rid and waits for the answer with the same one ----
  function request(t, data) {
    requests += 1;
    const rid = requests;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(rid);
        reject(failure('timeout'));
      }, REQUEST_MS);
      pending.set(rid, { resolve, reject, timer });
      send({ t, rid, ...data });
    });
  }

  function answered(msg) {
    const waiting = pending.get(msg.rid);
    if (!waiting) return;
    pending.delete(msg.rid);
    clearTimeout(waiting.timer);
    if (msg.t === 'voice.error') waiting.reject(failure(msg.code));
    else waiting.resolve(msg);
  }

  function cancelRequests() {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(failure('cancelled'));
    }
    pending.clear();
  }

  // ---- autoplay: play again on the next tap or key press ----
  function onGesture() {
    stopWaiting();
    context?.resume().catch(() => {});
    for (const { audio } of down.pulled.values()) if (audio) play(audio);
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

  function canSetVolume() {
    if (volumeWorks === null) {
      const probe = globalThis.document?.createElement('audio');
      if (!probe) return false;
      probe.volume = 0.5;
      volumeWorks = probe.volume === 0.5; // an iPhone leaves it at 1
    }
    return volumeWorks;
  }

  // ---- speaking ----
  function meter(stream) {
    if (!context) return null;
    try {
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      return { source, analyser, samples: new Uint8Array(analyser.fftSize) };
    } catch {
      return null; // the call works without the speaking marks
    }
  }

  function level(item) {
    item.analyser.getByteTimeDomainData(item.samples);
    let sum = 0;
    for (const sample of item.samples) sum += ((sample - 128) / 128) ** 2;
    return Math.sqrt(sum / item.samples.length);
  }

  function heard(item) {
    const [source] = item.receiver?.getSynchronizationSources?.() ?? [];
    // Without the audio level header the browser reports no level, so the sound itself is measured.
    if (source && source.audioLevel === undefined) item.meter ??= meter(item.stream);
    if (item.meter) return level(item.meter) > LEVEL;
    if (!source || source.timestamp === item.seen) return false;
    item.seen = source.timestamp;
    return source.audioLevel > LEVEL;
  }

  function measure() {
    const now = Date.now();
    const next = new Set();
    if (localMeter && level(localMeter) > LEVEL) localUntil = now + HOLD_MS;
    if (now < localUntil && !muted) next.add(uid());
    for (const [id, item] of down.pulled) {
      if (heard(item)) item.until = now + HOLD_MS;
      if (now < item.until && !peers.find((peer) => peer.uid === id)?.muted) next.add(id);
    }
    if (next.size === speaking.size && [...next].every((id) => speaking.has(id))) return;
    speaking = next;
    changed();
  }

  // ---- connection quality ----
  function setQuality(value) {
    if (quality === value) return;
    quality = value;
    changed();
  }

  async function measureQuality() {
    const broken = [up, down].some((side) => side.timer || ['failed', 'disconnected'].includes(side.pc?.connectionState));
    if (broken) {
      setQuality('lost');
      return;
    }
    const connected = [up, down].map((side) => side.pc).filter((pc) => pc?.connectionState === 'connected');
    let loss = 0;
    let roundTrip = 0;
    for (const pc of connected) {
      let reports;
      try {
        reports = await pc.getStats();
      } catch {
        continue;
      }
      for (const report of reports.values()) {
        if (report.type === 'remote-inbound-rtp') {
          loss = Math.max(loss, report.fractionLost ?? 0);
          roundTrip = Math.max(roundTrip, report.roundTripTime ?? 0);
        } else if (report.type === 'candidate-pair' && report.nominated) {
          roundTrip = Math.max(roundTrip, report.currentRoundTripTime ?? 0);
        } else if (report.type === 'inbound-rtp') {
          const before = packets.get(report.id) ?? { received: 0, lost: 0 };
          const received = report.packetsReceived - before.received;
          const lost = report.packetsLost - before.lost;
          packets.set(report.id, { received: report.packetsReceived, lost: report.packetsLost });
          if (lost > 0) loss = Math.max(loss, lost / (lost + received));
        }
      }
    }
    if (!joined) return;
    if (!connected.length) setQuality(null);
    else setQuality(loss > WEAK_LOSS || roundTrip > WEAK_ROUND_TRIP ? 'weak' : 'good');
  }

  // ---- the two connections ----
  function open(side) {
    const pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' });
    side.pc = pc;
    pc.onconnectionstatechange = () => {
      if (side.pc !== pc) return;
      clearTimeout(side.lost);
      clearTimeout(side.stable);
      if (pc.connectionState === 'connected') {
        side.stable = setTimeout(() => {
          side.failures = 0;
        }, STABLE_MS);
      } else if (pc.connectionState === 'failed') {
        rebuild(side);
      } else if (pc.connectionState === 'disconnected') {
        side.lost = setTimeout(() => rebuild(side), LOST_MS);
      }
      measureQuality();
    };
    return pc;
  }

  function teardown(side) {
    const { pc } = side;
    clearTimeout(side.lost);
    clearTimeout(side.stable);
    side.pc = null;
    side.wake?.();
    if (pc) {
      pc.onconnectionstatechange = pc.ontrack = null;
      pc.close();
    }
    if (side === up) {
      up.sender = null;
      up.ready = false;
    } else {
      for (const id of [...down.pulled.keys()]) forget(id);
      down.fresh = true;
      packets.clear();
    }
  }

  function stopSide(side) {
    clearTimeout(side.timer);
    side.timer = null;
    teardown(side);
  }

  // Throws the connection away and makes a new one later. `wait` is given only to try at once.
  function rebuild(side, wait) {
    if (!joined) return;
    teardown(side);
    if (side.timer && wait === undefined) return;
    clearTimeout(side.timer);
    let delay = wait;
    if (delay === undefined) {
      delay = REBUILD_WAITS[Math.min(side.failures, REBUILD_WAITS.length - 1)] * (1 + Math.random() * 0.3);
      side.failures += 1;
    }
    side.timer = setTimeout(() => {
      side.timer = null;
      side.run();
    }, delay);
    measureQuality();
  }

  // Waits until `done(pc)`, the time is up, or the connection is thrown away.
  function until(side, event, done, ms) {
    const { pc } = side;
    return new Promise((resolve) => {
      let timer = null;
      const finish = () => {
        clearTimeout(timer);
        pc.removeEventListener(event, check);
        side.wake = null;
        resolve();
      };
      const check = () => {
        if (done(pc)) finish();
      };
      timer = setTimeout(finish, ms);
      side.wake = finish;
      pc.addEventListener(event, check);
      check();
    });
  }

  const gathered = (side) => until(side, 'icegatheringstatechange', (pc) => pc.iceGatheringState === 'complete', GATHER_MS);

  // ---- sending ----
  async function preferVoice(sender) {
    for (const extra of [{ priority: 'high', networkPriority: 'high' }, {}]) {
      try {
        const settings = sender.getParameters();
        if (!settings.encodings?.length) return;
        for (const encoding of settings.encodings) Object.assign(encoding, { maxBitrate: BITRATE }, extra);
        await sender.setParameters(settings);
        return;
      } catch {
        // Some browsers refuse the priorities; the bit rate alone is tried next.
      }
    }
  }

  async function publish() {
    if (!joined || !local || silenced || up.pc || up.timer) return;
    let pc = null;
    try {
      pc = open(up);
      const transceiver = pc.addTransceiver(local.getAudioTracks()[0], { direction: 'sendonly' });
      up.sender = transceiver.sender;
      const offer = await pc.createOffer();
      if (up.pc !== pc) return;
      await pc.setLocalDescription({ type: 'offer', sdp: tuneOpus(offer.sdp) });
      if (up.pc !== pc) return;
      await gathered(up);
      if (up.pc !== pc) return;
      const reply = await request('voice.publish', { sdp: pc.localDescription.sdp, mid: transceiver.mid });
      if (up.pc !== pc) return;
      // The encoder follows the settings in the answer, so they are set there too.
      await pc.setRemoteDescription({ type: 'answer', sdp: tuneOpus(reply.sdp) });
      if (up.pc !== pc) return;
      await preferVoice(transceiver.sender);
      if (up.pc !== pc) return;
      await until(up, 'connectionstatechange', (conn) => conn.connectionState === 'connected', CONNECT_MS);
      if (up.pc !== pc) return;
      if (pc.connectionState !== 'connected') throw failure('timeout');
      await request('voice.ready');
      if (up.pc !== pc) return;
      up.ready = true;
      syncMute();
    } catch (reason) {
      if (up.pc !== pc) return;
      if (reason.code === 'voice_muted') silence('muted');
      else if (reason.code === 'voice_off') hangUp('off');
      else rebuild(up);
    }
  }

  // ---- receiving ----
  function forget(id) {
    const item = down.pulled.get(id);
    if (!item) return;
    down.pulled.delete(id);
    speaking.delete(id);
    item.meter?.source.disconnect();
    if (item.audio) {
      item.audio.pause();
      item.audio.srcObject = null;
      item.audio.remove();
    }
  }

  function attach(id, item, { receiver }, track) {
    if (item.track === track) return;
    item.track = track;
    item.receiver = receiver;
    if (!item.audio) {
      item.audio = document.createElement('audio');
      item.audio.autoplay = true;
      item.audio.setAttribute('playsinline', '');
      item.audio.hidden = true;
      if (volumes.has(id)) item.audio.volume = volumes.get(id);
      document.body.append(item.audio);
    }
    item.stream = new MediaStream([track]);
    item.meter?.source.disconnect();
    item.meter = null;
    item.audio.srcObject = item.stream;
    play(item.audio);
  }

  function attachMid(transceiver, track) {
    for (const [id, item] of down.pulled) {
      if (item.mid === transceiver.mid) attach(id, item, transceiver, track);
    }
  }

  function retryLater(id, live) {
    const before = retries.get(id);
    clearTimeout(before?.timer);
    const tries = before?.live === live ? before.tries + 1 : 0;
    const wait = PERSON_WAITS[Math.min(tries, PERSON_WAITS.length - 1)];
    const entry = { tries, live, until: Date.now() + wait, timer: null };
    entry.timer = setTimeout(() => {
      entry.until = 0;
      sync();
    }, wait);
    retries.set(id, entry);
  }

  function dropRetry(id) {
    clearTimeout(retries.get(id)?.timer);
    retries.delete(id);
  }

  const liveOthers = () => new Map(peers.filter((peer) => peer.uid !== uid() && peer.live !== undefined).map((peer) => [peer.uid, peer.live]));

  // Brings what we receive in line with the list of people who are on the air.
  async function listen() {
    if (!joined || !listed || down.timer) return;
    const wanted = liveOthers();
    const stale = [...down.pulled].filter(([id, item]) => wanted.get(id) !== item.live);
    if (stale.length) {
      const { pc } = down;
      for (const [id] of stale) forget(id);
      try {
        await request('voice.close', { mids: stale.map(([, item]) => item.mid) });
      } catch (reason) {
        if (down.pc === pc && reason.code === 'gone') rebuild(down);
      }
      if (down.pc !== pc) return;
    }
    const now = Date.now();
    const uids = [...wanted.keys()].filter((id) => !down.pulled.has(id) && !(retries.get(id)?.until > now)).slice(0, 30);
    if (!uids.length) return;
    let { pc } = down;
    let offered = false;
    try {
      if (!pc) {
        pc = open(down);
        pc.ontrack = ({ transceiver, track }) => attachMid(transceiver, track);
      }
      const reply = await request('voice.pull', { uids, fresh: down.fresh });
      if (down.pc !== pc) return;
      down.fresh = false;
      // The mids are noted first: the tracks arrive while the offer is being applied.
      for (const id of uids) {
        const track = reply.tracks.find((item) => item.uid === id);
        if (track?.mid === undefined || track.code) {
          retryLater(id, wanted.get(id));
        } else {
          dropRetry(id);
          down.pulled.set(id, { live: track.live, mid: track.mid, until: 0 });
        }
      }
      if (!reply.sdp) return;
      offered = true;
      await pc.setRemoteDescription({ type: 'offer', sdp: reply.sdp });
      if (down.pc !== pc) return;
      // A reused slot brings no track event, so the ones already there are looked up as well.
      for (const transceiver of pc.getTransceivers()) {
        if (transceiver.receiver.track) attachMid(transceiver, transceiver.receiver.track);
      }
      const answer = await pc.createAnswer();
      if (down.pc !== pc) return;
      await pc.setLocalDescription(answer);
      if (down.pc !== pc) return;
      await gathered(down);
      if (down.pc !== pc) return;
      await request('voice.answer', { sdp: pc.localDescription.sdp });
    } catch (reason) {
      if (down.pc !== pc) return;
      if (reason.code === 'busy' && !offered) {
        for (const id of uids) retryLater(id, wanted.get(id));
      } else {
        rebuild(down);
      }
    }
  }

  function sync() {
    if (listenQueued) return;
    listenQueued = true;
    listening = listening.then(() => {
      listenQueued = false;
      return listen();
    }).catch(() => rebuild(down));
  }

  // ---- microphone ----
  async function openStream() {
    if (chosen) {
      try {
        return await navigator.mediaDevices.getUserMedia({ audio: { ...MICROPHONE, deviceId: { exact: chosen } } });
      } catch (reason) {
        if (reason?.name === 'NotAllowedError') throw reason;
        // The chosen microphone is gone: use the default one.
      }
    }
    return navigator.mediaDevices.getUserMedia({ audio: MICROPHONE });
  }

  function stopTracks(stream) {
    for (const track of stream.getTracks()) {
      track.onended = null;
      track.stop();
    }
  }

  function stopMic() {
    localMeter?.source.disconnect();
    localMeter = null;
    localUntil = 0;
    if (local) stopTracks(local);
    local = null;
  }

  function useStream(stream) {
    local = stream;
    const [track] = stream.getAudioTracks();
    track.contentHint = 'speech';
    track.enabled = !muted;
    // Unplugged, or the permission withdrawn.
    track.onended = () => switchMic();
    localMeter = meter(stream);
  }

  // True when there is a microphone to use; false when we left while the question was open.
  function getMic() {
    if (local) return Promise.resolve(true);
    if (!micTask) {
      const mine = attempt;
      const task = openStream().then((stream) => {
        if (mine !== attempt) {
          stopTracks(stream);
          return false;
        }
        useStream(stream);
        return true;
      }).finally(() => {
        if (micTask === task) micTask = null;
      });
      micTask = task;
    }
    return micTask;
  }

  async function switchMic() {
    const old = local;
    if (!old) return;
    let stream;
    try {
      stream = await openStream();
    } catch {
      if (local === old && old.getAudioTracks()[0].readyState === 'ended') loseMic();
      return;
    }
    if (local !== old) {
      stopTracks(stream);
      return;
    }
    stopMic();
    useStream(stream);
    try {
      await up.sender?.replaceTrack(stream.getAudioTracks()[0]);
    } catch {
      rebuild(up);
    }
    changed();
  }

  // No microphone left: stay and listen.
  function loseMic() {
    stopSide(up);
    stopMic();
    muted = true;
    wantMuted = true;
    speaking.delete(uid());
    error = 'mic';
    syncMute();
    changed();
  }

  async function onDeviceChange() {
    if (!local) return;
    const ids = (await devices()).map((device) => device.id);
    const current = local?.getAudioTracks()[0].getSettings?.().deviceId;
    if (current && ids.length && (!ids.includes(current) || (chosen && chosen !== current && ids.includes(chosen)))) await switchMic();
    changed();
  }

  async function devices() {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      return all
        .filter((device) => device.kind === 'audioinput')
        .map((device, index) => ({ id: device.deviceId, label: device.label || `Microphone ${index + 1}` }));
    } catch {
      return [];
    }
  }

  // ---- muting ----
  // Unmuted is only said once our audio is flowing.
  function syncMute() {
    if (!joined || muted === serverMuted || (!muted && !up.ready)) return;
    serverMuted = muted;
    send({ t: 'voice.mute', muted });
  }

  function applyMute() {
    muted = wantMuted;
    if (!muted) {
      silenced = false;
      error = null;
    }
    if (local) local.getAudioTracks()[0].enabled = !muted; // a disabled track still sends silence, so it is kept
    if (muted) speaking.delete(uid());
    syncMute();
    publish();
    changed();
  }

  function setMuted(value) {
    if (!joined) return Promise.resolve();
    wantMuted = Boolean(value);
    if (!wantMuted && !local) {
      return getMic().then((have) => {
        if (have) applyMute();
      }, () => {
        wantMuted = true;
        error = 'mic';
        changed();
      });
    }
    if (wantMuted !== muted) applyMute();
    return Promise.resolve();
  }

  function silence(reason) {
    if (!joined) return;
    silenced = true;
    muted = true;
    wantMuted = true;
    serverMuted = true;
    stopSide(up);
    stopMic();
    speaking.delete(uid());
    error = reason;
    changed();
  }

  // ---- network ----
  function retryNow() {
    for (const side of [up, down]) {
      if (side.timer || ['failed', 'disconnected'].includes(side.pc?.connectionState)) rebuild(side, 0);
    }
  }

  function watchNetwork(method) {
    globalThis[method]?.('online', retryNow);
    globalThis.navigator?.connection?.[method]?.('change', retryNow);
    globalThis.navigator?.mediaDevices?.[method]?.('devicechange', onDeviceChange);
  }

  async function refreshIce() {
    try {
      const reply = await request('voice.ice');
      iceServers = reply.iceServers;
    } catch {
      // The old ones are kept; the next round asks again.
    }
  }

  // ---- joining and leaving ----
  function release() {
    attempt += 1;
    joining = null;
    micTask = null;
    joined = false;
    muted = false;
    wantMuted = false;
    silenced = false;
    listed = false;
    hold = false;
    quality = null;
    stopSide(up);
    stopSide(down);
    up.failures = 0;
    down.failures = 0;
    cancelRequests();
    for (const id of [...retries.keys()]) dropRetry(id);
    clearInterval(meterTimer);
    clearInterval(statsTimer);
    clearInterval(iceTimer);
    meterTimer = statsTimer = iceTimer = null;
    speaking = new Set();
    stopWaiting();
    watchNetwork('removeEventListener');
    stopMic();
    context?.close().catch(() => {});
    context = null;
  }

  function hangUp(reason = null, tell = true) {
    if (joined && tell) send({ t: 'voice.leave' });
    release();
    peers = peers.filter((peer) => peer.uid !== uid());
    error = reason;
    changed();
  }

  function enter() {
    serverMuted = startMuted;
    listed = false;
    send({ t: 'voice.join' });
    syncMute();
  }

  async function start() {
    const mine = attempt;
    error = null;
    if (!globalThis.RTCPeerConnection || (!startMuted && !globalThis.navigator?.mediaDevices?.getUserMedia)) {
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
    muted = startMuted;
    wantMuted = startMuted;
    changed();
    if (!startMuted) {
      try {
        await getMic();
      } catch {
        if (mine === attempt) hangUp('mic');
        return;
      }
      if (mine !== attempt) return;
    }
    joined = true;
    meterTimer = setInterval(measure, LEVEL_MS);
    statsTimer = setInterval(measureQuality, STATS_MS);
    iceTimer = setInterval(refreshIce, ICE_REFRESH_MS);
    watchNetwork('addEventListener');
    enter();
    publish();
    changed();
  }

  function onList(list) {
    peers = list;
    if (joined) {
      if (peers.some((peer) => peer.uid === uid())) {
        listed = true;
      } else if (listed) {
        // Another tab or device of ours took the voice place.
        hangUp();
        return;
      }
    }
    const wanted = liveOthers();
    for (const [id, entry] of [...retries]) if (wanted.get(id) !== entry.live) dropRetry(id);
    speaking = new Set([...speaking].filter((id) => peers.some((peer) => peer.uid === id && !peer.muted)));
    changed();
    sync();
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
    setMuted,
    setHold(value) {
      hold = Boolean(value) && joined;
      if (hold) setMuted(true);
      changed();
    },
    press(pressed) {
      if (hold) setMuted(!pressed);
    },
    setVolume(id, value) {
      const volume = Math.min(1, Math.max(0, value));
      volumes.set(id, volume);
      const audio = down.pulled.get(id)?.audio;
      if (audio && canSetVolume()) audio.volume = volume;
    },
    devices,
    async setDevice(id) {
      chosen = id || null;
      saveDevice(chosen);
      await switchMic();
      changed();
    },
    handle(msg) {
      if (destroyed) return;
      if (msg?.t === 'voice' && Array.isArray(msg.peers)) onList(msg.peers);
      else if (REPLIES.includes(msg?.t)) answered(msg);
      else if (msg?.t === 'voice.silenced') silence(null);
      else if (msg?.t === 'voice.kicked') {
        if (joined || joining) hangUp('kicked', false);
      } else if (msg?.t === 'error' && msg.code === 'voice_muted') {
        silence('muted');
      } else if (msg?.t === 'error' && (msg.code === 'voice_full' || msg.code === 'voice_off') && (joined || joining)) {
        hangUp(msg.code === 'voice_full' ? 'full' : 'off', false);
      }
    },
    // The new socket is not in voice yet, and the server has dropped our old sessions.
    reconnected() {
      if (destroyed) return;
      peers = [];
      if (joined) {
        stopSide(up);
        stopSide(down);
        up.failures = 0;
        down.failures = 0;
        cancelRequests();
        for (const id of [...retries.keys()]) dropRetry(id);
        enter();
        publish();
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
    get failed() {
      const lost = [...retries].filter(([, entry]) => entry.tries >= 2).map(([id]) => id);
      return new Set(down.failures >= 3 ? [...lost, ...liveOthers().keys()] : lost);
    },
    get error() { return error; },
    get canSetVolume() { return canSetVolume(); },
    get device() { return chosen ?? local?.getAudioTracks()[0].getSettings?.().deviceId ?? ''; },
    get hold() { return hold; },
    get quality() { return quality; },
  };
}
