// Shared game effects: sounds, confetti, slam stamps, meme stickers, avatars. Original art only.
import { el, ls, avatarUrl } from '../util.js';
import { personOf, playerName } from '../live.js';

export const reduced = () => {
  try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
};

const MUTE_KEY = 'games-muted';
let mutedNow = null;
export const muted = () => (mutedNow ??= ls.get(MUTE_KEY) === '1');
export function setMuted(value) {
  mutedNow = !!value;
  ls.set(MUTE_KEY, mutedNow ? '1' : '0');
  if (mutedNow) stopShots();
  syncBeds();
}

const BUZZ = { tap: 12, turn: [40, 60, 40], good: [25, 40, 60], bad: [120], huge: [60, 40, 60, 40, 200] };

export function buzz(pattern) {
  try {
    const steps = typeof pattern === 'string' ? BUZZ[pattern] : pattern;
    if (steps === undefined || muted() || reduced()) return;
    // Browsers refuse (and log a warning) before the first tap.
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
    navigator.vibrate?.(steps);
  } catch { /* vibration is optional */ }
}

// Each note: [start s, frequency Hz, length s, wave, end frequency, extra]. 'noise' is filtered white noise,
// where the end frequency is the filter's. Extra: level, attack s, q, filter type, to (filter glide), cut (lowpass Hz).
const SOUNDS = {
  pick: [[0, 520, .07, 'square', 780]],
  coin: [[0, 988, .08, 'square'], [.08, 1319, .28, 'square']],
  run: [[0, 392, .08, 'triangle'], [.08, 523, .12, 'triangle']],
  four: [[0, 523, .09, 'square'], [.09, 659, .09, 'square'], [.18, 784, .2, 'square']],
  six: [[0, 523, .08, 'sawtooth'], [.08, 659, .08, 'sawtooth'], [.16, 784, .08, 'sawtooth'], [.24, 1047, .4, 'sawtooth']],
  out: [[0, 330, .18, 'sawtooth', 220], [.2, 220, .4, 'sawtooth', 70]],
  win: [[0, 523, .12, 'square'], [.13, 523, .08, 'square'], [.22, 659, .12, 'square'], [.35, 784, .12, 'square'], [.48, 1047, .45, 'square']],
  lose: [[0, 392, .22, 'triangle'], [.24, 330, .22, 'triangle'], [.48, 262, .5, 'triangle', 196]],
  move: [[0, 240, .06, 'sine', 170]],
  capture: [[0, 0, .08, 'noise', 1800], [.03, 180, .16, 'square', 90]],
  dice: [[0, 0, .04, 'noise', 2500], [.08, 0, .04, 'noise', 3200], [.15, 0, .04, 'noise', 2000], [.24, 0, .07, 'noise', 2800]],
  card: [[0, 0, .07, 'noise', 3800, { to: 6500, q: .8 }], [.055, 0, .035, 'noise', 1600, { level: .18 }], [.055, 210, .05, 'sine', 120, { level: .06 }]],
  hit: [[0, 0, .1, 'noise', 900], [0, 150, .12, 'sine', 60]],
  tap: [[0, 660, .045, 'sine', 520, { level: .12 }], [0, 0, .015, 'noise', 3500, { level: .08 }]],
  // Your turn: two bell notes.
  turn: [[0, 659, .2, 'triangle', 0, { level: .14 }], [0, 1318, .14, 'sine', 0, { level: .05 }], [.13, 880, .4, 'triangle', 0, { level: .15 }], [.13, 1760, .25, 'sine', 0, { level: .05 }]],
  'card-slam': [[0, 0, .05, 'noise', 2600, { level: .5 }], [0, 170, .2, 'sine', 48, { level: .45 }], [.004, 0, .16, 'noise', 500, { level: .3, q: .7 }], [.05, 0, .12, 'noise', 5200, { level: .06 }]],
  shuffle: Array.from({ length: 11 }, (_, i) => [i * .042 + (i % 3) * .006, 0, .035, 'noise', 2600 + (i % 4) * 700, { level: .14 + (i % 2) * .06 }]),
  wood: [[0, 0, .025, 'noise', 2200, { level: .3, q: 3 }], [0, 410, .09, 'triangle', 330, { level: .2 }], [0, 940, .045, 'sine', 800, { level: .09 }]],
  'bat-soft': [[0, 0, .03, 'noise', 1500, { level: .25, q: 2 }], [0, 250, .1, 'triangle', 180, { level: .22 }], [0, 620, .05, 'sine', 480, { level: .07 }]],
  'bat-hard': [[0, 0, .035, 'noise', 3200, { level: .6, attack: .001 }], [0, 330, .16, 'triangle', 150, { level: .4 }], [0, 1180, .1, 'square', 900, { level: .07, cut: 3000 }], [0, 120, .2, 'sine', 55, { level: .35 }], [.03, 0, .3, 'noise', 900, { level: .1, attack: .08 }]],
  stumps: [0, .045, .1, .19].flatMap((at, i) => [[at, 0, .04, 'noise', 2400 + i * 300, { level: .3, q: 3 }], [at, 520 - i * 70, .13, 'triangle', 300 - i * 40, { level: .2 }]]).concat([[0, 140, .25, 'sine', 50, { level: .35 }]]),
  // A die rattling in the hand, then settling on the desk.
  die: [0, .06, .13, .19, .27].flatMap((at, i) => [[at, 0, .03, 'noise', 2200 + (i % 3) * 600, { level: .24, q: 4 }], [at, 700 + (i % 2) * 180, .03, 'triangle', 500, { level: .07 }]]),
  'die-land': [[0, 0, .035, 'noise', 1800, { level: .35, q: 3 }], [0, 190, .1, 'sine', 80, { level: .3 }], [.09, 0, .025, 'noise', 2600, { level: .18, q: 4 }], [.15, 0, .02, 'noise', 3000, { level: .09, q: 4 }]],
  // A finger flicking a pen: a snap and a short whoosh.
  flick: [[0, 0, .02, 'noise', 4200, { level: .4, attack: .001 }], [0, 900, .05, 'triangle', 300, { level: .12 }], [.02, 0, .17, 'noise', 700, { level: .14, attack: .06, to: 2800 }]],
  slide: [[0, 0, .28, 'noise', 1100, { level: .34, attack: .05, q: 1.5, to: 500 }], [0, 0, .24, 'noise', 3600, { level: .1, attack: .05 }]],
  scratch: [0, .07, .15].flatMap((at, i) => [[at, 0, .06, 'noise', i % 2 ? 4200 : 1800, { level: .5, q: 4, to: i % 2 ? 1800 : 4200 }]]),
  clock: [[0, 0, .018, 'noise', 3000, { level: .28, q: 8 }], [0, 1500, .035, 'square', 1200, { level: .04, cut: 2500 }], [0, 300, .05, 'sine', 220, { level: .08 }]],
  pop: [[0, 260, .09, 'sine', 900, { level: .2 }], [.01, 0, .02, 'noise', 2000, { level: .1 }]],
  // Brass chords and a cymbal.
  fanfare: [[0, .11, [523, 659]], [.13, .09, [523, 659]], [.25, .11, [523, 784]], [.4, .7, [659, 784, 1047]]].flatMap(([at, len, chord]) => chord.flatMap((hz) => [[at, hz, len, 'sawtooth', 0, { level: .06, attack: .02, cut: 2600 }], [at, hz / 2, len, 'square', 0, { level: .025, attack: .02, cut: 1400 }]])).concat([[.4, 0, .8, 'noise', 7000, { level: .1, attack: .02, type: 'highpass' }]]),
  // A whole class going "awww".
  groan: [196, 233, 277].map((hz, i) => [i * .02, hz, .9, 'sawtooth', hz * .66, { level: .07, attack: .12, cut: 900 }]).concat([[0, 0, .95, 'noise', 520, { level: .12, attack: .2, q: 2, to: 300 }]]),
  // One per reaction, named react-<id>.
  // Two claps and a cheerful ding.
  'react-gg': [[0, 0, .07, 'noise', 1500], [.13, 0, .07, 'noise', 1700], [.26, 784, .12, 'triangle'], [.36, 1047, .35, 'triangle']],
  // A puzzled "huh?" that slides up.
  'react-bro': [[0, 294, .14, 'sawtooth', 247], [.17, 262, .34, 'sawtooth', 587]],
  // Air horn.
  'react-clutch': [0, .15, .3].flatMap((at, i) => [466, 587, 698].map((hz) => [at, hz, i === 2 ? .55 : .12, 'sawtooth', hz * .98])),
  // Quack quack.
  'react-duck': [0, .2].flatMap((at) => [[at, 640, .15, 'sawtooth', 340], [at, 960, .13, 'square', 510]]),
  // Sad trombone.
  'react-rip': [[0, 311, .24, 'sawtooth', 300], [.26, 294, .24, 'sawtooth', 283], [.52, 277, .24, 'sawtooth', 267], [.78, 262, .8, 'sawtooth', 196]],
  // Whoosh, then crackles.
  'react-fire': [[0, 0, .25, 'noise', 500], [.08, 0, .3, 'noise', 1100], [.18, 0, .45, 'noise', 2200], [0, 160, .4, 'sawtooth', 640], [.45, 0, .03, 'noise', 5000], [.55, 0, .03, 'noise', 4000], [.62, 0, .03, 'noise', 5500]],
  // Ha ha ha ha ha.
  'react-lol': [660, 620, 580, 540, 500].flatMap((hz, i) => [[i * .12, hz, .09, 'triangle', hz * .75], [i * .12, 0, .04, 'noise', 1800]]),
  // Dun dun DUNNN.
  'react-sus': [[0, 220, .18, 'sawtooth'], [.24, 208, .18, 'sawtooth'], [.5, 165, .8, 'sawtooth', 156], [.5, 233, .8, 'sawtooth', 220]],
};
let ctx = null;
let bus = null;
let master = null;
let hiss = null;
let ducked = false;
const shots = new Set();
const MAX_SHOTS = 80;

