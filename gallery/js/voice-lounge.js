// The common voice room: one shared connection for the whole page, the card that invites people in,
// the voice controls and the small bar that stays on screen while you are in. Contract: ../live/CONTRACT.md
import { hub, personOf, playerName, confirmButton } from './live.js';
import { el, avatar, icon } from './util.js';
import { openVoice } from './voice.js';
import { inviteToVoice, onlineList } from './online-list.js';

const ROOM_SIZE = 30;
const CARD_FACES = 6;
const CARD_NAMES = 3;
const BAR_FACES = 4;
const HUB_TYPES = ['voice', 'voice.ice', 'voice.published', 'voice.offer', 'voice.done', 'voice.error', 'voice.silenced', 'voice.kicked', 'error'];
const MESSAGES = {
  mic: 'The microphone is blocked. Allow it in your browser settings, then tap the mic again.',
  unsupported: 'This browser cannot use voice.',
  full: 'The voice room is full. Try again a little later.',
  kicked: 'An admin removed you from the voice room.',
  off: 'Voice is switched off right now.',
  muted: 'An admin has muted you. You can listen but not talk.',
  silenced: 'An admin silenced your microphone.',
};
const QUALITY = { good: 'Connection good', weak: 'Connection weak', lost: 'Connection lost' };
const MIC = 'M8 2a2 2 0 0 0-2 2v4a2 2 0 0 0 4 0V4a2 2 0 0 0-2-2M4 7.5a4 4 0 0 0 8 0M8 11.5V14M5.5 14h5';
const MIC_STATES = {
  off: { drawing: MIC, label: 'Join voice', word: 'Not in voice' },
  muted: { drawing: `${MIC}M2.5 2.5l11 11`, label: 'Microphone off. Turn it on', word: 'Mic off' },
  live: { drawing: MIC, label: 'Microphone on. Turn it off', word: 'Mic on' },
  asking: { drawing: 'M3 8h.1M8 8h.1M13 8h.1', label: 'Asking to use the microphone', word: 'Asking for the mic' },
  blocked: { drawing: 'M6 2a2 2 0 0 0-2 2v4a2 2 0 0 0 4 0V4a2 2 0 0 0-2-2M2 7.5a4 4 0 0 0 8 0M6 11.5V14M13 3.5v5M13 11.5v.1', label: 'Microphone blocked. Try again', word: 'Mic blocked' },
};

// ---- the shared room
const listeners = new Set();
const asking = new WeakSet(); // voice objects waiting for the microphone question
let joinTask = null;
let silenced = false;
let paused = false; // a game table took the voice place

const voice = openVoice({
  send: (message) => hub.send(message),
  uid: () => hub.state.me?.uid,
  onChange: () => changed(),
  startMuted: true,
});
Object.defineProperties(voice, {
  silenced: { get: () => silenced },
  moderate: { value: (action, uid) => hub.send({ t: `voice.${action}`, uid }) },
});

function changed() {
  if (!voice.muted) silenced = false;
  hub.keepOpen(voice.joined || joinTask !== null);
  for (const fn of [...listeners]) fn();
}

function leaveRoom() {
  joinTask = null;
  silenced = false;
  voice.leave();
  changed();
}

export const lounge = {
  voice,
  get on() { return hub.state.voice.on; },
  get peers() { return hub.state.voice.peers; },
  get joined() { return voice.joined; },
  get joining() { return joinTask !== null; },
  get canReturn() { return paused && !voice.joined && hub.state.voice.on; },
  onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  join() {
    if (!hub.state.voice.on || hub.state.status !== 'open' || voice.joined || joinTask) return joinTask ?? Promise.resolve();
    paused = false;
    const task = voice.join().finally(() => {
      if (joinTask !== task) return;
      joinTask = null;
      changed();
    });
    joinTask = task;
    changed();
    return task;
  },
  leave() {
    paused = false;
    leaveRoom();
  },
  // Only one voice place is used at a time, so a table with its own voice takes over and gives it back.
  pauseForTable() {
    if (!voice.joined && !joinTask) return;
    paused = true;
    leaveRoom();
  },
  returnFromTable() {
    if (!lounge.canReturn) return Promise.resolve();
    return lounge.join();
  },
};

