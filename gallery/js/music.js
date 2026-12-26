// Listen together: everyone plays the same video in YouTube's own player and the Hub keeps the position.
// One shared state for the page, the card on the Chat page and the dock that holds the player.
// Contract: ../live/CONTRACT.md. YouTube titles are untrusted: they only ever become text nodes.
import { hub, confirmButton } from './live.js';
import { store } from './store.js';
import { el } from './util.js';
import { lounge } from './voice-lounge.js';

const API_URL = 'https://www.youtube.com/iframe_api';
const PLAYER_HOST = 'https://www.youtube-nocookie.com';
const TIME_ROUNDS = 5;
const TICK_MS = 2000;
const DRIFT_S = 1;
const SEEK_GAP_MS = 5000;
const AUTOPLAY_WAIT_MS = 3000;
const NOTE_MS = 8000;
const PLAYER = { ended: 0, playing: 1, buffering: 3 };
const UNPLAYABLE = [100, 101, 150];
const LINK = /(youtube\.com|youtu\.be)\//i;
const ERRORS = {
  music_off: 'Listening together is switched off right now.',
  not_listening: 'Join “Listen together” first.',
  muted: 'You are muted for a while. You can listen but not change the music.',
  not_admin: 'Only an admin can do that.',
  queue_full: 'The queue is full. Wait for a few songs to play.',
  rate_limited: 'Too many searches. Wait a minute, then search again.',
  not_playable: 'That video cannot be played here. Try another one.',
  no_quota: 'No searches left today. Paste a YouTube link instead.',
  busy: 'YouTube did not answer. Try again in a moment.',
  bad_message: 'That did not work. Try again.',
};

let on = false;
let listeners = 0;
let joined = false;
let paused = false; // a game table ended listening; one tap comes back
let room = null; // the last `music` message
let results = null;
let searching = false;
let note = '';
let noteTimer = null;
let blocked = false;
let needsTap = false;

let offset = 0; // server time minus ours, ms
let bestRtt = Infinity;
let rounds = 0;

let apiTask = null;
let slot = null; // where the dock keeps the player
let player = null;
let ready = false;
let loadedId = null;
let tickTimer = null;
let tapTimer = null;
let lastSeek = 0;
let lastEnded = 0;

const watchers = new Set();
const changed = () => {
  for (const fn of [...watchers]) fn();
};

// The voice room also holds the socket open while the page is hidden, so both have a say.
const keep = () => hub.keepOpen(lounge.joined || lounge.joining || joined);
lounge.onChange(keep);

function say(text) {
  clearTimeout(noteTimer);
  note = text;
  if (text) noteTimer = setTimeout(() => say(''), NOTE_MS);
  changed();
}

function send(message) {
  say('');
  if (hub.send(message)) return true;
  say('Not connected. Try again in a moment.');
  return false;
}

// ---- clock

function askTime() {
  hub.send({ t: 'music.time', t0: Date.now() });
}

function syncClock() {
  bestRtt = Infinity;
  rounds = 0;
  askTime();
}

hub.on('music.time', (msg) => {
  const now = Date.now();
  const rtt = now - msg.t0;
  if (rtt < bestRtt) {
    bestRtt = rtt;
    offset = msg.at - (msg.t0 + now) / 2;
  }
  rounds += 1;
  if (rounds < TIME_ROUNDS) askTime();
  else apply();
});

const position = () => (room.playing ? room.pos + (Date.now() + offset - room.at) / 1000 : room.pos);

// ---- the player

function loadApi() {
  if (window.YT?.Player) return Promise.resolve();
  apiTask ??= new Promise((resolve, reject) => {
    window.onYouTubeIframeAPIReady = () => resolve();
    const script = el('script', { src: API_URL });
    script.onerror = () => {
      apiTask = null;
      script.remove();
      reject(new Error('youtube'));
    };
    document.head.append(script);
  });
  return apiTask;
}

