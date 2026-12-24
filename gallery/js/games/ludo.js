// Ludo: the board with the players at its corners, a die that tumbles over it and tokens that hop.
// Each seat has its own colour, token shape and token number.
import { el, plural } from '../util.js';
import { avatar, buzz, burst, confetti, moment, podium, reduced, shake, sound, versus } from './fx.js';

const NS = 'http://www.w3.org/2000/svg';
const SAFE = new Set([0, 8, 13, 21, 26, 34, 39, 47]);
const SHAPES = ['circle', 'square', 'triangle', 'diamond'];
const MARKS = ['●', '■', '▲', '◆'];
const HOLLOW = ['○', '□', '△', '◇'];
const COLOUR_NAMES = ['red', 'blue', 'green', 'orange'];
// The 52 ring squares as [column, row], clockwise from the first seat's start square.
const RING = [
  [1, 6], [2, 6], [3, 6], [4, 6], [5, 6], [6, 5], [6, 4], [6, 3], [6, 2], [6, 1], [6, 0], [7, 0], [8, 0],
  [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [9, 6], [10, 6], [11, 6], [12, 6], [13, 6], [14, 6], [14, 7], [14, 8],
  [13, 8], [12, 8], [11, 8], [10, 8], [9, 8], [8, 9], [8, 10], [8, 11], [8, 12], [8, 13], [8, 14], [7, 14], [6, 14],
  [6, 13], [6, 12], [6, 11], [6, 10], [6, 9], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8], [0, 7], [0, 6],
];
const COLUMNS = [
  [[1, 7], [2, 7], [3, 7], [4, 7], [5, 7]],
  [[7, 1], [7, 2], [7, 3], [7, 4], [7, 5]],
  [[13, 7], [12, 7], [11, 7], [10, 7], [9, 7]],
  [[7, 13], [7, 12], [7, 11], [7, 10], [7, 9]],
];
const YARDS = [[0, 0], [9, 0], [9, 9], [0, 9]];
const HOMES = [[6.6, 7.5], [7.5, 6.6], [8.4, 7.5], [7.5, 8.4]];
const PIPS = { 1: [5], 2: [1, 9], 3: [1, 5, 9], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] };
// Cube rotation that brings each face to the front.
const FACE_TURN = { 1: [0, 0], 2: [-90, 0], 3: [0, -90], 4: [0, 90], 5: [90, 0], 6: [0, 180] };

const HOP_MS = 150;
const LONGEST_MOVE_MS = 1100;
const FLING_MS = 650;
// The die leaves the dock, lands on the board at DIE_LAND_MS and is back at DIE_MS.
const DIE_LAND_MS = 620;
const DIE_MS = 1100;
// States closer together than this are shown without animation.
const RUSH_MS = 200;
const END_PAUSE_MS = 1400;
// A tap this near a token (CSS pixels) picks it, so the target is at least 44px across.
const TAP_REACH = 24;

function shape(tag, attrs, ...kids) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  node.append(...kids);
  return node;
}

function tokenShape(quad, cls, grow = 1) {
  const kind = SHAPES[quad];
  const r = (n) => n * grow;
  if (kind === 'circle') return shape('circle', { cx: 0, cy: 0, r: r(0.42), class: cls });
  if (kind === 'square') return shape('rect', { x: r(-0.38), y: r(-0.38), width: r(0.76), height: r(0.76), rx: 0.12, class: cls });
  if (kind === 'triangle') return shape('path', { d: `M0 ${r(-0.5)}L${r(0.5)} ${r(0.36)}H${r(-0.5)}Z`, class: cls });
  return shape('path', { d: `M0 ${r(-0.52)}L${r(0.52)} 0L0 ${r(0.52)}L${r(-0.52)} 0Z`, class: cls });
}

function starPath(cx, cy, outer, inner, points = 5) {
  let d = '';
  for (let i = 0; i < points * 2; i += 1) {
    const r = i % 2 ? inner : outer;
    const a = (i * Math.PI) / points - Math.PI / 2;
    d += `${i ? 'L' : 'M'}${(cx + Math.cos(a) * r).toFixed(3)} ${(cy + Math.sin(a) * r).toFixed(3)}`;
  }
  return `${d}Z`;
}