// The shared context, made on the first sound after a tap. Everything goes bus (duck) -> master -> limiter.
function audio() {
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (muted() || !Audio) return null;
  if (!ctx) {
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return null;
    ctx = new Audio();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -8;
    limiter.knee.value = 4;
    limiter.ratio.value = 20;
    limiter.attack.value = .003;
    limiter.release.value = .2;
    master = ctx.createGain();
    bus = ctx.createGain();
    bus.gain.value = ducked ? .25 : 1;
    bus.connect(master);
    master.connect(limiter);
    limiter.connect(ctx.destination);
    hiss = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = hiss.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
  return ctx;
}

function biquad(type, frequency, q = 1) {
  const node = ctx.createBiquadFilter();
  node.type = type;
  node.frequency.value = frequency;
  node.Q.value = q;
  return node;
}

function loop(buffer) {
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  return source;
}

function playNote([at, freq, len, wave, end, extra = {}], pitch) {
  if (shots.size >= MAX_SHOTS) return;
  const { level = wave === 'noise' ? .22 : .09, attack = .004, q = 1, type = 'bandpass', to, cut } = extra;
  const t = ctx.currentTime + at;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(.001, t);
  gain.gain.exponentialRampToValueAtTime(level, t + attack);
  gain.gain.exponentialRampToValueAtTime(.001, t + len);
  gain.connect(bus);
  let source;
  let filter = null;
  if (wave === 'noise') {
    source = loop(hiss);
    filter = biquad(type, end * pitch, q);
    if (to) filter.frequency.exponentialRampToValueAtTime(to * pitch, t + len);
  } else {
    source = ctx.createOscillator();
    source.type = wave;
    source.frequency.setValueAtTime(freq * pitch, t);
    if (end) source.frequency.exponentialRampToValueAtTime(end * pitch, t + len);
    if (cut) filter = biquad('lowpass', cut);
  }
  if (filter) source.connect(filter).connect(gain);
  else source.connect(gain);
  shots.add(source);
  source.onended = () => {
    shots.delete(source);
    source.disconnect();
    filter?.disconnect();
    gain.disconnect();
  };
  source.start(t, wave === 'noise' ? Math.random() : 0);
  source.stop(t + len + .02);
}

export function sound(name) {
  try {
    const notes = SOUNDS[name];
    if (!notes || !audio()) return;
    // One pitch for the whole sound, so chords stay in tune while repeats differ.
    const pitch = 1 + (Math.random() - .5) * .07;
    for (const note of notes) playNote(note, pitch);
  } catch { /* sound is optional */ }
}

function stopShots() {
  for (const source of shots) {
    try { source.stop(); } catch { /* already stopped */ }
  }
}

// Continuous sound: what was asked for, and the nodes playing it now.
let crowdLevel = 0;
let beating = false;
let crowdBed = null;
let heartBed = null;

function startBed(sources, nodes, gain) {
  gain.connect(bus);
  for (const source of sources) source.start();
  sources[0].onended = () => {
    for (const node of [...sources, ...nodes, gain]) node.disconnect();
  };
  return { sources, gain };
}

function stopBed(bed, fade) {
  const t = ctx.currentTime;
  bed.gain.gain.cancelScheduledValues(t);
  bed.gain.gain.setValueAtTime(bed.gain.gain.value, t);
  bed.gain.gain.linearRampToValueAtTime(0, t + fade);
  for (const source of bed.sources) source.stop(t + fade + .02);
}

// A low murmur and a brighter chatter, each swelling slowly on its own.
function makeCrowd() {
  const gain = ctx.createGain();
  gain.gain.value = 0;
  const sources = [];
  const nodes = [];
  for (const [frequency, q, level, rate] of [[420, .8, 1, .23], [1150, 1.4, .45, .41]]) {
    const noise = loop(hiss);
    noise.playbackRate.value = .9 + Math.random() * .2;
    const band = biquad('bandpass', frequency, q);
    const layer = ctx.createGain();
    layer.gain.value = level;
    const wobble = ctx.createOscillator();
    wobble.frequency.value = rate;
    const depth = ctx.createGain();
    depth.gain.value = level * .3;
    wobble.connect(depth).connect(layer.gain);
    noise.connect(band).connect(layer).connect(gain);
    sources.push(noise, wobble);
    nodes.push(band, layer, depth);
  }
  return startBed(sources, nodes, gain);
}

// One "lub-dub" drawn into a buffer that loops, so no timer is needed.
function makeHeart() {
  const rate = ctx.sampleRate;
  const buffer = ctx.createBuffer(1, Math.round(rate * .86), rate);
  const data = buffer.getChannelData(0);
  for (const [at, hz, level] of [[0, 72, 1], [.22, 88, .7]]) {
    const from = Math.round(at * rate);
    for (let i = 0; i < rate * .18; i++) {
      const s = i / rate;
      const phase = 2 * Math.PI * hz * (s - s * s * 1.2);
      data[from + i] += level * Math.min(1, s / .008) * Math.exp(-s * 26) * (Math.sin(phase) + .4 * Math.sin(phase * 2));
    }
  }
  const gain = ctx.createGain();
  gain.gain.value = .32;
  return startBed([loop(buffer)], [], gain);
}

function syncBeds() {
  try {
    const silent = muted() || document.hidden;
    const wantCrowd = !silent && crowdLevel > 0;
    const wantHeart = !silent && beating;
    if (crowdBed && !wantCrowd) {
      stopBed(crowdBed, silent ? .03 : .8);
      crowdBed = null;
    }
    if (heartBed && !wantHeart) {
      stopBed(heartBed, .08);
      heartBed = null;
    }
    if (!(wantCrowd || wantHeart) || !audio()) return;
    if (wantCrowd) {
      crowdBed ||= makeCrowd();
      crowdBed.gain.gain.setTargetAtTime(.02 + crowdLevel * crowdLevel * .2, ctx.currentTime, .45);
    }
    if (wantHeart) heartBed ||= makeHeart();
  } catch { /* sound is optional */ }
}

export function crowd(level) {
  crowdLevel = Math.min(1, Math.max(0, Number(level) || 0));
  syncBeds();
}

export function heartbeat(on) {
  beating = !!on;
  syncBeds();
}

export function quiet() {
  crowdLevel = 0;
  beating = false;
  syncBeds();
}

export function duck(on) {
  ducked = !!on;
  if (ctx) bus.gain.setTargetAtTime(ducked ? .25 : 1, ctx.currentTime, .08);
}

if (globalThis.document) {
  document.addEventListener('visibilitychange', syncBeds);
  // A crowd or heartbeat asked for before the first tap starts with it.
  for (const tap of ['pointerup', 'keydown']) {
    document.addEventListener(tap, () => { if (crowdLevel || beating) syncBeds(); }, true);
  }
}

// Effects are absolutely positioned inside the host, so the host must be a containing block.
function overlay(host, node, ms) {
  host.classList.add('fx-host');
  host.append(node);
  setTimeout(() => node.remove(), ms);
  return node;
}

function confettiBox(height) {
  const box = el('div', { class: 'fx-confetti', 'aria-hidden': 'true' });
  box.style.setProperty('--fall', `${height + 30}px`);
  for (let i = 0; i < 60; i++) {
    const bit = el('i');
    bit.style.left = `${Math.random() * 100}%`;
    bit.style.setProperty('--dx', `${(Math.random() - .5) * 140}px`);
    bit.style.setProperty('--turn', `${(Math.random() - .5) * 1440}deg`);
    bit.style.animationDelay = `${Math.random() * .4}s`;
    bit.style.animationDuration = `${1 + Math.random() * .8}s`;
    box.append(bit);
  }
  return box;
}

export function confetti(host) {
  if (!host || reduced()) return;
  host.querySelector(':scope > .fx-confetti')?.remove();
  overlay(host, confettiBox(host.clientHeight), 2300);
}

const shaking = new WeakMap();

export function shake(host, strength = .5) {
  if (!host?.animate || reduced()) return;
  const power = Math.min(1, Math.max(0, strength));
  const reach = 2 + power * 12;
  const frames = [0, 1, -.85, .65, -.45, .25, -.1, 0].map((k, i) => ({ transform: `translate(${k * reach}px, ${(i % 2 ? -.4 : .4) * k * reach}px)` }));
  shaking.get(host)?.cancel();
  // 'add' keeps whatever transform the host already has.
  shaking.set(host, host.animate(frames, { duration: 220 + power * 280, composite: 'add' }));
}

const BURSTS = { ink: { count: 14, reach: 70, fall: 26 }, spark: { count: 12, reach: 90, fall: 0 }, dust: { count: 10, reach: 46, fall: -18 }, star: { count: 16, reach: 175, fall: 12 } };
const MAX_BITS = 24;

// x and y are CSS pixels from the host's top left corner; the middle when left out.
export function burst(host, { x, y, kind = 'spark', count } = {}) {
  if (!host?.animate || reduced()) return;
  const name = BURSTS[kind] ? kind : 'spark';
  const style = BURSTS[name];
  const box = el('div', { class: `fx-burst ${name}`, 'aria-hidden': 'true' });
  box.style.left = x === undefined ? '50%' : `${x}px`;
  box.style.top = y === undefined ? '50%' : `${y}px`;
  const total = Math.min(MAX_BITS, Math.max(1, Math.round(count ?? style.count)));
  for (let i = 0; i < total; i++) {
    const bit = el('i');
    const angle = (i + Math.random() * .7) / total * 2 * Math.PI;
    const far = style.reach * (.5 + Math.random() * .5);
    const size = .6 + Math.random() * .8;
    const to = `translate(${Math.cos(angle) * far}px, ${Math.sin(angle) * far + style.fall}px)`;
    const turn = name === 'spark' ? angle : (Math.random() - .5) * 3;
    box.append(bit);
    bit.animate([
      { transform: `translate(0, 0) rotate(${turn}rad) scale(${size})`, opacity: 1 },
      { opacity: 1, offset: .55 },
      { transform: `${to} rotate(${turn}rad) scale(${size * (name === 'dust' ? 1.8 : .5)})`, opacity: 0 },
    ], { duration: 420 + Math.random() * 260, easing: 'cubic-bezier(.15, .7, .4, 1)', fill: 'both' });
  }
  const old = host.querySelectorAll(':scope > .fx-burst');
  if (old.length > 2) old[0].remove();
  overlay(host, box, 750);
}

// Moments: one on screen at a time. At most one of each level waits, the newest one.
const LENGTH = { small: 650, medium: 1100, huge: 1800 };
const RANK = { huge: 0, medium: 1, small: 2 };
const TONES = { good: 'good', bad: 'bad', neutral: 'neutral', gold: 'neutral' };
let showing = null;
let waiting = [];

export function moment(host, text, { level = 'medium', tone = 'neutral' } = {}) {
  if (!host) return;
  const item = { host, text, level: LENGTH[level] ? level : 'medium', tone };
  waiting = waiting.filter((other) => other.level !== item.level && !(item.level === 'huge' && other.level === 'small'));
  waiting.push(item);
  waiting.sort((a, b) => RANK[a.level] - RANK[b.level]);
  // A huge one does not wait behind a chip, and nothing waits behind a board that is gone.
  if (showing && ((item.level === 'huge' && showing.level === 'small') || !showing.host.isConnected)) {
    clearTimeout(showing.timer);
    showing.node.remove();
    showing = null;
  }
  if (!showing) nextMoment();
}

function nextMoment() {
  showing = null;
  let item = waiting.shift();
  while (item && !item.host.isConnected) item = waiting.shift();
  if (!item) return;
  const { host, level, tone, text } = item;
  const named = TONES[tone];
  const kind = { small: 'fx-chip', medium: 'fx-stamp', huge: 'fx-huge' }[level];
  const word = el('span', { class: 'fx-word', text });
  const node = el('div', { class: `${kind} ${named || 'custom'}`, role: 'status' }, word);
  if (!named) node.style.setProperty('--fx-tone', tone);
  const still = reduced();
  if (level === 'huge') {
    const flash = el('i', { class: 'fx-flash', 'aria-hidden': 'true' });
    node.prepend(flash);
    if (!still) {
      node.append(confettiBox(host.clientHeight));
      flash.animate([{ opacity: 0 }, { opacity: .95, offset: .1 }, { opacity: .25, offset: .4 }, { opacity: .45 }], { duration: LENGTH.huge, fill: 'both' });
    }
  }
  host.classList.add('fx-host');
  host.append(node);
  animateMoment(node, word, level, still);
  if (!still && level === 'medium') burst(host, { kind: 'star' });
  if (!still && level === 'huge') shake(host, .8);
  showing = { host, level, node, timer: setTimeout(() => { node.remove(); nextMoment(); }, LENGTH[level]) };
}

function animateMoment(node, word, level, still) {
  const duration = LENGTH[level];
  node.animate([{ opacity: 0 }, { opacity: 1, offset: still ? .12 : .06 }, { opacity: 1, offset: .85 }, { opacity: 0 }], { duration, fill: 'both' });
  if (still) return;
  const frames = {
    small: [{ transform: 'translateY(10px) scale(.6)' }, { transform: 'translateY(0) scale(1.1)', offset: .25 }, { transform: 'translateY(0) scale(1)', offset: .4 }, { transform: 'translateY(-14px) scale(1)' }],
    medium: [{ transform: 'scale(2.6) rotate(8deg)' }, { transform: 'scale(.94) rotate(-8deg)', offset: .18 }, { transform: 'scale(1) rotate(-6deg)', offset: .28 }, { transform: 'scale(1) rotate(-6deg)', offset: .85 }, { transform: 'scale(.85) translateY(-18px) rotate(-6deg)' }],
    huge: [{ transform: 'scale(.2) rotate(-14deg)' }, { transform: 'scale(1.18) rotate(3deg)', offset: .16 }, { transform: 'scale(.96) rotate(-4deg)', offset: .24 }, { transform: 'scale(1) rotate(-3deg)', offset: .32 }, { transform: 'scale(1.08) rotate(-3deg)' }],
  }[level];
  word.animate(frames, { duration, fill: 'both' });
}

export function stamp(host, text, tone = 'gold') {
  moment(host, text, { level: 'medium', tone });
}

export const REACTIONS = [
  { id: 'gg', label: 'GG', face: '🤝' },
  { id: 'bro', label: 'Bro??', face: '🤨' },
  { id: 'clutch', label: 'Clutch', face: '😎' },
  { id: 'duck', label: 'Duck', face: '🦆' },
  { id: 'rip', label: 'RIP', face: '💀' },
  { id: 'fire', label: 'Fire', face: '🔥' },
  { id: 'lol', label: 'LOL', face: '😂' },
  { id: 'sus', label: 'Sus', face: '👀' },
];

const INK = '#1d1233';
// Shapes: [tag, attributes]. Paths and circles default to an ink outline.
const c = (cx, cy, r, fill, extra) => ['circle', { cx, cy, r, fill, ...extra }];
const p = (d, fill = 'none', extra) => ['path', { d, fill, ...extra }];
const dot = (x, y, r = 4) => c(x, y, r, INK, { stroke: 'none' });
const STICKERS = {
  gg: ['GG WP', [
    c(50, 52, 38, '#7ee081'),
    p('M28 45q8-10 16 0'), p('M56 45q8-10 16 0'),
    p('M30 62q20 24 40 0z', '#fff'),
    p('M50 3l5 10 11 1-8 8 2 11-10-6-10 6 2-11-8-8 11-1z', '#ffd23f'),
  ]],
  bro: ['BRO??', [
    c(50, 52, 38, '#ffd23f'),
    p('M24 32q10-8 22-2'), p('M56 40h22'),
    c(36, 47, 9, '#fff'), dot(38, 47), c(66, 50, 6, '#fff'), dot(66, 50, 3),
    p('M36 74q14-8 30-2'),
  ]],
  clutch: ['CLUTCH!', [
    c(50, 52, 38, '#5ec8ff'),
    p('M17 40h66l-4 8q-4 10-15 10t-14-13h0q-3 13-14 13T21 48z', INK),
    p('M26 45l8-2M60 45l8-2', 'none', { stroke: '#fff' }),
    p('M36 70q18 10 30-6'),
    p('M80 6l-12 20h10l-8 18 22-26H81l9-12z', '#ffd23f'),
  ]],
  duck: ['QUACK. ZERO.', [
    c(50, 50, 36, '#ffe45c'),
    p('M50 14q-2-12 10-12-8 4-2 12'),
    dot(37, 40, 5), dot(63, 40, 5),
    p('M25 62q25-20 50 0-10 8-25 8t-25-8z', '#ff9f2e'),
    p('M30 66q20 26 40 0-20 8-40 0z', '#ff7a1a'),
  ]],
  rip: ['RIP', [
    p('M20 90V42q0-32 30-32t30 32v48z', '#c9c4d8'),
    p('M32 38l12 12M44 38L32 50M56 38l12 12M68 38L56 50'),
    p('M36 72q14-12 28 0'),
    p('M8 90h84'), p('M14 90q-2-12 4-16 0 10 6 16', '#7ee081'),
  ]],
  fire: ['ON FIRE', [
    p('M50 4q6 20 22 30 2-10 8-14 14 28 6 48-8 26-36 26T14 68Q8 46 26 26q0 12 8 18Q30 20 50 4z', '#ff6b35'),
    p('M50 44q22 18 20 32t-20 14q-18 0-20-14t20-32z', '#ffd23f', { stroke: 'none' }),
    dot(40, 68), dot(60, 68), p('M40 78q10 9 20 0'),
  ]],
  lol: ['LMAOO', [
    c(50, 52, 38, '#ffd23f'),
    p('M26 36l18 8-18 8'), p('M74 36l-18 8 18 8'),
    p('M26 60h48q-4 24-24 24T26 60z', '#8f1d4f'),
    p('M38 78q12-10 24 0-12 9-24 0z', '#ff6fa5', { stroke: 'none' }),
    p('M22 52q-20 12-10 22 12 4 10-22zM78 52q20 12 10 22-12 4-10-22z', '#5ec8ff'),
  ]],
  sus: ['SUS...', [
    c(50, 52, 38, '#b58cff'),
    p('M22 42h24M54 42h24'),
    p('M22 46q12 14 24 0z', '#fff'), p('M54 46q12 14 24 0z', '#fff'), dot(40, 49), dot(72, 49),
    p('M38 74h24'),
  ]],
};

const SVG = 'http://www.w3.org/2000/svg';
function svg(tag, attrs, ...kids) {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...kids);
  return node;
}