function createPlayer() {
  const target = el('div');
  slot.replaceChildren(target);
  loadedId = room.current.id;
  const made = new window.YT.Player(target, {
    host: PLAYER_HOST,
    width: '100%',
    height: '100%',
    videoId: loadedId,
    playerVars: { playsinline: 1, autoplay: room.playing ? 1 : 0, start: Math.max(0, Math.floor(position())), origin: location.origin, rel: 0 },
    events: {
      onReady: () => {
        if (player !== made) return;
        ready = true;
        apply();
      },
      onStateChange: (event) => {
        if (player !== made) return;
        if (event.data === PLAYER.playing && needsTap) {
          needsTap = false;
          changed();
        }
        if (event.data === PLAYER.ended) sendEnded();
      },
      onError: (event) => {
        if (player !== made) return;
        blocked = true;
        needsTap = false;
        if (UNPLAYABLE.includes(event.data)) hub.send({ t: 'music.blocked', id: loadedId });
        changed();
      },
      onAutoplayBlocked: () => {
        if (player !== made) return;
        needsTap = true;
        changed();
      },
    },
  });
  player = made;
}

function destroyPlayer() {
  clearTimeout(tapTimer);
  const old = player;
  player = null;
  ready = false;
  loadedId = null;
  needsTap = false;
  blocked = false;
  old?.destroy();
  slot?.replaceChildren();
}

function sendEnded() {
  if (!room?.current || room.current.id !== loadedId || Date.now() - lastEnded < SEEK_GAP_MS) return;
  lastEnded = Date.now();
  hub.send({ t: 'music.ended', id: loadedId });
}

// A browser that refuses to start a video on its own leaves the player idle.
function watchAutoplay() {
  clearTimeout(tapTimer);
  tapTimer = setTimeout(() => {
    if (!ready || !room?.playing || blocked) return;
    const state = player.getPlayerState();
    if (state === PLAYER.playing || state === PLAYER.buffering || state === PLAYER.ended) return;
    needsTap = true;
    changed();
  }, AUTOPLAY_WAIT_MS);
}

// Brings the player in line with the room.
function apply() {
  if (!joined || !slot || !room || !window.YT?.Player) return;
  if (!room.current) {
    if (ready) player.stopVideo();
    loadedId = null;
    blocked = false;
    needsTap = false;
    changed();
    return;
  }
  if (!player) {
    createPlayer();
    watchAutoplay();
  } else if (ready && loadedId !== room.current.id) {
    loadedId = room.current.id;
    blocked = false;
    needsTap = false;
    lastEnded = 0;
    const video = { videoId: loadedId, startSeconds: Math.max(0, position()) };
    if (room.playing) {
      player.loadVideoById(video);
      watchAutoplay();
    } else player.cueVideoById(video);
  } else if (ready && !blocked) {
    const state = player.getPlayerState();
    if (!room.playing) {
      if (state === PLAYER.playing || state === PLAYER.buffering) player.pauseVideo();
    } else if (state !== PLAYER.playing && state !== PLAYER.buffering && position() < room.current.duration - 2) {
      player.playVideo();
      watchAutoplay();
    }
  }
  changed();
}

function tick() {
  if (!ready || blocked || !room?.current || room.current.id !== loadedId) return;
  const state = player.getPlayerState();
  if (state === PLAYER.ended) {
    sendEnded();
    return;
  }
  const target = position();
  if (!room.playing) {
    if (state === PLAYER.playing) player.pauseVideo();
  } else if (state !== PLAYER.playing) return;
  if (target < 0 || target >= room.current.duration) return;
  if (Math.abs(player.getCurrentTime() - target) > DRIFT_S && Date.now() - lastSeek > SEEK_GAP_MS) {
    lastSeek = Date.now();
    player.seekTo(target, true);
  }
}

function hear() {
  needsTap = false;
  if (ready) {
    player.seekTo(Math.max(0, position()), true);
    player.playVideo();
    watchAutoplay();
  }
  changed();
}

// ---- joining and leaving

function join() {
  if (joined || !on || !send({ t: 'music.join' })) return;
  joined = true;
  paused = false;
  room = null;
  keep();
  syncClock();
  tickTimer = setInterval(tick, TICK_MS);
  loadApi().then(apply, () => say('YouTube did not load. Check your connection, then leave and join again.'));
  changed();
}