// For the games and the chat page: is the person in the common room, and join it when not.
export function inLounge() {
  return voice.joined;
}

export function joinLounge() {
  if (voice.joined) return Promise.resolve(true);
  return Promise.resolve(lounge.join()).then(() => voice.joined, () => false);
}

for (const type of HUB_TYPES) {
  hub.on(type, (message) => {
    if (type === 'voice.silenced') silenced = true;
    const wasIn = voice.joined;
    voice.handle(message);
    // Being put out while elsewhere on the site would otherwise go unnoticed.
    if (wasIn && !voice.joined && voice.error) showNotice(MESSAGES[voice.error]);
    changed();
  });
}

hub.on('hello', () => {
  if (hub.state.voice.on) voice.handle({ t: 'voice', peers: hub.state.voice.peers });
  else if (voice.joined) leaveRoom();
  changed();
});

hub.on('status', (status) => {
  if (status === 'open') voice.reconnected();
  // Signed out, or the live service is gone.
  if (status === 'off' || status === 'unavailable' || status === 'private') {
    voice.handle({ t: 'voice', peers: [] });
    lounge.leave();
  }
  changed();
});

// ---- small pieces
let notice = null;
function showNotice(text) {
  notice?.remove();
  notice = el('div', { class: 'toast', role: 'alert' },
    el('span', { text }),
    el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => notice.remove() }, 'OK'));
  document.body.append(notice);
}

// Redraws `node` on every change of the room, and lets go once the node has left the page.
function follow(node, draw) {
  let shown = false;
  const off = lounge.onChange(() => {
    if (node.isConnected) shown = true;
    else if (shown) {
      off();
      return;
    }
    draw();
  });
  setTimeout(() => {
    shown ||= node.isConnected;
  });
  draw();
}

const nameOf = (peer) => (peer.uid === hub.state.me?.uid ? 'You' : playerName(peer));

const face = (peer) => el('span', { class: 'voice-face', 'data-uid': peer.uid },
  avatar(personOf(peer) || { name: playerName(peer) }, 'avatar-sm'));

// A row of faces that is rebuilt only when the people in it change, not while they talk.
function faceRow(cls) {
  const node = el('span', { class: `voice-faces ${cls}`, 'aria-hidden': 'true' });
  let drawn = '';
  return {
    node,
    draw(peers, more, speaking) {
      const key = JSON.stringify([peers.map((peer) => [peer.uid, playerName(peer)]), more]);
      if (key !== drawn) {
        drawn = key;
        node.replaceChildren(...peers.map(face), ...(more > 0 ? [el('span', { class: 'voice-more', text: `+${more}` })] : []));
      }
      for (const item of node.querySelectorAll('[data-uid]')) item.classList.toggle('is-speaking', speaking.has(item.dataset.uid));
    },
  };
}

function micState(target) {
  if (asking.has(target)) return 'asking';
  if (target.error === 'mic') return 'blocked';
  if (!target.joined) return 'off';
  return target.muted ? 'muted' : 'live';
}