const shapeAt = (quad, x, y, grow, cls) => shape('g', { transform: `translate(${x} ${y})` }, tokenShape(quad, cls, grow));

function drawBase(svg, quads) {
  svg.append(shape('rect', { x: 0, y: 0, width: 15, height: 15, rx: 0.5, class: 'lx-paper' }));
  YARDS.forEach(([x, y], quad) => {
    const unused = quads.includes(quad) ? '' : ' unused';
    const group = shape('g', { class: `lx-home q${quad}${unused}`, 'data-quad': quad });
    group.append(
      shape('rect', { x: x + 0.12, y: y + 0.12, width: 5.76, height: 5.76, rx: 0.8, class: 'lx-yard' }),
      shape('rect', { x: x + 0.9, y: y + 0.9, width: 4.2, height: 4.2, rx: 1.2, class: 'lx-pad' }),
      shapeAt(quad, x + 3, y + 3, 1.3, 'lx-badge'));
    for (let i = 0; i < 4; i += 1) {
      group.append(shape('circle', { cx: x + 2 + (i % 2) * 2, cy: y + 2 + Math.floor(i / 2) * 2, r: 0.62, class: 'lx-nest' }));
    }
    svg.append(group);
  });
  RING.forEach(([x, y], i) => {
    const start = i % 13 === 0 ? ` lx-start q${i / 13}` : '';
    svg.append(shape('rect', { x: x + 0.03, y: y + 0.03, width: 0.94, height: 0.94, rx: 0.16, class: `lx-cell${start}` }));
    if (SAFE.has(i)) svg.append(shape('path', { d: starPath(x + 0.5, y + 0.52, 0.36, 0.16), class: 'lx-safe' }));
  });
  COLUMNS.forEach((cells, quad) => {
    cells.forEach(([x, y]) => svg.append(
      shape('rect', { x: x + 0.03, y: y + 0.03, width: 0.94, height: 0.94, rx: 0.16, class: `lx-cell lx-lane q${quad}` }),
      shapeAt(quad, x + 0.5, y + 0.5, 0.45, 'lx-lane-mark')));
  });
  ['M6 6L7.5 7.5L6 9Z', 'M6 6H9L7.5 7.5Z', 'M9 6V9L7.5 7.5Z', 'M6 9L7.5 7.5L9 9Z'].forEach((d, quad) => {
    svg.append(shape('path', { d, class: `lx-goal q${quad}` }));
  });
  svg.append(shape('path', { d: starPath(7.5, 7.5, 0.55, 0.24), class: 'lx-crown' }));
}

function makeDie() {
  const cube = el('span', { class: 'lx-cube' });
  for (let face = 1; face <= 6; face += 1) {
    const pips = [];
    for (let slot = 1; slot <= 9; slot += 1) pips.push(el('i', { class: PIPS[face].includes(slot) ? 'on' : null }));
    cube.append(el('span', { class: `lx-face lx-face-${face}` }, pips));
  }
  const stage = el('span', { class: 'lx-die-stage', 'aria-hidden': 'true' }, cube);
  const button = el('button', { type: 'button', class: 'lx-die' }, stage);
  return { button, stage, cube };
}

// Offsets and size for the i-th of `count` tokens sharing a square.
function crowded(i, count) {
  if (count < 2) return { dx: 0, dy: 0, size: 1 };
  if (count === 2) return { dx: i ? 0.23 : -0.23, dy: 0, size: 0.8 };
  const columns = count > 4 ? 3 : 2;
  const rows = Math.ceil(count / columns);
  return {
    dx: ((i % columns) - (columns - 1) / 2) * (columns > 2 ? 0.3 : 0.4),
    dy: (Math.floor(i / columns) - (rows - 1) / 2) * 0.34,
    size: columns > 2 ? 0.56 : 0.68,
  };
}