function leave() {
  paused = false;
  if (!joined) {
    changed();
    return;
  }
  joined = false;
  hub.send({ t: 'music.leave' });
  clearInterval(tickTimer);
  destroyPlayer();
  room = null;
  results = null;
  searching = false;
  note = '';
  keep();
  changed();
}

export function leaveMusicForTable() {
  if (!joined) return;
  leave();
  paused = true;
  changed();
}

hub.on('hello', (msg) => {
  on = !!msg.music?.on;
  listeners = msg.music?.listeners || 0;
  // A new socket is not listening yet.
  if (joined && !on) leave();
  else if (joined) {
    hub.send({ t: 'music.join' });
    syncClock();
  }
  changed();
});

hub.on('status', (status) => {
  if (status === 'off' || status === 'unavailable' || status === 'private') {
    on = false;
    leave();
  }
  searching = false;
  changed();
});

hub.on('music', (msg) => {
  listeners = msg.listeners;
  if (joined) {
    room = msg;
    apply();
  }
  changed();
});

hub.on('music.results', (msg) => {
  searching = false;
  results = msg.results || [];
  changed();
});

hub.on('error', (msg) => {
  if (msg.code !== 'music_off' && !String(msg.re || '').startsWith('music.')) return;
  if (msg.re === 'music.ended' || msg.re === 'music.blocked') return;
  searching = false;
  if (msg.code === 'music_off') {
    on = false;
    leave();
  }
  say(ERRORS[msg.code] || ERRORS.bad_message);
});

// ---- pieces

// Redraws `node` on every change, and lets go once the node has left the page.
function follow(node, draw) {
  let shown = false;
  const update = () => {
    if (node.isConnected) shown = true;
    else if (shown) {
      watchers.delete(update);
      return;
    }
    draw();
  };
  watchers.add(update);
  setTimeout(() => {
    shown ||= node.isConnected;
  });
  draw();
}

const button = (text, onclick, cls = 'btn') => el('button', { type: 'button', class: cls, onclick }, text);

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