export function sticker(id) {
  const [caption, shapes] = STICKERS[id] || STICKERS.sus;
  const art = svg('svg', { viewBox: '0 0 100 100', 'aria-hidden': 'true', stroke: INK, 'stroke-width': 4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
    ...shapes.map(([tag, attrs]) => svg(tag, attrs)));
  return el('span', { class: `fx-sticker fx-sticker-${STICKERS[id] ? id : 'sus'}` }, art, el('span', { class: 'fx-caption', text: caption }));
}

const COLOURS = ['#d6246e', '#6b3fd4', '#0b7fab', '#2f7d32', '#b45309', '#c2321f'];

export function avatar(player, size = 40) {
  const person = personOf(player);
  const name = playerName(player);
  const key = String(player?.uid || player?.pid || name);
  const hash = [...key].reduce((h, ch) => (h * 31 + ch.codePointAt(0)) >>> 0, 7);
  const initials = name.trim().split(/\s+/).slice(0, 2).map((s) => s[0]).join('').toUpperCase() || '?';
  const box = el('span', { class: 'fx-avatar', title: name, role: 'img', 'aria-label': name });
  box.style.width = box.style.height = `${size}px`;
  box.style.fontSize = `${Math.round(size * .38)}px`;
  box.style.background = COLOURS[hash % COLOURS.length];
  if (!person?.avatar) { box.textContent = initials; return box; }
  const image = el('img', { src: avatarUrl(person.avatar), alt: '', decoding: 'async' });
  image.addEventListener('error', () => { box.textContent = initials; }, { once: true });
  box.append(image);
  return box;
}

export function flyReaction(host, id, name) {
  if (!host || !REACTIONS.some((r) => r.id === id)) return;
  const node = el('div', { class: 'fx-fly', 'aria-hidden': 'true' }, sticker(id), name ? el('span', { class: 'fx-who', text: name }) : null);
  node.style.left = `${8 + Math.random() * 62}%`;
  overlay(host, node, 2400);
  sound(`react-${id}`);
}

const SIDE_COLOURS = ['--g-pink', '--g-sky', '--g-lime', '--g-sun'];
const INTRO_MS = 1600;
const FACES = 4;

function versusSide(side, index, size) {
  const players = side.players || [];
  const alone = players.length === 1 && playerName(players[0]) === side.name;
  const faces = players.slice(0, FACES).map((player) => el('span', { class: 'fx-face' },
    avatar(player, size), alone ? null : el('span', { class: 'fx-face-name', text: playerName(player) })));
  const node = el('span', { class: 'fx-side' },
    el('span', { class: 'fx-side-faces' }, ...faces, players.length > FACES ? el('span', { class: 'fx-more', text: `+${players.length - FACES}` }) : null),
    el('span', { class: 'fx-side-name', text: side.name }));
  node.style.setProperty('--side', `var(${SIDE_COLOURS[index % SIDE_COLOURS.length]})`);
  return node;
}

// An extra line under the next intros, such as the head to head record. Empty clears it.
let versusNote = '';
export function setVersusNote(text) {
  versusNote = text || '';
}

// The intro before a match: 2 sides face each other, 3 to 8 sit in rows. A tap skips it.
export function versus(host, sides, line) {
  if (!host || !sides?.length) return Promise.resolve();
  host.querySelector(':scope > .fx-versus')?.click();
  const duel = sides.length === 2;
  const size = duel ? 56 : sides.length > 4 ? 38 : 48;
  const cells = sides.map((side, i) => versusSide(side, i, size));
  const vs = el('span', { class: 'fx-vs', text: 'VS' });
  const grid = el('span', { class: duel ? 'fx-sides duel' : 'fx-sides' }, ...(duel ? [cells[0], vs, cells[1]] : cells));
  if (!duel) grid.style.setProperty('--columns', sides.length <= 3 ? sides.length : Math.ceil(sides.length / 2));
  const node = el('button', { type: 'button', class: 'fx-versus', 'aria-label': `${sides.map((side) => side.name).join(' versus ')}. ${line || ''} Tap to skip.` },
    duel ? null : vs, grid, line ? el('span', { class: 'fx-versus-line', text: line }) : null,
    versusNote ? el('span', { class: 'fx-versus-line', text: versusNote }) : null);
  host.classList.add('fx-host');
  host.append(node);
  node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, fill: 'backwards' });
  if (!reduced()) {
    cells.forEach((cell, i) => {
      const from = duel ? `translateX(${i ? 120 : -120}%)` : 'translateY(60px) scale(.5)';
      cell.animate([{ transform: from, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 420, delay: duel ? 80 : 80 + i * 60, easing: 'cubic-bezier(.2, 1.3, .4, 1)', fill: 'backwards' });
    });
    vs.animate([{ transform: 'scale(3) rotate(20deg)', opacity: 0 }, { transform: 'scale(1) rotate(-8deg)', opacity: 1 }], { duration: 300, delay: 450, easing: 'cubic-bezier(.2, 1.4, .4, 1)', fill: 'backwards' });
  }
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      node.remove();
      resolve();
    };
    const timer = setTimeout(done, INTRO_MS);
    node.addEventListener('click', done, { once: true });
  });
}

