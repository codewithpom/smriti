// Pen fight on a school desk. The server simulates each flick; this file only draws and replays it.
import { el, plural } from '../util.js';
import { avatar, burst, buzz, confetti, heartbeat, moment, podium, quiet, reduced, shake, sound, versus } from './fx.js';
import { closeSheets } from './shell.js';

// Table and pen sizes match the server simulation.
const WIDTH = 100;
const HEIGHT = 60;
const HALF = 7;
const MAX_FLICKS = 60;
// Floor drawn around the desk, so a fallen pen has somewhere to go.
const PAD = 8;
// Dragging, in CSS pixels: how close a finger must be to pick up the pen, and how close to it cancels.
const GRAB_PIXELS = 30;
const CANCEL_PIXELS = 30;
// The server sends a frame every five steps of 1/120 s.
const FRAME_MS = 1000 / 24;
const SLOW_RATE = 0.3;
const ZOOM = 1.55;
const FALL_MS = 700;
const WOBBLE_MS = 700;
const END_DELAY_MS = 1500;
// A pen this close to an edge is teetering.
const EDGE = 5;
const MAX_SPLATS = 8;
const INKS = ['#c4123a', '#1557b8'];
const COLOURS = [['#e0223f', '#8d0f26'], ['#1f6fe0', '#0c3a86']];
const DESKS = ['classroom', 'exam'];

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const isOff = (pen) => pen.x < 0 || pen.x > WIDTH || pen.y < 0 || pen.y > HEIGHT;
const edgeGap = (pen) => Math.min(pen.x, WIDTH - pen.x, pen.y, HEIGHT - pen.y);
const degrees = (radians) => (radians * 180) / Math.PI;
const radians = (angle) => (angle * Math.PI) / 180;

function svg(tag, attrs, ...kids) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs || {})) node.setAttribute(key, value);
  node.append(...kids);
  return node;
}

function hashOf(text) {
  return [...String(text)].reduce((hash, letter) => (hash * 31 + letter.codePointAt(0)) >>> 0, 7);
}