const length = (seconds) => {
  const s = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const tail = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${tail}` : `${m}:${tail}`;
};

const adder = (by) => store.peopleById.get(by)?.name || by;

function trackRow(track, extra, action) {
  return el('li', { class: 'music-track' },
    el('img', { src: track.thumb, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }),
    el('span', { class: 'music-text' },
      el('span', { class: 'music-title', text: track.title }),
      el('span', { class: 'muted small', text: [track.channel, length(track.duration), extra].filter(Boolean).join(' · ') })),
    action);
}

// Play or pause, and skip, for the card and the dock alike.
function transport() {
  const play = button('Play', () => send({ t: room?.playing ? 'music.pause' : 'music.play' }));
  const skip = button('Skip', () => room?.current && send({ t: 'music.skip', id: room.current.id }));
  return {
    nodes: [play, skip],
    draw() {
      play.hidden = skip.hidden = !room?.current;
      setText(play, room?.playing ? 'Pause' : 'Play');
    },
  };
}

// ---- the card on the Chat page

export function musicCard() {
  const count = el('span', { class: 'muted small' });
  const toggle = button('Join', () => (joined ? leave() : join()));
  const query = el('input', { type: 'search', class: 'input', maxlength: '500', 'aria-label': 'Search YouTube or paste a link', placeholder: 'Search or paste a YouTube link' });
  const find = el('button', { type: 'submit', class: 'btn' }, 'Search');
  const form = el('form', { class: 'music-search', role: 'search' }, query, find);
  const status = el('p', { class: 'muted small', role: 'status' });
  const found = el('ul', { class: 'music-list', 'aria-label': 'Search results' });
  const hide = button('Close results', () => {
    results = null;
    changed();
  }, 'btn btn-quiet');
  const now = el('p', { class: 'music-now' });
  const controls = transport();
  const clear = confirmButton('Clear', 'Confirm clear', () => send({ t: 'music.clear' }));
  const queueHead = el('h3', { class: 'music-head' });
  const queue = el('ul', { class: 'music-list', 'aria-label': 'Queue' });
  const body = el('div', { class: 'music-body' },
    form, status, found, hide, now,
    el('div', { class: 'music-controls' }, controls.nodes, clear),
    queueHead, queue);
  const error = el('p', { class: 'music-note small', role: 'alert' });
  const node = el('section', { class: 'music-card', 'aria-label': 'Listen together' },
    el('div', { class: 'music-card-head' }, el('h2', { text: 'Listen together' }), count),
    toggle, body, error,
    el('p', { class: 'muted small music-legal' }, 'Videos from YouTube. ',
      el('a', { href: 'https://www.youtube.com/t/terms', target: '_blank', rel: 'noopener' }, 'YouTube terms'), ' · ',
      el('a', { href: 'https://policies.google.com/privacy', target: '_blank', rel: 'noopener' }, 'Google privacy')));

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const value = query.value.trim();
    if (!value) return;
    if (LINK.test(value)) {
      const url = /^https?:\/\//i.test(value) ? value : `https://${value}`;
      if (send({ t: 'music.add', url })) query.value = '';
    } else if (send({ t: 'music.search', q: value.slice(0, 100) })) {
      searching = true;
      results = null;
      changed();
    }
  });

  let drawnResults;
  let drawnQueue;
  follow(node, () => {
    node.hidden = !on;
    node.classList.toggle('is-joined', joined);
    setText(count, `${listeners} listening`);
    setText(toggle, joined ? 'Leave' : 'Join');
    toggle.classList.toggle('btn-primary', !joined);
    toggle.disabled = !joined && hub.state.status !== 'open';
    body.hidden = !joined;
    setText(error, note);
    setText(status, searching ? 'Searching…' : results && !results.length ? 'Nothing found.' : '');
    status.hidden = !status.textContent;
    found.hidden = hide.hidden = !results?.length;
    if (results !== drawnResults) {
      drawnResults = results;
      found.replaceChildren(...(results || []).map((track) => trackRow(track, '',
        button('Add', () => send({ t: 'music.add', id: track.id })))));
    }
    const current = room?.current;
    setText(now, current ? `Now: ${current.title}` : room ? 'Nothing is playing. Add a song.' : 'Connecting…');
    controls.draw();
    clear.hidden = !hub.state.me?.admin || !current;
    const items = room?.queue || [];
    queueHead.hidden = !items.length;
    setText(queueHead, `Up next (${items.length})`);
    const key = JSON.stringify(items.map((item) => [item.key, adder(item.by)]));
    if (key !== drawnQueue) {
      drawnQueue = key;
      queue.replaceChildren(...items.map((item) => trackRow(item, `added by ${adder(item.by)}`,
        el('button', { type: 'button', class: 'btn', 'aria-label': `Remove ${item.title}`, onclick: () => send({ t: 'music.remove', key: item.key }) }, 'Remove'))));
    }
  });
  return node;
}

// ---- the dock: the player stays on screen on every page while you listen

export function mountMusicDock() {
  slot = el('div', { class: 'music-player' });
  const title = el('p', { class: 'music-title' });
  const warn = el('p', { class: 'music-note small', role: 'status' });
  const tap = button('Tap to hear', hear, 'btn btn-primary');
  const controls = transport();
  const panel = el('div', { class: 'music-panel' },
    slot, title, warn,
    el('div', { class: 'music-controls' }, tap, controls.nodes, button('Leave', leave)));
  const back = button('Listen together again', join, 'btn music-back');
  const dock = el('div', { class: 'music-dock', role: 'region', 'aria-label': 'Listen together', hidden: true }, panel, back);
  document.body.append(dock);

  // The page makes room for the dock with this height (music.css).
  new ResizeObserver(() => {
    if (dock.offsetHeight) document.body.style.setProperty('--music-h', `${dock.offsetHeight + 8}px`);
    else document.body.style.removeProperty('--music-h');
  }).observe(dock);

  const draw = () => {
    dock.hidden = !joined && !(paused && on);
    document.body.classList.toggle('in-music', joined);
    panel.hidden = !joined;
    back.hidden = joined;
    if (!joined) return;
    slot.hidden = !room?.current;
    setText(title, room?.current?.title || 'Nothing is playing. Add a song on the Chat page.');
    setText(warn, blocked ? 'This video can\'t be played here.' : note);
    warn.hidden = !warn.textContent;
    tap.hidden = !needsTap;
    controls.draw();
  };
  watchers.add(draw);
  draw();
}