// The mic button. Tap to join, mute or unmute; with hold to talk on, it speaks only while pressed.
function micButton(target, redraw) {
  const button = el('button', { type: 'button', class: 'voice-mic' });
  let drawn = '';
  let pressed = false;

  const press = (value) => {
    if (pressed === value) return;
    pressed = value;
    target.press(value);
    redraw();
  };

  async function unmute() {
    asking.add(target);
    redraw();
    try {
      await target.setMuted(false);
    } finally {
      asking.delete(target);
      redraw();
    }
  }

  button.addEventListener('click', () => {
    if (!target.joined) {
      if (target === voice) lounge.join();
      else target.join();
    } else if (target.hold) {
      return;
    } else if (target.muted) {
      unmute();
    } else {
      target.setMuted(true);
    }
    redraw();
  });
  button.addEventListener('pointerdown', (event) => {
    if (!target.joined || !target.hold) return;
    button.setPointerCapture(event.pointerId);
    press(true);
  });
  for (const type of ['pointerup', 'pointercancel', 'blur']) button.addEventListener(type, () => press(false));
  button.addEventListener('contextmenu', (event) => event.preventDefault());
  for (const type of ['keydown', 'keyup']) {
    button.addEventListener(type, (event) => {
      if (!target.joined || !target.hold || (event.key !== ' ' && event.key !== 'Enter')) return;
      event.preventDefault();
      press(type === 'keydown');
    });
  }

  return {
    node: button,
    draw() {
      const state = micState(target);
      const holding = target.joined && target.hold && (state === 'muted' || state === 'live');
      const key = `${state} ${holding}`;
      button.classList.toggle('is-speaking', target.speaking.has(hub.state.me?.uid));
      if (key === drawn) return MIC_STATES[state].word;
      drawn = key;
      button.dataset.state = state;
      button.classList.toggle('is-hold', holding);
      button.setAttribute('aria-label', holding ? 'Hold to talk' : MIC_STATES[state].label);
      button.replaceChildren(icon(MIC_STATES[state].drawing));
      return MIC_STATES[state].word;
    },
  };
}

// ---- the full controls
function personRow(target) {
  const faceBox = el('span', { class: 'voice-face' });
  const name = el('span', { class: 'voice-name' });
  const mute = el('span', { class: 'voice-muted', role: 'img', 'aria-label': 'Muted' }, icon(MIC_STATES.muted.drawing));
  const volume = el('input', { type: 'range', class: 'voice-volume', min: '0', max: '1', step: '0.05' });
  const admin = el('span', { class: 'voice-admin' });
  const node = el('li', { class: 'voice-person' }, faceBox, name, mute, volume, admin);
  let drawn = '';
  volume.value = '1';
  return {
    node,
    volume,
    draw(peer) {
      const me = peer.uid === hub.state.me?.uid;
      const moderate = !me && !!target.moderate && !!hub.state.me?.admin;
      const key = JSON.stringify([playerName(peer), moderate]);
      if (key !== drawn) {
        drawn = key;
        faceBox.replaceChildren(avatar(personOf(peer) || { name: playerName(peer) }, 'avatar-sm'));
        name.textContent = nameOf(peer);
        volume.setAttribute('aria-label', `Volume of ${playerName(peer)}`);
        admin.replaceChildren(...(moderate ? [
          el('button', { type: 'button', class: 'btn', 'aria-label': `Silence ${playerName(peer)}`, onclick: () => target.moderate('silence', peer.uid) }, 'Silence'),
          confirmButton('Remove', 'Confirm remove', () => target.moderate('kick', peer.uid)),
        ] : []));
      }
      mute.hidden = !peer.muted;
      volume.hidden = me || !target.joined || !target.canSetVolume;
      faceBox.classList.toggle('is-speaking', target.speaking.has(peer.uid));
    },
  };
}

