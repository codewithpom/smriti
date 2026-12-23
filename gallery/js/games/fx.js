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
}

// Each note: [start s, frequency Hz, length s, wave, end frequency]. 'noise' is filtered white noise.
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
  card: [[0, 0, .09, 'noise', 4500]],
  hit: [[0, 0, .1, 'noise', 900], [0, 150, .12, 'sine', 60]],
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

export function sound(name) {
  try {
    const notes = SOUNDS[name];
    if (!notes || muted()) return;
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) return;
    ctx ||= new Audio();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const now = ctx.currentTime;
    for (const [at, freq, len, wave, end] of notes) {
      const gain = ctx.createGain();
      const t = now + at;
      gain.gain.setValueAtTime(wave === 'noise' ? .22 : .09, t);
      gain.gain.exponentialRampToValueAtTime(.001, t + len);
      gain.connect(ctx.destination);
      let source;
      if (wave === 'noise') {
        const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * len), ctx.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
        source = ctx.createBufferSource();
        source.buffer = buffer;
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.value = end;
        source.connect(filter);
        filter.connect(gain);
      } else {
        source = ctx.createOscillator();
        source.type = wave;
        source.frequency.setValueAtTime(freq, t);
        if (end) source.frequency.exponentialRampToValueAtTime(end, t + len);
        source.connect(gain);
      }
      source.start(t);
      source.stop(t + len);
    }
  } catch { /* sound is optional */ }
}

// Effects are absolutely positioned inside the host, so the host must be a containing block.
function overlay(host, node, ms) {
  host.classList.add('fx-host');
  host.append(node);
  setTimeout(() => node.remove(), ms);
  return node;
}

export function confetti(host) {
  if (!host || reduced()) return;
  const box = el('div', { class: 'fx-confetti', 'aria-hidden': 'true' });
  for (let i = 0; i < 70; i++) {
    const bit = el('i');
    bit.style.left = `${Math.random() * 100}%`;
    bit.style.setProperty('--dx', `${(Math.random() - .5) * 140}px`);
    bit.style.setProperty('--turn', `${(Math.random() - .5) * 1440}deg`);
    bit.style.animationDelay = `${Math.random() * .5}s`;
    bit.style.animationDuration = `${1.4 + Math.random()}s`;
    box.append(bit);
  }
  overlay(host, box, 3000);
}

export function stamp(host, text, tone = 'gold') {
  if (!host) return;
  host.querySelector(':scope > .fx-stamp')?.remove();
  overlay(host, el('div', { class: `fx-stamp ${tone}`, role: 'status' }, el('span', { text })), 1500);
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