// The end of a match, as a node to put where the caller wants it (not an overlay).
export function podium({ title, places = [], awards = [] }) {
  const step = ({ player, rank, line }, i) => el('li', { class: `fx-step spot-${i + 1}` },
    avatar(player, i ? 44 : 58),
    el('span', { class: 'fx-name', text: playerName(player) }),
    el('span', { class: 'fx-line', text: line || '' }),
    el('span', { class: 'fx-block', text: String(rank) }));
  const row = ({ player, rank, line }) => el('li', {},
    el('b', { text: String(rank) }),
    avatar(player, 22),
    el('span', { class: 'fx-name', text: playerName(player) }),
    el('span', { class: 'fx-line', text: line || '' }));
  const award = (won) => el('li', { class: 'fx-award' },
    el('strong', { text: won.title }),
    el('span', { class: 'fx-name', text: playerName(won.player) }),
    el('span', { class: 'fx-line', text: won.line || '' }));
  return el('div', { class: 'fx-podium' },
    title ? el('h3', { class: 'fx-podium-title', text: title }) : null,
    places.length ? el('ol', { class: 'fx-steps' }, ...places.slice(0, 3).map(step)) : null,
    places.length > 3 ? el('ol', { class: 'fx-rest' }, ...places.slice(3).map(row)) : null,
    awards.length ? el('ul', { class: 'fx-awards' }, ...awards.slice(0, 3).map(award)) : null);
}