// The controls of one voice room, also used by the table page. `players()` lists who is playing: they come
// first. The node redraws itself for the common room; for any other voice call `node.update()` on changes.
export function voiceControls(target, { players } = {}) {
  const rows = new Map(); // uid -> personRow
  const volumes = new Map();
  let drawnDevices = null;

  const mic = micButton(target, () => redraw());
  const word = el('span', { class: 'voice-word', 'aria-hidden': 'true' });
  const signal = el('span', { class: 'voice-signal', role: 'img' }, el('i'), el('i'), el('i'));
  const leave = el('button', {
    type: 'button',
    class: 'btn',
    onclick: () => {
      if (target === voice) lounge.leave();
      else target.leave();
      redraw();
    },
  }, 'Leave voice');
  const note = el('p', { class: 'voice-note', role: 'status' });
  const hold = el('input', { type: 'checkbox', role: 'switch' });
  const holdRow = el('label', { class: 'voice-hold' }, hold, el('span', { text: 'Hold to talk' }));
  const picker = el('select', { class: 'input' });
  const pickerRow = el('div', { class: 'voice-device', hidden: true },
    el('label', {}, el('span', { text: 'Microphone' }), picker),
    el('p', { class: 'muted small', text: 'The phone\'s own mic often sounds better than a Bluetooth headset\'s mic.' }));
  const list = el('ul', { class: 'voice-people', 'aria-label': 'People in voice' });
  const node = el('div', { class: 'voice-controls' },
    el('div', { class: 'voice-main' }, mic.node, el('div', { class: 'voice-state' }, word, signal), leave),
    note, holdRow, list, pickerRow);

  hold.addEventListener('change', () => {
    target.setHold(hold.checked);
    redraw();
  });
  picker.addEventListener('change', () => target.setDevice(picker.value));

  // The names of the microphones are known only after the browser has let us use one.
  async function drawDevices() {
    const key = `${target.joined} ${target.joined && target.muted}`;
    if (key === drawnDevices) return;
    drawnDevices = key;
    const devices = target.joined ? (await target.devices()).filter((device) => device.id) : [];
    pickerRow.hidden = devices.length < 2;
    picker.replaceChildren(...devices.map((device) => el('option', { value: device.id, text: device.label })));
    if (target.device) picker.value = target.device;
  }

  function drawPeople() {
    const playing = new Set(players?.().map((player) => player.uid));
    const peers = [...target.peers].sort((a, b) => playing.has(b.uid) - playing.has(a.uid));
    for (const [uid, row] of rows) {
      if (peers.some((peer) => peer.uid === uid)) continue;
      row.node.remove();
      rows.delete(uid);
    }
    peers.forEach((peer, index) => {
      let row = rows.get(peer.uid);
      if (!row) {
        row = personRow(target);
        row.volume.value = String(volumes.get(peer.uid) ?? 1);
        row.volume.addEventListener('input', () => {
          volumes.set(peer.uid, Number(row.volume.value));
          target.setVolume(peer.uid, Number(row.volume.value));
        });
        rows.set(peer.uid, row);
      }
      row.draw(peer);
      // Rows are moved only when out of place: moving one would drop a volume drag.
      if (list.children[index] !== row.node) list.insertBefore(row.node, list.children[index] ?? null);
    });
  }

  function update() {
    word.textContent = mic.draw();
    const quality = target.joined ? target.quality : null;
    signal.hidden = !quality;
    if (quality) {
      signal.dataset.quality = quality;
      signal.setAttribute('aria-label', QUALITY[quality]);
    }
    leave.hidden = !target.joined;
    holdRow.hidden = !target.joined;
    hold.checked = target.hold;
    const text = MESSAGES[target.silenced ? 'silenced' : target.error] ?? '';
    if (note.textContent !== text) note.textContent = text;
    drawPeople();
    drawDevices();
  }

  // The common room tells every part of the page; another voice only redraws this node.
  function redraw() {
    if (target === voice) changed();
    else update();
  }

  node.update = update;
  if (target === voice) follow(node, update);
  else update();
  return node;
}

function openControls() {
  const count = el('span', { class: 'muted small' });
  const close = el('button', { type: 'button', class: 'btn', onclick: () => dialog.close() }, 'Close');
  const invites = onlineList({ onInvite: inviteToVoice });
  const dialog = el('dialog', { class: 'voice-dialog', 'aria-label': 'Voice room' },
    el('div', { class: 'voice-head' }, el('h2', { text: 'Voice room' }), count, close),
    voiceControls(voice),
    el('section', { class: 'vt-invite' }, el('h3', { class: 'vt-title', text: 'Invite to the voice room' }), invites));
  const off = lounge.onChange(() => {
    count.textContent = `${voice.peers.length} of ${ROOM_SIZE}`;
    if (!voice.joined) dialog.close();
  });
  const shut = () => dialog.close();
  count.textContent = `${voice.peers.length} of ${ROOM_SIZE}`;
  dialog.addEventListener('close', () => {
    off();
    invites.destroy?.();
    window.removeEventListener('hashchange', shut);
    dialog.remove();
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close(); // a tap on the backdrop
  });
  window.addEventListener('hashchange', shut);
  document.body.append(dialog);
  dialog.showModal();
}