export function mount(host, { send, nameOf, ui }) {
  let msg = null;
  let quads = [];
  let signature = null;
  let changedAt = 0;
  let sawAll = false;     // every move since the first roll was seen, so the awards are fair
  let ending = false;     // the end is being played; later states must not start it again
  let ended = false;
  let spins = 0;
  let seatsKey = '';
  let shownQuads = '';
  const timers = new Set();
  const animations = new Set();
  const nodes = new Map();
  const tally = [];       // per seat: sixes, hits, sent back, stuck turns

  const svg = shape('svg', { viewBox: '-0.1 -0.1 15.2 15.2', class: 'lx-board', role: 'group', 'aria-label': 'Ludo board' });
  const base = shape('g', { 'aria-hidden': 'true' });
  const trails = shape('g', { 'aria-hidden': 'true' });
  const pieces = shape('g', {});
  svg.append(base, trails, pieces);
  const board = el('div', { class: 'lx-frame' }, svg);

  const top = el('ul', { class: 'plain lx-seats lx-top' });
  const low = el('ul', { class: 'plain lx-seats lx-low' });
  const die = makeDie();
  const dock = el('div', { class: 'lx-dock' }, low, die.button);
  const prompt = el('p', { class: 'lx-prompt', 'aria-hidden': 'true' });
  const chooser = el('div', { class: 'lx-chooser', role: 'group', 'aria-label': 'Which token moves' });
  const foot = el('div', { class: 'lx-foot' }, prompt, chooser);
  const game = el('div', { class: 'lx-game' }, top, board, dock, foot);
  const end = el('div', { class: 'lx-end', hidden: true });
  const spoken = el('p', { class: 'bg-sr', role: 'status' });
  const root = el('div', { class: 'bg-root lx' }, game, end, spoken);
  host.append(root);

  const who = (seat) => (seat === msg.you ? 'You' : nameOf(msg.players[seat]));
  const at = ([x, y]) => `translate(${x}px, ${y}px)`;

  function later(ms, run) {
    const id = setTimeout(() => {
      timers.delete(id);
      run();
    }, ms);
    timers.add(id);
  }

  function animate(node, frames, options) {
    if (!node.animate) return;
    const animation = node.animate(frames, options);
    animations.add(animation);
    animation.onfinish = () => animations.delete(animation);
  }

  // Drops everything in flight. The pieces already stand where the server put them.
  function settle() {
    timers.forEach(clearTimeout);
    timers.clear();
    animations.forEach((animation) => animation.cancel());
    animations.clear();
    root.classList.remove('is-rolling');
  }

  function spotFor(seat, token, pos) {
    const quad = quads[seat];
    if (pos < 0) {
      const [x, y] = YARDS[quad];
      return [x + 2 + (token % 2) * 2, y + 2 + Math.floor(token / 2) * 2];
    }
    if (pos >= 56) return HOMES[quad];
    const [x, y] = pos <= 50 ? RING[(msg.view.starts[seat] + pos) % 52] : COLUMNS[quad][pos - 51];
    return [x + 0.5, y + 0.5];
  }

  // ---- choosing

  function movable() {
    const mine = msg.status === 'playing' && msg.you != null && msg.turn.includes(msg.you);
    if (!mine || msg.view.phase !== 'move') return [];
    return (msg.legal || []).filter((move) => move.token != null).map((move) => move.token).sort();
  }

  function play(move) {
    chooser.querySelectorAll('button').forEach((button) => { button.disabled = true; });
    die.button.disabled = true;
    die.button.classList.remove('ready');
    trails.replaceChildren();
    nodes.forEach((node) => node.group.classList.remove('legal'));
    sound('pick');
    buzz('tap');
    send(move);
  }

  die.button.addEventListener('click', () => play({ roll: true }));

  const destination = (token) => {
    const from = msg.view.tokens[msg.you][token];
    return from < 0 ? 0 : from + msg.view.die;
  };

  // What the move would do, in two or three words.
  function outcome(token) {
    const { view, you } = msg;
    const from = view.tokens[you][token];
    const to = destination(token);
    if (to >= 56) return 'home';
    if (to <= 50) {
      const square = (view.starts[you] + to) % 52;
      const hit = !SAFE.has(square) && view.tokens.some((tokens, seat) => seat !== you
        && tokens.some((pos) => pos >= 0 && pos <= 50 && (view.starts[seat] + pos) % 52 === square));
      if (hit) return 'hit!';
    }
    if (from < 0) return 'come out';
    if (to <= 50 && SAFE.has((view.starts[you] + to) % 52)) return 'to a star';
    return `${56 - to} to go`;
  }

  function highlight(token, on) {
    trails.querySelectorAll(`[data-token="${token}"]`).forEach((node) => node.classList.toggle('hot', on));
  }

  function renderChoice() {
    const tokens = movable();
    const quad = quads[msg.you];
    const focused = chooser.contains(document.activeElement) ? document.activeElement.dataset.token : null;
    chooser.replaceChildren(...tokens.map((token) => el('button', {
      type: 'button',
      class: `lx-pick q${quad}`,
      'data-token': token,
      'aria-label': `Move token ${token + 1}: ${outcome(token)}`,
      onclick: () => play({ token }),
      onpointerenter: () => highlight(token, true),
      onpointerleave: () => highlight(token, false),
      onfocus: () => highlight(token, true),
      onblur: () => highlight(token, false),
    }, el('b', { text: `${MARKS[quad]}${token + 1}` }), el('small', { text: outcome(token) }))));
    if (focused != null) chooser.querySelector(`[data-token="${focused}"]`)?.focus();

    // A dashed way to where each token would land.
    trails.replaceChildren(...tokens.map((token) => {
      const from = msg.view.tokens[msg.you][token];
      const to = destination(token);
      const spots = [spotFor(msg.you, token, from)];
      for (let step = from + 1; from >= 0 && step < to; step += 1) spots.push(spotFor(msg.you, token, step));
      spots.push(spotFor(msg.you, token, to));
      const number = shape('text', { x: 0, y: 0.19, class: 'lx-ghost-num' });
      number.textContent = String(token + 1);
      const [x, y] = spots.at(-1);
      return shape('g', { class: `lx-ghost q${quad}`, 'data-token': token },
        shape('polyline', { points: spots.map((spot) => spot.join(',')).join(' '), class: 'lx-way' }),
        shape('g', { transform: `translate(${x} ${y})` }, tokenShape(quad, 'lx-ghost-ring', 1.3), number));
    }));
  }

  // The legal token (or its landing spot) nearest to a tap, within reach of a finger.
  svg.addEventListener('click', (event) => {
    const tokens = msg ? movable() : [];
    if (!tokens.length || root.classList.contains('is-rolling')) return;
    const matrix = svg.getScreenCTM();
    let best = null;
    for (const token of tokens) {
      const from = msg.view.tokens[msg.you][token];
      for (const spot of [nodes.get(`${msg.you}-${token}`)?.spot, spotFor(msg.you, token, destination(token))]) {
        if (!spot) continue;
        const x = matrix.a * spot[0] + matrix.e;
        const y = matrix.d * spot[1] + matrix.f;
        const distance = Math.hypot(event.clientX - x, event.clientY - y);
        if (distance <= Math.max(TAP_REACH, matrix.a * 0.6) && (!best || distance < best.distance)) best = { token, from, distance };
      }
    }
    if (best) play({ token: best.token });
  });

  function onKey(event) {
    if (!msg || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if (document.querySelector('dialog[open]') || event.target.closest?.('input, textarea, select')) return;
    const token = Number(event.key) - 1;
    if (movable().includes(token)) play({ token });
    else if (event.key.toLowerCase() === 'r' && !die.button.disabled) play({ roll: true });
  }

  // ---- pieces

  function makePiece(seat, token) {
    const quad = quads[seat];
    const number = shape('text', { x: 0, y: 0.19, class: 'lx-num' });
    number.textContent = String(token + 1);
    const body = shape('g', { class: 'lx-body' },
      tokenShape(quad, 'lx-edge', 1.18), tokenShape(quad, 'lx-token'),
      shape('ellipse', { cx: -0.13, cy: -0.2, rx: 0.13, ry: 0.08, class: 'lx-shine' }), number);
    const size = shape('g', {}, shape('ellipse', { cx: 0.04, cy: 0.32, rx: 0.42, ry: 0.17, class: 'lx-shadow' }), body);
    const group = shape('g', { class: `lx-piece q${quad}` }, size);
    group.addEventListener('keydown', (event) => {
      if ((event.key !== 'Enter' && event.key !== ' ') || !group.classList.contains('legal')) return;
      event.preventDefault();
      play({ token });
    });
    return { group, size, seat, token, spot: null, pos: null };
  }

  function placePieces() {
    const { view } = msg;
    const squares = new Map();
    const live = new Set();
    view.tokens.forEach((tokens, seat) => {
      if (view.dropped.includes(seat) || seat >= view.seats) return;
      tokens.forEach((pos, token) => {
        const key = `${seat}-${token}`;
        live.add(key);
        if (!nodes.has(key)) {
          const node = makePiece(seat, token);
          nodes.set(key, node);
          pieces.append(node.group);
        }
        const centre = spotFor(seat, token, pos);
        const square = centre.join(',');
        if (!squares.has(square)) squares.set(square, []);
        squares.get(square).push({ node: nodes.get(key), centre, pos });
      });
    });
    for (const [key, node] of nodes) {
      if (live.has(key)) continue;
      node.group.remove();
      nodes.delete(key);
    }
    const legal = new Set(movable().map((token) => `${msg.you}-${token}`));
    for (const sharing of squares.values()) {
      sharing.forEach(({ node, centre, pos }, i) => {
        const { dx, dy, size } = crowded(i, sharing.length);
        node.spot = [centre[0] + dx, centre[1] + dy];
        node.pos = pos;
        node.group.style.transform = at(node.spot);
        node.size.setAttribute('transform', `scale(${size})`);
        const can = legal.has(`${node.seat}-${node.token}`);
        let where = `${pos} steps along`;
        if (pos < 0) where = 'in the yard';
        else if (pos >= 56) where = 'home';
        node.group.classList.toggle('legal', can);
        node.group.setAttribute('role', can ? 'button' : 'img');
        node.group.setAttribute('aria-label', `${nameOf(msg.players[node.seat])} token ${node.token + 1}, ${where}`);
        if (can) node.group.setAttribute('tabindex', '0');
        else node.group.removeAttribute('tabindex');
      });
    }
  }

  // Walks a token square by square and returns how long it takes.
  function hop(node, from) {
    const spots = [node.was];
    for (let step = from + 1; from >= 0 && step < node.pos; step += 1) spots.push(spotFor(node.seat, node.token, step));
    spots.push(node.spot);
    const steps = spots.length - 1;
    const step = Math.min(HOP_MS, LONGEST_MOVE_MS / steps);
    const frames = [{ transform: at(spots[0]) }];
    for (let i = 1; i <= steps; i += 1) {
      const [a, b] = [spots[i - 1], spots[i]];
      frames.push(
        { transform: `${at([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 0.7])} scale(1.3)` },
        { transform: `${at(b)} scale(1)` });
      later(i * step, () => sound('move'));
    }
    pieces.append(node.group);
    animate(node.group, frames, { duration: steps * step, fill: 'backwards' });
    return steps * step;
  }

  // A captured token flies back to its yard, spinning.
  function fling(node, delay) {
    const [a, b] = [node.was, node.spot];
    const peak = [(a[0] + b[0]) / 2, Math.min(a[1], b[1]) - 3.5];
    pieces.append(node.group);
    animate(node.group, [
      { transform: `${at(a)} rotate(0deg) scale(1)` },
      { transform: `${at(peak)} rotate(400deg) scale(1.9)`, offset: 0.45 },
      { transform: `${at(b)} rotate(720deg) scale(1)` },
    ], { duration: FLING_MS, delay, fill: 'backwards', easing: 'ease-in-out' });
  }

  // Pixel position of a board spot inside the root, for effects.
  function onRoot([x, y]) {
    const matrix = svg.getScreenCTM();
    const box = root.getBoundingClientRect();
    return { x: matrix.a * x + matrix.e - box.left, y: matrix.d * y + matrix.f - box.top };
  }

  function playMove(last, before) {
    const mover = nodes.get(`${last.seat}-${last.token}`);
    if (!mover) return 0;
    const captured = [...nodes.values()].filter((node) => node.pos < 0 && node.pos !== before.get(node));
    let travel = 0;
    if (!reduced() && mover.was) travel = hop(mover, before.get(mover));
    else sound('move');
    if (captured.length) {
      const spot = mover.spot;
      if (!reduced()) captured.forEach((node) => fling(node, travel));
      later(travel, () => {
        sound('capture');
        const lost = captured.some((node) => node.seat === msg.you);
        buzz(lost ? 'bad' : 'good');
        shake(board, 0.8);
        burst(root, { ...onRoot(spot), kind: 'star' });
        moment(board, lost ? 'OOF!' : 'BONK!', { level: 'medium', tone: lost ? 'bad' : 'gold' });
      });
      return travel + FLING_MS;
    }
    if (last.home && msg.result) later(travel, () => sound('four'));
    // The winning token is left to the end moment.
    if (last.home && !msg.result) {
      later(travel, () => {
        sound('four');
        buzz('good');
        burst(root, { ...onRoot(mover.spot), kind: 'spark' });
        moment(board, 'HOME!', { level: 'medium', tone: 'good' });
      });
    }
    return travel;
  }

  // ---- the die

  function showDie(value, tumble) {
    const [x, y] = FACE_TURN[value] || FACE_TURN[1];
    if (tumble) spins += 1;
    die.cube.style.transition = tumble ? '' : 'none';
    die.cube.style.transform = `rotateX(${x + spins * 720}deg) rotateY(${y + spins * 360}deg)`;
  }

  function throwDie() {
    const from = die.button.getBoundingClientRect();
    const to = board.getBoundingClientRect();
    const dx = to.left + to.width / 2 - (from.left + from.width / 2);
    const dy = to.top + to.height / 2 - (from.top + from.height / 2);
    const land = DIE_LAND_MS / DIE_MS;
    animate(die.stage, [
      { transform: 'none' },
      { transform: `translate(${dx * 0.6}px, ${dy - 50}px) scale(2.1)`, offset: land * 0.55 },
      { transform: `translate(${dx}px, ${dy}px) scale(1.7)`, offset: land },
      { transform: `translate(${dx}px, ${dy - 14}px) scale(1.8)`, offset: land + 0.08 },
      { transform: `translate(${dx}px, ${dy}px) scale(1.7)`, offset: 0.82 },
      { transform: 'none' },
    ], { duration: DIE_MS, easing: 'ease-in-out' });
  }

  function playRoll(last) {
    const after = () => {
      root.classList.remove('is-rolling');
      sound('die-land');
      if (last.forfeitedBySixes) {
        moment(board, 'TOO GREEDY!', { level: 'medium', tone: 'bad' });
      } else if (last.die === 6) {
        sound('coin');
        buzz('tap');
        moment(board, 'SIX!', { level: 'small', tone: 'gold' });
      } else if (last.moves === false) {
        moment(board, 'NO MOVE', { level: 'small', tone: 'bad' });
      }
    };
    sound('die');
    if (reduced()) {
      after();
      return;
    }
    root.classList.add('is-rolling');
    throwDie();
    later(DIE_LAND_MS, after);
  }

  // ---- words

  function describe() {
    const { view } = msg;
    const last = view.last;
    if (!last) return view.current == null ? '' : `${who(view.current)} to roll.`;
    const name = who(last.seat);
    if (last.t === 'roll') {
      if (last.forfeitedBySixes) return `${name} rolled three sixes. The turn is lost.`;
      if (last.moves === false) return `${name} rolled ${last.die}. Nothing can move.`;
      return `${name} rolled ${last.die}.`;
    }
    if (last.t === 'move') {
      const token = `token ${last.token + 1}`;
      if (last.captured) return `${name} sent a token back to its yard.`;
      if (last.home) return `${name} got ${token} home.`;
      if (last.from < 0) return `${name} brought ${token} out.`;
      return `${name} moved ${token} on ${last.to - last.from}.`;
    }
    return '';
  }

  // The line under the die: what you should do, else what just happened.
  function todo() {
    const { view, you } = msg;
    if (msg.status !== 'playing') return 'Game over';
    const next = view.current === you ? 'Your turn' : `${who(view.current)} is next`;
    if (you != null && msg.turn.includes(you)) {
      if (view.phase === 'move') return 'Pick a token';
      return view.last?.t === 'move' && view.last.seat === you ? 'Roll again!' : 'Tap the die to roll';
    }
    return view.last ? `${describe()} ${view.last.seat === view.current ? '' : `${next}.`}` : `${next}.`;
  }

  // ---- players

  function chip(seat) {
    const { view } = msg;
    const quad = quads[seat];
    const home = view.tokens[seat].filter((pos) => pos >= 56).length;
    const out = view.dropped.includes(seat);
    const current = view.current === seat && msg.status === 'playing';
    const player = msg.players[seat];
    const pips = MARKS[quad].repeat(home) + HOLLOW[quad].repeat(4 - home);
    const label = [who(seat), `${COLOUR_NAMES[quad]} ${SHAPES[quad]}`, `${home} of 4 home`,
      out ? 'left the game' : '', current ? 'playing now' : ''].filter(Boolean).join(', ');
    const side = quad === 0 || quad === 3 ? 'at-left' : 'at-right';
    return el('li', { class: `lx-seat q${quad} ${side}${current ? ' is-turn' : ''}${out ? ' is-out' : ''}`, 'aria-current': current ? 'true' : null },
      player ? avatar(player, 34) : null,
      el('span', { class: 'lx-who', 'aria-hidden': 'true' },
        el('span', { class: 'lx-name', text: who(seat) }),
        el('span', { class: 'lx-pips', text: out ? 'left' : pips })),
      el('span', { class: 'bg-sr', text: label }));
  }

  function renderSeats() {
    const { view } = msg;
    const key = JSON.stringify([view.current, view.dropped, view.tokens.map((row) => row.filter((pos) => pos >= 56).length),
      msg.players.map((player) => player?.uid), msg.you, msg.status]);
    if (key === seatsKey) return;
    seatsKey = key;
    // Each player sits at the corner their yard is in.
    const corner = (list, order) => list.replaceChildren(...order.map((quad) => quads.indexOf(quad)).filter((seat) => seat >= 0).map(chip));
    corner(top, [0, 1]);
    corner(low, [3, 2]);
  }

  // ---- the end

  const progress = (seat) => msg.view.tokens[seat].reduce((sum, pos) => sum + pos + 1, 0);
  const homeCount = (seat) => msg.view.tokens[seat].filter((pos) => pos >= 56).length;

  // Up to three kind little prizes, only from moves this screen has watched.
  function awards() {
    if (!sawAll) return [];
    const taken = new Set();
    const given = [];
    const give = (title, field, least, line) => {
      const best = tally
        .map((counts, seat) => ({ seat, value: counts[field] }))
        .filter(({ seat, value }) => value >= least && !taken.has(seat))
        .sort((a, b) => b.value - a.value)[0];
      if (!best || given.length === 3) return;
      taken.add(best.seat);
      given.push({ title, player: msg.players[best.seat], line: line(best.value) });
    };
    give('Token hunter', 'hits', 1, (n) => `Sent ${plural(n, 'token')} back`);
    give('Lucky hand', 'sixes', 3, (n) => `Rolled ${n} sixes`);
    give('Boomerang', 'sent', 2, (n) => `Went back to the yard ${n} times`);
    give('Zen master', 'stuck', 3, (n) => `Waited through ${n} stuck turns`);
    return given;
  }

  function showEnd() {
    if (ended) return;
    ended = true;
    const { view, result } = msg;
    const winner = result.winners?.[0];
    const order = view.tokens
      .map((tokens, seat) => seat)
      .sort((a, b) => (b === winner) - (a === winner)
        || view.dropped.includes(a) - view.dropped.includes(b)
        || homeCount(b) - homeCount(a)
        || progress(b) - progress(a));
    const places = order.map((seat, i) => ({
      player: msg.players[seat],
      rank: i + 1,
      line: view.dropped.includes(seat) ? 'Left' : `${MARKS[quads[seat]]} ${homeCount(seat)} of 4 home`,
    }));
    let title = result.draw || winner == null ? 'It is a draw' : `${nameOf(msg.players[winner])} wins!`;
    if (winner != null && winner === msg.you) title = 'You win!';
    end.replaceChildren(podium({ title, places, awards: awards() }));
    end.hidden = false;
    game.hidden = true;
    spoken.textContent = title;
  }

  function celebrate() {
    const winner = msg.result.winners?.[0];
    const lost = msg.you != null && winner !== msg.you;
    sound(lost ? 'lose' : 'win');
    buzz(lost ? 'bad' : 'huge');
    moment(root, lost ? 'GG' : 'WINNER!', { level: 'huge', tone: lost ? 'bad' : 'gold' });
    if (!lost) confetti(root);
  }

  // ---- states

  // Counts what a fresh change shows, and notices when one was missed.
  function record(before) {
    const last = msg.view.last;
    const moved = [...nodes.values()].filter((node) => before.has(node) && before.get(node) !== node.pos);
    if (last?.t === 'roll') {
      if (moved.length) sawAll = false;
      if (last.die === 6) tally[last.seat].sixes += 1;
      if (last.moves === false) tally[last.seat].stuck += 1;
    } else if (last?.t === 'move') {
      const captured = moved.filter((node) => node.pos < 0);
      const movers = moved.filter((node) => node.pos >= 0);
      if (movers.length !== 1 || movers[0].pos !== last.to) sawAll = false;
      tally[last.seat].hits += captured.length;
      captured.forEach((node) => { tally[node.seat].sent += 1; });
    } else if (moved.length) {
      sawAll = false;
    }
  }

  function update(next) {
    if (!next?.view?.tokens) return;
    const first = msg === null;
    msg = next;
    const { view } = msg;
    quads = view.starts.slice(0, view.seats).map((start) => Math.floor(start / 13));
    if (first) {
      for (let seat = 0; seat < view.seats; seat += 1) tally.push({ sixes: 0, hits: 0, sent: 0, stuck: 0 });
      sawAll = view.last === null && view.tokens.flat().every((pos) => pos < 0);
    }
    if (shownQuads !== quads.join()) {
      shownQuads = quads.join();
      base.replaceChildren();
      drawBase(base, quads);
    }

    const state = JSON.stringify([view.last, view.tokens, view.phase, view.current, view.dropped]);
    const fresh = !first && state !== signature;
    signature = state;
    const rushed = fresh && (document.hidden || performance.now() - changedAt < RUSH_MS);
    if (fresh) {
      changedAt = performance.now();
      settle();
    }

    const before = new Map();
    for (const node of nodes.values()) {
      before.set(node, node.pos);
      node.was = node.spot;
    }
    placePieces();
    renderSeats();
    renderChoice();

    const playing = msg.status === 'playing';
    const mine = playing && msg.you != null && msg.turn.includes(msg.you);
    const canRoll = mine && view.phase === 'roll';
    die.button.disabled = !canRoll;
    die.button.classList.toggle('ready', canRoll);
    const value = view.die ?? view.last?.die ?? null;
    die.button.setAttribute('aria-label', canRoll ? 'Roll the die' : `Die${value ? `, showing ${value}` : ''}`);
    prompt.textContent = todo();
    root.style.setProperty('--turn', view.current == null ? 'transparent' : `var(--lx-q${quads[view.current]})`);
    root.classList.toggle('is-mine', mine);
    base.querySelectorAll('.lx-home').forEach((yard) => {
      yard.classList.toggle('is-turn', view.current != null && Number(yard.dataset.quad) === quads[view.current]);
    });

    // A state also arrives when someone only goes on or offline: nothing to play then.
    const rolled = fresh && view.last?.t === 'roll';
    if (value != null) {
      const tumble = rolled && !rushed && !reduced();
      if (tumble || first || fresh) showDie(value, tumble);
    }
    let busy = 0;
    if (fresh) {
      record(before);
      spoken.textContent = describe();
      if (!rushed && rolled) playRoll(view.last);
      else if (!rushed && view.last?.t === 'move') busy = playMove(view.last, before);
    } else if (first) {
      spoken.textContent = describe();
    }

    if (msg.result && !ending) {
      ending = true;
      // The table leaves ludo's end moment to the board. A match opened after it ended stays calm.
      if (first) {
        showEnd();
      } else if (rushed) {
        showEnd();
        celebrate();
      } else {
        later(busy + END_PAUSE_MS, showEnd);
        later(busy, celebrate);
      }
    } else if (!msg.result) {
      ending = false;
      ended = false;
      end.hidden = true;
      game.hidden = false;
    }

    const starting = first && ui && playing && !document.hidden && view.last === null;
    if (starting) {
      versus(root, quads.map((quad, seat) => ({ name: who(seat), players: [msg.players[seat]] })), 'First to bring all four home');
    }
  }

  function onHidden() {
    if (!document.hidden || !msg) return;
    settle();
    if (msg.result) showEnd();
  }

  document.addEventListener('keydown', onKey);
  document.addEventListener('visibilitychange', onHidden);

  return {
    update,
    destroy() {
      settle();
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onHidden);
      root.remove();
    },
  };
}