// The same numbers on every phone, so everyone sees the same ink.
function seeded(seed) {
  let state = seed || 1;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

function closestOn(pen, x, y) {
  const ax = Math.cos(pen.a);
  const ay = Math.sin(pen.a);
  const along = clamp((x - pen.x) * ax + (y - pen.y) * ay, -HALF, HALF);
  return { x: pen.x + ax * along, y: pen.y + ay * along };
}

// Where two pens are nearest, for placing the ink.
function contactPoint([one, two]) {
  let best = null;
  for (let t = -HALF; t <= HALF; t += 1) {
    const x = one.x + Math.cos(one.a) * t;
    const y = one.y + Math.sin(one.a) * t;
    const other = closestOn(two, x, y);
    const gap = Math.hypot(other.x - x, other.y - y);
    if (!best || gap < best.gap) best = { gap, x: (x + other.x) / 2, y: (y + other.y) / 2 };
  }
  return best;
}

function framePens(frames, position) {
  const low = Math.floor(position);
  const high = Math.min(low + 1, frames.length - 1);
  const part = position - low;
  const mix = (i) => frames[low][i] + (frames[high][i] - frames[low][i]) * part;
  return [0, 3].map((i) => ({ x: mix(i), y: mix(i + 1), a: mix(i + 2) }));
}

// What happens during one flick: the hit, who falls when, and the moments worth slowing down for.
function readFlick(view) {
  const { frames } = view;
  const last = frames.length - 1;
  const pensAt = frames.map((_, i) => framePens(frames, i));
  const flicker = 1 - view.current;
  const target = view.current;
  const moved = (frame, seat) => [0, 1, 2].some((i) => frames[frame][seat * 3 + i] !== frames[0][seat * 3 + i]);
  const touch = frames.findIndex((_, i) => moved(i, 0) && moved(i, 1));
  let hit = null;
  if (touch >= 0) {
    const travelled = pensAt.slice(touch, touch + 4).map((pens, i) => {
      const before = pensAt[Math.max(0, touch + i - 1)][target];
      return Math.hypot(pens[target].x - before.x, pens[target].y - before.y);
    });
    hit = {
      frame: touch,
      strength: clamp(Math.max(...travelled) / 3, 0.15, 1),
      ...contactPoint(framePens(frames, Math.max(0, touch - 0.5))),
    };
  }
  const falls = [0, 1].map((seat) => {
    if (!view.out[seat]) return null;
    const frame = pensAt.findIndex((pens) => isOff(pens[seat]));
    return frame < 0 ? last : frame;
  });
  const teeters = [0, 1].filter((seat) => !view.out[seat] && moved(last, seat) && edgeGap(view.pens[seat]) < EDGE);
  const slows = [];
  for (const seat of [0, 1]) {
    if (falls[seat] !== null) slows.push({ seat, from: falls[seat] - 5, to: falls[seat] + 2 });
    else if (teeters.includes(seat)) {
      let arrive = last;
      while (arrive > 0 && edgeGap(pensAt[arrive - 1][seat]) < EDGE) arrive -= 1;
      slows.push({ seat, from: arrive - 2, to: Math.min(last, arrive + 6) });
    }
  }
  return { frames, pensAt, flicker, hit, falls, teeters, slows };
}

// ---- the desks, in table units

function doodle(x, y, ...kids) {
  return svg('g', { class: 'px-doodle', 'data-x': x, 'data-y': y }, ...kids);
}

const scribble = (d, extra) => svg('path', { d, class: 'px-pencil', ...extra });

function word(text, size, x = 0, y = 0) {
  const node = svg('text', { x, y, 'font-size': size, 'text-anchor': 'middle', class: 'px-word' });
  node.textContent = text;
  return node;
}

function classroomArt() {
  const grain = Array.from({ length: 30 }, (_, i) => {
    let d = `M0 ${i * 2 + 1}`;
    for (let x = 10; x <= WIDTH; x += 10) d += ` L${x} ${(i * 2 + 1 + Math.sin(x * 0.07 + i * 1.7) * 0.9).toFixed(2)}`;
    return d;
  }).join(' ');
  return [
    svg('path', { d: grain, class: 'px-grain' }),
    svg('path', { d: 'M0 20H100M0 40H100', class: 'px-joint' }),
    scribble('M58 6l9 3M60 5l8 6M30 52l12-2M44 26l5 7M90 34l-7 4'),
    doodle(14, 46, scribble('M-2-5v10M2-5v10M-5-2h10M-5 2h10M-4.5-4.5l2 2M-2.5-4.5l-2 2M3 3l2 2M5 3l-2 2'), svg('circle', { r: 1.2, class: 'px-pencil' })),
    doodle(86, 13, scribble('M0-5L1.5-1.5 5-1.5 2.2 1 3.2 4.6 0 2.5-3.2 4.6-2.2 1-5-1.5-1.5-1.5Z')),
    doodle(13, 14, svg('circle', { cy: -3.5, r: 1.8, class: 'px-pencil' }), scribble('M0-1.7V3M-3 0h6M0 3l-2.5 3M0 3l2.5 3')),
    doodle(84, 45, word('2 + 2 = 5', 4), scribble('M-9 2.5q9 2 18 0')),
    doodle(50, 14, word('no cheating!!', 3.4)),
    doodle(50, 46, scribble('M-7 0l14-5-4 9-3-3Z M0 1l7-6')),
  ];
}

function examArt() {
  return [
    svg('rect', { x: 4, y: 4, width: 92, height: 52, rx: 1.5, class: 'px-inlay' }),
    scribble('M24 22l8 2M66 44l10-3M40 50l5 3M72 8l-6 5'),
    doodle(83, 45, svg('rect', { x: -12, y: -4.5, width: 24, height: 9, rx: 1, class: 'px-slip' }), word('ROLL No. ____', 2.9, 0, 1)),
    doodle(17, 14, svg('rect', { x: -11, y: -4, width: 22, height: 8, rx: 1, class: 'px-pencil' }), word('SILENCE', 3.6, 0, 1.3)),
    doodle(16, 46, ...[-6, -2, 2, 6].map((x, i) => svg('circle', { cx: x, r: 1.5, class: i === 2 ? 'px-filled' : 'px-pencil' })), word('Q.7', 2.8, 0, -3)),
    doodle(82, 14, svg('circle', { r: 6, class: 'px-pencil', 'stroke-dasharray': '2 1' }), scribble('M-1 0h2M0-1v2M0 0l4.2-4.2')),
    doodle(50, 14, word('all the best :)', 3.4)),
    doodle(50, 46, word('(a² + b²) = ?', 3.2)),
  ];
}

function makeDesk(kind) {
  return svg('g', { class: `px-desk ${kind}` },
    svg('rect', { x: 1, y: 2.4, width: WIDTH, height: HEIGHT, rx: 3, class: 'px-cast' }),
    svg('rect', { x: -0.9, y: -0.9, width: WIDTH + 1.8, height: HEIGHT + 1.8, rx: 3, class: 'px-rim' }),
    svg('rect', { x: 0, y: 0, width: WIDTH, height: HEIGHT, rx: 2, class: 'px-top' }),
    ...(kind === 'exam' ? examArt() : classroomArt()),
    ...[[2.5, 2.5], [WIDTH - 2.5, 2.5], [2.5, HEIGHT - 2.5], [WIDTH - 2.5, HEIGHT - 2.5]]
      .map(([cx, cy]) => svg('circle', { cx, cy, r: 0.8, class: 'px-screw' })));
}

function makeSplat(x, y, ink, seed) {
  const random = seeded(seed);
  const drops = Array.from({ length: 9 }, () => {
    const angle = random() * Math.PI * 2;
    const far = 1.6 + random() * 3.6;
    return svg('circle', { cx: x + Math.cos(angle) * far, cy: y + Math.sin(angle) * far, r: 0.25 + random() * 0.65 });
  });
  return svg('g', { class: 'px-splat', fill: ink }, svg('circle', { cx: x, cy: y, r: 1.4 + random() * 0.6 }), ...drops);
}

function makePen(seat) {
  const [main, dark] = COLOURS[seat];
  const rect = (x, y, width, height, rx, fill) => svg('rect', { x, y, width, height, rx, fill });
  const shadow = svg('g', { class: 'px-shade' }, rect(-HALF - 0.8, -1.3, HALF * 2 + 1.8, 2.6, 1.3, '#000'));
  const glow = svg('path', { d: `M${-HALF} 0H${HALF}`, class: 'px-glow' });
  const digit = svg('text', { 'text-anchor': 'middle', 'font-size': 2, class: 'px-digit', fill: dark }, String(seat + 1));
  const body = svg('g', null,
    rect(-HALF - 0.4, -1.3, HALF * 2 - 1.8, 2.6, 0.6, main),
    rect(-HALF - 1, -1.1, 1.2, 2.2, 0.5, dark),
    rect(1.2, -1.5, 4, 3, 0.6, '#20232e'),
    svg('path', { d: `M5.2-1.2L${HALF + 0.6}-.3V.3L5.2 1.2Z`, fill: '#e4e8f0' }),
    rect(HALF + 0.4, -0.3, 0.9, 0.6, 0.2, dark),
    rect(-HALF, -2, 5.4, 0.6, 0.3, '#eef1f7'),
    rect(-HALF + 0.4, -0.9, HALF * 2 - 3.4, 0.45, 0.2, '#ffffff8c'),
    svg('circle', { cx: -1.8, cy: 0, r: 1.25, fill: '#fff' }),
    digit);
  const danger = svg('circle', { r: HALF + 2.5, class: 'px-danger' });
  const node = svg('g', { class: 'px-pen' }, shadow, svg('g', null, glow, body));
  return { node, shadow, piece: node.lastChild, glow, digit, danger };
}

export function mount(host, { send, nameOf, ui }) {
  let message = null;
  let seen = 0;            // flicks already shown
  let replay = null;
  let request = 0;
  let drag = null;
  let aim = null;          // the flick being lined up: { angle, power, offset }
  let wasMine = false;
  let over = false;        // the result has been dealt with
  let showEnd = false;
  let endTimer = null;
  let rotation = -90;      // degrees the desk is turned on screen
  let deskKind = null;
  let spokenKey = '';
  let watched = false;     // seen every flick, so the awards may count them
  let story = '';          // what the last flick did, in words
  const stats = [{ hits: 0, teeters: 0 }, { hits: 0, teeters: 0 }];
  const keys = new Map();
  const listening = new AbortController();
  const { signal } = listening;

  // ---- the page

  const view = () => message.view;
  const bottomSeat = () => message?.you ?? 0;
  const player = (seat) => message.players?.[seat] || { label: `Seat ${seat + 1}` };
  const seatName = (seat) => {
    if (seat === message.you) return 'You';
    return message.players?.[seat] ? nameOf(message.players[seat]) : `Seat ${seat + 1}`;
  };
  const owner = (seat) => (seat === message.you ? 'your' : `${seatName(seat)}'s`);
  const isMine = () => Boolean(message?.view?.pens)
    && message.you !== null
    && !message.result
    && !replay
    && message.turn?.includes(message.you);

  function makePlate() {
    const face = el('span', { class: 'px-face' });
    const name = el('b', { class: 'px-name' });
    const lives = el('span', { class: 'px-lives' });
    const turn = el('span', { class: 'px-turn' });
    const node = el('div', { class: 'px-plate' }, face, el('span', { class: 'px-who' }, name, lives), turn);
    return { node, face, name, lives, turn };
  }

  const topPlate = makePlate();
  const bottomPlate = makePlate();

  const pens = [makePen(0), makePen(1)];
  const deskLayer = svg('g');
  const splats = svg('g');
  const trails = svg('g');
  const aimLayer = svg('g', { class: 'px-aim' });
  const camera = svg('g', null, deskLayer, splats, trails,
    pens[0].danger, pens[1].danger, pens[0].node, pens[1].node, aimLayer);
  const world = svg('g', null, camera);
  const picture = svg('svg', { class: 'px-scene', 'aria-hidden': 'true', preserveAspectRatio: 'xMidYMid meet' }, world);
  const powerText = el('b', {});
  const powerBar = el('i', {});
  const hud = el('div', { class: 'px-hud', hidden: true, 'aria-hidden': 'true' }, powerText, el('span', { class: 'px-meter' }, powerBar));
  const arena = el('div', { class: 'px-arena', role: 'application' }, picture, hud);

  const hint = el('span', { class: 'px-hint' });
  const count = el('span', { class: 'px-count' });
  const foot = el('p', { class: 'px-foot' }, hint, count);
  const end = el('div', { class: 'px-end', hidden: true });
  const spoken = el('p', { class: 'px-sr', role: 'status' });
  const root = el('section', { class: 'px' }, topPlate.node, arena, bottomPlate.node, foot, end, spoken);
  host.append(root);

  // ---- the keyboard and slider way to play

  function slider(label, min, max, value, unit) {
    const output = el('output', null, `${value}${unit}`);
    const input = el('input', { type: 'range', min, max, step: 1, value, 'aria-label': label });
    input.value = String(value);
    const set = (next) => {
      input.value = String(Math.round(next));
      output.textContent = `${input.value}${unit}`;
    };
    input.addEventListener('input', () => {
      set(Number(input.value));
      aimFromSliders();
    }, { signal });
    const row = el('label', { class: 'px-slider' }, el('span', null, label), input, output);
    return { row, input, set };
  }

  // Direction is as seen on screen: 0 is straight up the desk, positive is to the right.
  const direction = slider('Direction', -180, 180, 0, '°');
  const power = slider('Power', 5, 100, 40, '%');
  const offset = slider('Hit point', -100, 100, 0, '%');
  const flickButton = el('button', { type: 'button', class: 'px-flick' }, 'Flick!');
  const controls = el('div', { class: 'px-controls' },
    el('p', null, 'On the desk you can also use the arrow keys, comma and full stop for the hit point, and Enter to flick.'),
    direction.row, power.row, offset.row, flickButton);
  flickButton.addEventListener('click', () => {
    aimFromSliders();
    closeSheets();
    flick(aim);
  }, { signal });
  if (ui) ui.sheet('pen-aim', { icon: '🎯', label: 'Aim with sliders', content: controls });
  const fine = ui ? null : el('details', { class: 'px-fine' }, el('summary', null, 'Aim with sliders'), controls);
  if (fine) root.append(fine);

  const straight = () => -90 - rotation;

  function aimFromSliders() {
    if (!isMine()) return;
    aim = {
      angle: radians(((Number(direction.input.value) + straight() + 540) % 360) - 180),
      power: Number(power.input.value) / 100,
      offset: Number(offset.input.value) / 100,
    };
    drawAim();
  }

  function setSliders(move) {
    direction.set(((degrees(move.angle) - straight() + 540) % 360) - 180);
    power.set(move.power * 100);
    offset.set(move.offset * 100);
  }

  function flick(move) {
    if (!isMine() || !move) return;
    sound('pick');
    send(move);
    aim = null;
    drawAim();
  }

  // ---- drawing

  function once(id, key, build) {
    if (keys.get(id) === key) return;
    keys.set(id, key);
    build();
  }

  // Turns the desk so your pen is nearest you, standing up on a tall board and lying down on a wide one.
  function layout() {
    if (!message) return;
    const width = arena.clientWidth;
    const height = arena.clientHeight;
    if (!width || !height) return;
    const long = WIDTH + PAD * 2;
    const short = HEIGHT + PAD * 2;
    const tall = Math.min(width / short, height / long) > Math.min(width / long, height / short);
    const seat = bottomSeat();
    // The sliders speak in screen directions, so they are re-read when the desk turns.
    const tableAngle = radians(Number(direction.input.value) + straight());
    rotation = tall ? (seat ? 90 : -90) : (seat ? 180 : 0);
    const [boxWidth, boxHeight] = tall ? [short, long] : [long, short];
    picture.setAttribute('viewBox', `${WIDTH / 2 - boxWidth / 2} ${HEIGHT / 2 - boxHeight / 2} ${boxWidth} ${boxHeight}`);
    world.setAttribute('transform', `rotate(${rotation} ${WIDTH / 2} ${HEIGHT / 2})`);
    for (const node of deskLayer.querySelectorAll('.px-doodle')) {
      node.setAttribute('transform', `translate(${node.dataset.x} ${node.dataset.y}) rotate(${-rotation})`);
    }
    direction.set(((degrees(tableAngle) - straight() + 540) % 360) - 180);
    drawPens();
    drawAim();
  }

  function placePen(seat, pen, fall, wobble) {
    const { node, shadow, piece, digit, danger } = pens[seat];
    // A fallen pen tumbles and shrinks towards the floor, and ends exactly where the server left it.
    const angle = degrees(pen.a) + Math.sin(fall * Math.PI) * 50 + wobble;
    const size = 1 - 0.34 * fall;
    const lift = 0.9 + Math.sin(fall * Math.PI) * 4;
    const turn = radians(rotation);
    const dx = Math.sin(turn) * lift;
    const dy = Math.cos(turn) * lift;
    shadow.setAttribute('transform', `translate(${pen.x + dx} ${pen.y + dy}) rotate(${angle}) scale(${size})`);
    piece.setAttribute('transform', `translate(${pen.x} ${pen.y}) rotate(${angle}) scale(${size})`);
    digit.setAttribute('transform', `translate(-1.8 0) rotate(${-angle - rotation}) translate(0 .72)`);
    node.classList.toggle('is-down', fall > 0.6);
    danger.setAttribute('cx', pen.x);
    danger.setAttribute('cy', pen.y);
    danger.classList.toggle('is-on', !replay && !fall && edgeGap(pen) < EDGE);
  }

  function drawPens(now = performance.now()) {
    if (!message?.view?.pens) return;
    const moving = replay ? framePens(replay.frames, replay.position) : view().pens;
    moving.forEach((pen, seat) => {
      let fall = view().out[seat] ? 1 : 0;
      let wobble = 0;
      if (replay) {
        fall = replay.fellAt[seat] === null ? 0 : clamp((now - replay.fellAt[seat]) / FALL_MS, 0, 1);
        if (replay.wobbleAt !== null && replay.teeters.includes(seat)) {
          const age = clamp((now - replay.wobbleAt) / WOBBLE_MS, 0, 1);
          wobble = Math.sin(age * Math.PI * 6) * (1 - age) * 9;
        }
      }
      placePen(seat, pen, fall, wobble);
    });
  }

  function drawAim() {
    const mine = isMine();
    pens.forEach((pen, seat) => pen.glow.classList.toggle('is-on', mine && seat === message.you));
    const move = mine ? aim : null;
    const cancelling = Boolean(mine && drag && !drag.move && drag.pulled);
    hud.hidden = !(move || cancelling);
    aimLayer.replaceChildren();
    if (!mine) return;
    const pen = view().pens[message.you];
    const reach = (drag ? drag.offset : move?.offset ?? 0) * HALF;
    const from = { x: pen.x + Math.cos(pen.a) * reach, y: pen.y + Math.sin(pen.a) * reach };
    if (drag) {
      aimLayer.append(svg('circle', { cx: from.x, cy: from.y, r: CANCEL_PIXELS / drag.scale, class: `px-ring${cancelling ? ' is-on' : ''}` }));
    }
    if (drag?.move) {
      aimLayer.append(
        svg('path', { d: `M${from.x} ${from.y}L${drag.at.x} ${drag.at.y}`, class: 'px-pull' }),
        svg('circle', { cx: drag.at.x, cy: drag.at.y, r: 2.2, class: 'px-knob' }));
    }
    hud.classList.toggle('is-cancel', cancelling);
    hud.classList.toggle('is-low', Boolean(drag) && drag.screenY < 0.5);
    if (cancelling) {
      powerText.textContent = 'Let go to cancel';
      powerBar.style.width = '0%';
      return;
    }
    if (!move) return;
    const length = 8 + move.power * 26;
    const thick = 0.6 + move.power * 0.9;
    const colour = `hsl(${Math.round(120 * (1 - move.power))} 95% 46%)`;
    aimLayer.append(svg('path', {
      d: `M2-.4L${length}-${thick}V-${thick + 1.6}L${length + 4.5} 0 ${length} ${thick + 1.6}V${thick}L2 .4Z`,
      transform: `translate(${from.x} ${from.y}) rotate(${degrees(move.angle)})`,
      fill: colour,
      class: 'px-arrow',
    }), svg('circle', { cx: from.x, cy: from.y, r: 1, class: 'px-knob' }));
    powerText.textContent = `Power ${Math.round(move.power * 100)}%${Math.abs(move.offset) > 0.35 ? ', spin' : ''}`;
    powerBar.style.width = `${Math.round(move.power * 100)}%`;
    powerBar.style.background = colour;
  }

  function renderPlate(plate, seat) {
    const joined = message.players?.[seat];
    once(plate === topPlate ? 'top' : 'bottom', `${seat}|${joined?.uid}|${joined?.pid}|${message.you}`, () => {
      plate.face.replaceChildren(joined ? avatar(joined, 34) : '');
      plate.name.textContent = seatName(seat);
    });
    const out = !replay && view().out[seat];
    const current = !replay && !message.result && view().current === seat;
    plate.node.className = `px-plate s${seat}${current ? ' is-turn' : ''}${out ? ' is-out' : ''}`;
    let lives = '1 pen left';
    if (out) lives = 'No pens left';
    else if (!replay && edgeGap(view().pens[seat]) < EDGE) lives = '1 pen left, on the edge!';
    plate.lives.textContent = lives;
    plate.turn.textContent = current ? (seat === message.you ? 'Your flick' : 'Flicking') : '';
  }

  function hintText() {
    if (replay) return replay.slow ? 'Ooh...' : '';
    if (message.result) return '';
    if (isMine()) return drag ? 'Let go to flick. Slide back to cancel.' : 'Drag back from your pen, then let go.';
    return `${seatName(view().current)} is aiming...`;
  }

  function render() {
    const mine = isMine();
    if (!mine) {
      aim = null;
      drag = null;
    }
    if (mine && !wasMine) {
      const me = view().pens[message.you];
      const them = view().pens[1 - message.you];
      setSliders({ angle: Math.atan2(them.y - me.y, them.x - me.x), power: 0.4, offset: 0 });
    }
    wasMine = mine;
    const ended = Boolean(message.result) && showEnd;
    for (const node of [topPlate.node, arena, bottomPlate.node, foot]) node.hidden = ended;
    end.hidden = !ended;
    root.classList.toggle('is-revealing', Boolean(message.result) && !showEnd);
    root.classList.toggle('is-mine', Boolean(mine));
    arena.classList.toggle('is-aiming', Boolean(mine));
    arena.setAttribute('aria-label', mine
      ? 'Your flick. Left and right aim, up and down set power, comma and full stop move the hit point, Enter flicks, Escape cancels.'
      : 'Pen fight desk');
    arena.tabIndex = mine ? 0 : -1;
    for (const input of [direction.input, power.input, offset.input, flickButton]) input.disabled = !mine;
    if (fine) fine.hidden = !mine;
    renderPlate(topPlate, 1 - bottomSeat());
    renderPlate(bottomPlate, bottomSeat());
    hint.textContent = hintText();
    count.textContent = `Flick ${Math.min(MAX_FLICKS, view().flicks + (message.result || replay ? 0 : 1))} of ${MAX_FLICKS}`;
    if (ended) renderEnd();
    else layout();
    speak();
  }

  // One line for screen readers, once the desk has come to rest.
  function speak() {
    if (replay) return;
    const winner = message.result?.winners?.[0];
    let next = isMine() ? 'Your flick.' : `${seatName(view().current)} to flick.`;
    if (message.result) next = winner === undefined ? 'Draw.' : `${seatName(winner)} won.`;
    const key = `${view().flicks}|${next}`;
    if (key === spokenKey) return;
    spokenKey = key;
    spoken.textContent = `${story} ${next}`.trim();
  }

  // ---- what a flick does

  function screenPoint(x, y) {
    const matrix = camera.getScreenCTM();
    if (!matrix) return {};
    const point = new DOMPoint(x, y).matrixTransform(matrix);
    const box = root.getBoundingClientRect();
    return { x: point.x - box.left, y: point.y - box.top };
  }

  function addSplat(flickNumber, { flicker, hit }) {
    splats.append(makeSplat(hit.x, hit.y, INKS[flicker], hashOf(`${message.id}:${flickNumber}`)));
    while (splats.childElementCount > MAX_SPLATS) splats.firstChild.remove();
  }

  function clack(plan) {
    addSplat(view().flicks, plan);
    stats[plan.flicker].hits += 1;
    sound('wood');
    if (plan.hit.strength > 0.55) sound('hit');
    buzz([Math.round(20 + plan.hit.strength * 60)]);
    shake(arena, plan.hit.strength);
    burst(root, { ...screenPoint(plan.hit.x, plan.hit.y), kind: 'spark', count: Math.round(6 + plan.hit.strength * 10) });
  }

  function fallMoment(plan, seat) {
    const mine = seat === message.you;
    sound('out');
    sound(mine ? 'groan' : 'react-gg');
    buzz(mine ? 'bad' : 'good');
    const pen = view().pens[seat];
    burst(root, { ...screenPoint(pen.x, pen.y), kind: 'dust' });
    const both = view().out[0] && view().out[1];
    if (both) moment(root, 'DOUBLE DROP!', { level: 'huge', tone: 'gold' });
    else if (seat !== plan.flicker) moment(root, 'KNOCKED OFF!', { level: 'huge', tone: mine ? 'bad' : 'gold' });
    else moment(root, 'OOPS!', { level: 'medium', tone: 'bad' });
  }

  function teeterMoment(plan) {
    for (const seat of plan.teeters) stats[seat].teeters += 1;
    sound('clock');
    buzz('tap');
    moment(root, 'On the edge!', { level: 'small', tone: 'gold' });
  }

  function storyOf(plan) {
    const parts = [`${seatName(plan.flicker)} flicked.`];
    if (plan.hit) parts.push(`It hit ${owner(1 - plan.flicker)} pen.`);
    for (const seat of [0, 1]) {
      if (view().out[seat]) parts.push(`${seat === message.you ? 'Your' : `${seatName(seat)}'s`} pen fell off.`);
      else if (plan.teeters.includes(seat)) parts.push(`${seat === message.you ? 'Your' : `${seatName(seat)}'s`} pen is on the edge.`);
    }
    return parts.join(' ');
  }

  // Dotted paths, so the flick can be understood without watching it move.
  function drawTrails(plan) {
    trails.replaceChildren(...[0, 1].flatMap((seat) => {
      const points = plan.pensAt.map((list) => list[seat]);
      const first = points[0];
      const last = points[points.length - 1];
      if (first.x === last.x && first.y === last.y) return [];
      return [svg('path', {
        d: `M${points.map((pen) => `${pen.x} ${pen.y}`).join('L')}`,
        stroke: INKS[seat],
        class: 'px-trail',
      }), svg('path', {
        d: `M${first.x - Math.cos(first.a) * HALF} ${first.y - Math.sin(first.a) * HALF}L${first.x + Math.cos(first.a) * HALF} ${first.y + Math.sin(first.a) * HALF}`,
        stroke: INKS[seat],
        class: 'px-ghost',
      })];
    }));
  }

  // Shows the outcome of a flick at once.
  function snap(plan) {
    if (plan.hit) addSplat(view().flicks, plan);
    if (document.hidden) return;
    if (reduced()) drawTrails(plan);
    if (plan.hit) sound('wood');
    for (const seat of [0, 1]) {
      if (plan.falls[seat] !== null) fallMoment(plan, seat);
    }
    if (plan.teeters.length) teeterMoment(plan);
  }

  // ---- replay

  function stopReplay() {
    cancelAnimationFrame(request);
    request = 0;
    if (replay) heartbeat(false);
    replay = null;
    camera.removeAttribute('transform');
  }

  // Ends a replay early; whatever it had not reached yet still leaves its ink.
  function skipReplay() {
    if (replay?.hit && !replay.clacked) addSplat(seen, replay);
    stopReplay();
  }

  function startReplay(plan) {
    replay = {
      ...plan,
      position: 0,
      last: null,
      clacked: false,
      fellAt: [null, null],
      slow: false,
      wobbleAt: null,
      zoom: 1,
      focus: null,
    };
    sound('flick');
    sound('slide');
    if (plan.flicker === message.you) buzz('tap');
    request = requestAnimationFrame(step);
  }

  function step(now) {
    const last = replay.frames.length - 1;
    const elapsed = Math.min(now - (replay.last ?? now), 50);
    replay.last = now;
    const window = replay.slows.find(({ from, to }) => replay.position >= from && replay.position < to);
    replay.position = Math.min(last, replay.position + (elapsed / FRAME_MS) * (window ? SLOW_RATE : 1));
    if (Boolean(window) !== replay.slow) {
      replay.slow = Boolean(window);
      heartbeat(replay.slow);
      hint.textContent = hintText();
    }
    if (replay.hit && !replay.clacked && replay.position >= replay.hit.frame - 0.5) {
      replay.clacked = true;
      clack(replay);
    }
    const list = framePens(replay.frames, replay.position);
    for (const seat of [0, 1]) {
      if (replay.fellAt[seat] !== null || replay.falls[seat] === null || replay.position < replay.falls[seat]) continue;
      replay.fellAt[seat] = now;
      fallMoment(replay, seat);
    }
    if (replay.position >= last && replay.wobbleAt === null && replay.teeters.length) {
      replay.wobbleAt = now;
      teeterMoment(replay);
    }

    if (window) replay.focus = list[window.seat];
    const ease = Math.min(1, elapsed / 130);
    replay.zoom += ((window ? ZOOM : 1) - replay.zoom) * ease;
    if (replay.focus) {
      // Zooming about the pen itself keeps it where it is on screen, however close to the edge.
      const { x, y } = replay.focus;
      camera.setAttribute('transform', `translate(${x} ${y}) scale(${replay.zoom}) translate(${-x} ${-y})`);
    }
    drawPens(now);

    const falling = replay.fellAt.some((at) => at !== null && now - at < FALL_MS);
    const wobbling = replay.wobbleAt !== null && now - replay.wobbleAt < WOBBLE_MS;
    if (replay.position < last || falling || wobbling || replay.zoom > 1.02) {
      request = requestAnimationFrame(step);
      return;
    }
    stopReplay();
    finish(END_DELAY_MS);
    render();
  }

  // ---- the end

  function awards() {
    const { flicks, out, pens: rest, current } = view();
    const winner = message.result.winners?.[0];
    const list = [];
    // Someone gave up before a pen moved: there is nothing to give a prize for.
    if (!flicks) return list;
    const give = (seat, title, line) => {
      if (list.length < 3) list.push({ title, player: player(seat), line });
    };
    if (winner === undefined) {
      give(0, 'Unbreakable', `Still on the desk after ${plural(flicks, 'flick')}`);
      give(1, 'Unshakeable', 'Never gave up');
      return list;
    }
    const loser = 1 - winner;
    if (out[0] && out[1]) give(loser, 'Full send', 'Both pens left the desk');
    else if (out[loser] && current !== loser) give(loser, 'Free fall', 'Jumped off without any help');
    if (out[loser] && flicks <= 4) give(winner, 'Speedrunner', `Done in ${plural(flicks, 'flick')}`);
    if (!out[winner] && edgeGap(rest[winner]) < EDGE + 2) give(winner, 'Edge walker', 'Won right by the edge');
    if (watched) {
      for (const seat of [loser, winner]) {
        if (stats[seat].teeters) give(seat, 'Cliffhanger', `Hung on the edge ${plural(stats[seat].teeters, 'time')}`);
      }
      const sharp = stats[0].hits >= stats[1].hits ? 0 : 1;
      if (stats[sharp].hits > 1) give(sharp, 'Sharpshooter', plural(stats[sharp].hits, 'hit'));
    }
    if (flicks >= 10) give(loser, 'Tough pen', `Lasted ${plural(flicks, 'flick')}`);
    if (!list.length) give(winner, 'Desk boss', 'Last pen standing');
    return list;
  }

  function renderEnd() {
    once('end', `${message.you}|${message.players?.map((joined) => joined?.uid).join()}`, () => {
      const winner = message.result.winners?.[0];
      const { out, flicks } = view();
      const lineFor = (seat) => {
        if (out[seat]) return 'fell off';
        if (winner !== undefined && seat !== winner) return 'left the game';
        return 'still on the desk';
      };
      const order = winner === undefined ? [0, 1] : [winner, 1 - winner];
      const places = order.map((seat, i) => ({ player: player(seat), rank: winner === undefined ? 1 : i + 1, line: lineFor(seat) }));
      let title = 'Draw';
      if (winner !== undefined) title = winner === message.you ? 'You win!' : `${seatName(winner)} wins`;
      end.className = `px-end${winner === undefined ? '' : ` s${winner}`}`;
      end.replaceChildren(
        podium({ title, places, awards: awards() }),
        el('p', { class: 'px-finals', text: flicks ? `Over after ${plural(flicks, 'flick')}` : 'Over before the first flick' }));
    });
  }

  // The result is only announced once the flick has played out.
  function finish(delay) {
    if (!message.result || over) return;
    over = true;
    quiet();
    const reveal = () => {
      showEnd = true;
      const winner = message.result.winners?.[0];
      if (message.you !== null && winner !== message.you) sound('lose');
      else {
        sound('win');
        confetti(root);
      }
      render();
    };
    if (delay && !document.hidden) endTimer = setTimeout(reveal, delay);
    else reveal();
  }

  // ---- drag to flick

  function tablePoint(event) {
    const matrix = world.getScreenCTM();
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return { x: point.x, y: point.y, scale: Math.hypot(matrix.a, matrix.b) };
  }

  function dropDrag() {
    drag = null;
    aim = null;
    drawAim();
    hint.textContent = hintText();
  }

  arena.addEventListener('pointerdown', (event) => {
    if (!isMine() || !event.isPrimary || event.button !== 0) return;
    const point = tablePoint(event);
    const pen = view().pens[message.you];
    const near = closestOn(pen, point.x, point.y);
    if (Math.hypot(point.x - near.x, point.y - near.y) * point.scale > GRAB_PIXELS) return;
    event.preventDefault();
    arena.setPointerCapture(event.pointerId);
    const along = (near.x - pen.x) * Math.cos(pen.a) + (near.y - pen.y) * Math.sin(pen.a);
    // The pull that gives full power: shorter on a small board.
    const full = CANCEL_PIXELS + clamp(Math.min(arena.clientWidth, arena.clientHeight) * 0.3, 60, 110);
    drag = { id: event.pointerId, offset: clamp(along / HALF, -1, 1), scale: point.scale, full, move: null, pulled: false };
    aim = null;
    drawAim();
    hint.textContent = hintText();
  }, { signal });

  arena.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const point = tablePoint(event);
    const pen = view().pens[message.you];
    const fromX = pen.x + Math.cos(pen.a) * drag.offset * HALF;
    const fromY = pen.y + Math.sin(pen.a) * drag.offset * HALF;
    const pull = Math.hypot(point.x - fromX, point.y - fromY) * drag.scale;
    const box = arena.getBoundingClientRect();
    drag.screenY = (event.clientY - box.top) / box.height;
    drag.at = point;
    drag.pulled ||= pull > CANCEL_PIXELS;
    // Pulled back like a catapult: the pen goes the other way.
    drag.move = pull <= CANCEL_PIXELS ? null : {
      angle: Math.atan2(fromY - point.y, fromX - point.x),
      power: clamp((pull - CANCEL_PIXELS) / (drag.full - CANCEL_PIXELS), 0.05, 1),
      offset: drag.offset,
    };
    aim = drag.move;
    drawAim();
  }, { signal });

  arena.addEventListener('pointerup', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const { move } = drag;
    dropDrag();
    if (!move) return;
    setSliders(move);
    flick(move);
  }, { signal });

  arena.addEventListener('pointercancel', dropDrag, { signal });

  const KEY_STEPS = {
    ArrowLeft: [direction, -5],
    ArrowRight: [direction, 5],
    ArrowUp: [power, 5],
    ArrowDown: [power, -5],
    ',': [offset, -20],
    '.': [offset, 20],
  };

  arena.addEventListener('keydown', (event) => {
    if (!isMine() || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Escape' && (aim || drag)) {
      event.preventDefault();
      dropDrag();
      return;
    }
    if ((event.key === 'Enter' || event.key === ' ') && !event.repeat) {
      event.preventDefault();
      if (aim) flick(aim);
      else aimFromSliders();
      return;
    }
    const change = KEY_STEPS[event.key];
    if (!change) return;
    event.preventDefault();
    const [control, amount] = change;
    let value = Number(control.input.value) + amount;
    if (control === direction) value = ((value + 540) % 360) - 180;
    control.set(clamp(value, Number(control.input.min), Number(control.input.max)));
    aimFromSliders();
    spoken.textContent = `Direction ${direction.input.value}, power ${power.input.value} percent, hit point ${offset.input.value}.`;
  }, { signal });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden || !replay) return;
    skipReplay();
    finish(0);
    render();
  }, { signal });

  const observer = new ResizeObserver(() => layout());
  observer.observe(arena);

  function intro() {
    const sides = [0, 1].map((seat) => ({
      name: nameOf(player(seat)),
      players: [player(seat)],
    }));
    versus(root, sides, 'Knock the other pen off the desk');
  }

  function update(next) {
    if (!next?.view?.pens) return;
    const first = message === null;
    message = next;
    const { flicks, frames } = view();
    const kind = DESKS[hashOf(message.id) % DESKS.length];
    if (kind !== deskKind) {
      deskKind = kind;
      deskLayer.replaceChildren(makeDesk(kind));
    }
    if (first) {
      // Joining midway shows the pens where they are.
      seen = flicks;
      watched = flicks === 0;
      over = Boolean(message.result);
      showEnd = over;
    } else if (flicks !== seen) {
      // States that pile up, or arrive unseen, are not acted out: only the last one is shown.
      const busy = replay && replay.position < replay.frames.length - 5;
      const inStep = flicks === seen + 1;
      skipReplay();
      trails.replaceChildren();
      seen = flicks;
      if (!inStep) watched = false;
      if (inStep && frames.length > 1) {
        const plan = readFlick(view());
        story = storyOf(plan);
        if (busy || document.hidden || reduced()) {
          snap(plan);
          finish(document.hidden ? 0 : END_DELAY_MS);
        } else startReplay(plan);
      }
    }
    if (!replay) finish(0);
    render();
    if (first && flicks === 0 && !message.result && ui && !document.hidden) intro();
  }

  return {
    update,
    destroy() {
      stopReplay();
      clearTimeout(endTimer);
      listening.abort();
      observer.disconnect();
      quiet();
      root.remove();
    },
  };
}