// ---- the card on the Chat page and in the games
export function loungeCard() {
  const count = el('span', { class: 'muted small' });
  const faces = faceRow('voice-card-faces');
  const names = el('span', { class: 'voice-names small' });
  const join = el('button', { type: 'button', class: 'btn btn-primary' });
  const note = el('p', { class: 'voice-note small', role: 'status' });
  const node = el('section', { class: 'lounge-card', 'aria-label': 'Voice room' },
    el('div', { class: 'voice-card-head' }, el('h2', { text: 'Voice room' }), count),
    join,
    el('div', { class: 'voice-card-who' }, faces.node, names),
    el('p', { class: 'muted small voice-card-rule', text: 'You join muted. Nothing is recorded.' }),
    note);
  join.addEventListener('click', () => (voice.joined ? openControls() : lounge.join()));

  follow(node, () => {
    node.hidden = !lounge.on;
    const peers = lounge.peers;
    count.textContent = `${peers.length} of ${ROOM_SIZE}`;
    faces.draw(peers.slice(0, CARD_FACES), peers.length - CARD_FACES, voice.joined ? voice.speaking : new Set());
    const more = peers.length - CARD_NAMES;
    const who = peers.slice(0, CARD_NAMES).map(nameOf).join(', ');
    names.textContent = peers.length ? `${who}${more > 0 ? ` and ${more} more` : ''}` : 'Nobody is here yet.';
    if (voice.joined) join.textContent = 'Controls';
    else join.textContent = lounge.joining ? 'Joining…' : 'Join';
    join.disabled = !voice.joined && (lounge.joining || hub.state.status !== 'open');
    const text = voice.joined ? '' : MESSAGES[voice.error] ?? '';
    if (note.textContent !== text) note.textContent = text;
  });
  return node;
}

// ---- the bar that stays on screen while in the room
export function mountLoungeBar() {
  const mic = micButton(voice, changed);
  const faces = faceRow('voice-bar-faces');
  const count = el('span', { class: 'voice-bar-count', 'aria-hidden': 'true' });
  const open = el('button', { type: 'button', class: 'btn voice-open', onclick: openControls }, faces.node, count);
  const leave = el('button', { type: 'button', class: 'btn voice-leave', onclick: () => lounge.leave() }, 'Leave');
  const note = el('p', { class: 'voice-note small', role: 'status' });
  const bar = el('div', { class: 'lounge-dock', role: 'region', 'aria-label': 'Voice room', hidden: true },
    note, el('div', { class: 'voice-bar' }, mic.node, open, leave));
  document.body.append(bar);

  // Other layouts make room for the bar with this height (voice.css).
  new ResizeObserver(() => {
    if (bar.offsetHeight) document.body.style.setProperty('--lounge-h', `${bar.offsetHeight + 8}px`);
    else document.body.style.removeProperty('--lounge-h');
  }).observe(bar);

  lounge.onChange(() => {
    bar.hidden = !voice.joined;
    document.body.classList.toggle('in-lounge', voice.joined);
    if (!voice.joined) return;
    mic.draw();
    const peers = voice.peers;
    const speaking = voice.speaking;
    // The first few, with anyone talking taking the place of someone quiet.
    const shown = peers.slice(0, BAR_FACES);
    for (const peer of peers.slice(BAR_FACES).filter((item) => speaking.has(item.uid))) {
      const quiet = shown.findLastIndex((item) => !speaking.has(item.uid));
      if (quiet >= 0) shown[quiet] = peer;
    }
    faces.draw(shown, 0, speaking);
    count.textContent = `${peers.length}`;
    open.setAttribute('aria-label', `Open voice controls. ${peers.length} of ${ROOM_SIZE} in the room.`);
    const text = MESSAGES[voice.silenced ? 'silenced' : voice.error] ?? '';
    if (note.textContent !== text) note.textContent = text;
    note.hidden = !text;
  });
}
