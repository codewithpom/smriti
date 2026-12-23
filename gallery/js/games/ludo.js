// Ludo board as SVG with a 3D die and hopping tokens. Each seat has its own colour, token shape and token number.
import { el } from '../util.js';
import { avatar, confetti, reduced, sound, stamp } from './fx.js';

const NS = 'http://www.w3.org/2000/svg';
const SAFE = new Set([0, 8, 13, 21, 26, 34, 39, 47]);
const SHAPES = ['circle', 'square', 'triangle', 'diamond'];
const MARKS = ['●', '■', '▲', '◆'];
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

function drawBase(svg, quads) {
  svg.append(shape('rect', { x: 0, y: 0, width: 15, height: 15, rx: 0.5, class: 'lx-paper' }));
  YARDS.forEach(([x, y], quad) => {
    const unused = quads.includes(quad) ? '' : ' unused';
    const group = shape('g', { class: `q${quad}${unused}` });
    group.append(
      shape('rect', { x: x + 0.12, y: y + 0.12, width: 5.76, height: 5.76, rx: 0.8, class: 'lx-yard' }),
      shape('rect', { x: x + 0.9, y: y + 0.9, width: 4.2, height: 4.2, rx: 1.2, class: 'lx-pad' }));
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
    cells.forEach(([x, y]) => svg.append(shape('rect', { x: x + 0.03, y: y + 0.03, width: 0.94, height: 0.94, rx: 0.16, class: `lx-cell lx-lane q${quad}` })));
  });
  ['M6 6L7.5 7.5L6 9Z', 'M6 6H9L7.5 7.5Z', 'M9 6V9L7.5 7.5Z', 'M6 9L7.5 7.5L9 9Z'].forEach((d, quad) => {
    svg.append(shape('path', { d, class: `lx-goal q${quad}` }));
  });
  svg.append(shape('path', { d: starPath(7.5, 7.5, 0.55, 0.24), class: 'lx-crown' }));
}

function makeDie() {
  const cube = el('span', { class: 'lx-cube', 'aria-hidden': 'true' });
  for (let face = 1; face <= 6; face += 1) {
    const pips = [];
    for (let slot = 1; slot <= 9; slot += 1) pips.push(el('i', { class: PIPS[face].includes(slot) ? 'on' : null }));
    cube.append(el('span', { class: `lx-face lx-face-${face}` }, pips));
  }
  const button = el('button', { type: 'button', class: 'lx-die' }, el('span', { class: 'lx-die-stage' }, cube));
  return { button, cube };
}

export function mount(host, { send, nameOf }) {
  const svg = shape('svg', { viewBox: '-0.1 -0.1 15.2 15.2', class: 'lx-board', role: 'group', 'aria-label': 'Ludo board' });
  const base = shape('g', {});
  const pieces = shape('g', {});
  const sparks = shape('g', { 'aria-hidden': 'true' });
  svg.append(base, pieces, sparks);

  const players = el('ul', { class: 'plain bg-seats' });
  const die = makeDie();
  const said = el('p', { class: 'bg-said', role: 'status' });
  const moves = el('div', { class: 'bg-moves' });
  const tray = el('div', { class: 'lx-tray' }, die.button, said, moves);
  const root = el('div', { class: 'bg-root lx' }, players, el('div', { class: 'lx-frame' }, svg), tray);
  host.append(root);

  const nodes = new Map();
  const timers = new Set();
  let signature = null;
  let shownQuads = '';
  let spins = 0;
  let wasOver = null;

  const later = (ms, fn) => {
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, ms);
    timers.add(id);
  };

  function play(move) {
    moves.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    die.button.disabled = true;
    pieces.querySelectorAll('[role="button"]').forEach((g) => {
      g.setAttribute('aria-disabled', 'true');
      g.classList.remove('legal');
    });
    sound('pick');
    send(move);
  }

  die.button.addEventListener('click', () => play({ roll: true }));

  function showDie(value, roll) {
    const [x, y] = FACE_TURN[value] || FACE_TURN[1];
    if (roll && !reduced()) {
      spins += 1;
      die.button.classList.remove('rolling');
      void die.button.offsetWidth;
      die.button.classList.add('rolling');
    }
    die.cube.style.transform = `rotateX(${x + spins * 720}deg) rotateY(${y + spins * 360}deg)`;
  }

  const at = ([x, y]) => `translate(${x}px, ${y}px)`;

  function spotFor(view, quads, seat, token, pos) {
    const quad = quads[seat];
    if (pos < 0) {
      const [x, y] = YARDS[quad];
      return [x + 2 + (token % 2) * 2, y + 2 + Math.floor(token / 2) * 2];
    }
    if (pos >= 56) return HOMES[quad];
    const [x, y] = pos <= 50 ? RING[(view.starts[seat] + pos) % 52] : COLUMNS[quad][pos - 51];
    return [x + 0.5, y + 0.5];
  }

  function makePiece(seat, token, quad) {
    const number = shape('text', { x: 0, y: 0.19, class: 'lx-num' });
    number.textContent = String(token + 1);
    const hit = shape('circle', { cx: 0, cy: 0, r: 0.72, class: 'lx-hit' });
    const body = shape('g', { class: 'lx-body' },
      tokenShape(quad, 'lx-edge', 1.18), tokenShape(quad, 'lx-token'),
      shape('ellipse', { cx: -0.13, cy: -0.2, rx: 0.13, ry: 0.08, class: 'lx-shine' }), number);
    const group = shape('g', { class: `lx-piece q${quad}`, 'data-token': `${seat}-${token}` },
      shape('ellipse', { cx: 0.04, cy: 0.32, rx: 0.42, ry: 0.17, class: 'lx-shadow' }), hit, body);
    const act = (event) => {
      if (!group.classList.contains('legal')) return;
      event.preventDefault();
      play({ token });
    };
    group.addEventListener('click', act);
    group.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') act(event);
    });
    return { group, spot: null, pos: null, anim: null };
  }

  // Walks a token square by square, lifting it between squares.
  function hop(node, spots, delay = 0) {
    node.anim?.cancel();
    if (reduced() || spots.length < 2 || !node.group.animate) return 0;
    const frames = [];
    spots.forEach((spot, i) => {
      if (i) {
        const prev = spots[i - 1];
        frames.push({ transform: `${at([(prev[0] + spot[0]) / 2, (prev[1] + spot[1]) / 2 - 0.7])} scale(1.25)` });
      }
      frames.push({ transform: `${at(spot)} scale(1)` });
    });
    const duration = (spots.length - 1) * HOP_MS;
    node.anim = node.group.animate(frames, { duration, delay, fill: 'backwards' });
    return duration;
  }

  function burst(spot, quad) {
    const group = shape('g', { class: `lx-burst q${quad}`, style: `transform: ${at(spot)}` });
    const inner = shape('g', { class: 'lx-burst-in' }, shape('path', { d: starPath(0, 0, 1.3, 0.55, 9), class: 'lx-boom' }));
    for (let i = 0; i < 8; i += 1) {
      const a = (i * Math.PI) / 4;
      inner.append(shape('circle', { cx: Math.cos(a) * 1.5, cy: Math.sin(a) * 1.5, r: 0.18, class: 'lx-bit' }));
    }
    group.append(inner);
    sparks.append(group);
    later(700, () => group.remove());
  }

  function renderPieces(msg, view, quads, movable, fresh) {
    const stacks = new Map();
    const live = new Set();
    const last = view.last;
    const captured = [];
    let travel = 0;

    view.tokens.forEach((tokens, seat) => {
      if (view.dropped.includes(seat) || seat >= view.seats) return;
      const quad = quads[seat];
      tokens.forEach((pos, token) => {
        const key = `${seat}-${token}`;
        live.add(key);
        let node = nodes.get(key);
        if (!node) {
          node = makePiece(seat, token, quad);
          nodes.set(key, node);
          pieces.append(node.group);
        }
        const centre = spotFor(view, quads, seat, token, pos);
        const stackKey = centre.join(',');
        const count = stacks.get(stackKey) || 0;
        stacks.set(stackKey, count + 1);
        const spot = [
          centre[0] + (count % 2) * 0.3 - (count > 1 ? 0.15 : 0),
          centre[1] - Math.floor(count / 2) * 0.3,
        ];
        if (fresh && node.pos !== null && node.pos !== pos) {
          if (pos < 0 && node.pos >= 0) {
            captured.push({ node, seat, quad, spot });
          } else {
            const path = [node.spot];
            for (let step = node.pos + 1; step < pos && node.pos >= 0; step += 1) path.push(spotFor(view, quads, seat, token, step));
            path.push(spot);
            travel = Math.max(travel, hop(node, path));
          }
        }
        node.group.style.transform = at(spot);
        node.spot = spot;
        node.pos = pos;

        const legal = seat === msg.you && movable.has(token);
        let where = `${pos} steps along`;
        if (pos < 0) where = 'in the yard';
        else if (pos >= 56) where = 'home';
        node.group.classList.toggle('legal', legal);
        node.group.setAttribute('aria-label', `${nameOf(msg.players[seat])} token ${token + 1}, ${where}`);
        node.group.removeAttribute('aria-disabled');
        node.group.setAttribute('role', legal ? 'button' : 'img');
        if (legal) node.group.setAttribute('tabindex', '0');
        else node.group.removeAttribute('tabindex');
      });
    });
    for (const [key, node] of nodes) {
      if (live.has(key)) continue;
      node.group.remove();
      nodes.delete(key);
    }

    for (const { node, seat, quad, spot } of captured) {
      const origin = node.hitAt || spot;
      hop(node, [origin, spot], travel);
      later(travel, () => {
        burst(origin, quad);
        sound('capture');
        stamp(root, seat === msg.you ? 'OOF!' : 'BONK!', seat === msg.you ? 'bad' : 'gold');
      });
    }
    if (travel) {
      sound('move');
      if (last?.t === 'move' && last.home) later(travel, () => {
        stamp(root, 'HOME!', 'good');
        sound('four');
      });
    }
  }

  function update(msg) {
    const view = msg.view;
    const quads = view.starts.slice(0, view.seats).map((start) => Math.floor(start / 13));
    const playing = msg.status === 'playing';
    const mine = playing && msg.you != null && msg.turn.includes(msg.you);
    const movable = new Set(mine && view.phase === 'move' ? (msg.legal || []).filter((m) => m.token != null).map((m) => m.token) : []);
    const next = JSON.stringify([view.last, view.tokens, view.phase, view.current]);
    const fresh = signature !== null && next !== signature;
    signature = next;

    if (shownQuads !== quads.join()) {
      shownQuads = quads.join();
      base.replaceChildren();
      drawBase(base, quads);
    }
    // A capture starts where the victim stood, so remember that before moving anything.
    for (const node of nodes.values()) node.hitAt = node.pos >= 0 ? node.spot : null;
    renderPieces(msg, view, quads, movable, fresh);

    root.style.setProperty('--lx-rows', String(Math.ceil(quads.length / 2)));
    players.replaceChildren(...quads.map((quad, seat) => {
      const current = view.current === seat && playing;
      const player = msg.players[seat];
      const home = view.tokens[seat].filter((pos) => pos >= 56).length;
      return el('li', { class: `bg-seat q${quad}${current ? ' is-turn' : ''}${view.dropped.includes(seat) ? ' is-out' : ''}`, 'aria-current': current ? 'true' : null },
        player ? avatar(player, 32) : null,
        el('span', { class: 'bg-name', text: seat === msg.you ? 'You' : nameOf(player) }),
        el('span', { class: 'bg-mark', 'aria-hidden': 'true', text: MARKS[quad] }),
        el('span', { class: 'bg-score', role: 'img', 'aria-label': `${home} of 4 home${view.dropped.includes(seat) ? ', left' : ''}`, text: view.dropped.includes(seat) ? '👋' : `🏠${home}` }));
    }));

    const roll = view.last?.t === 'roll';
    const value = view.die ?? view.last?.die ?? null;
    if (value != null) showDie(value, fresh && roll);
    else if (fresh && view.last?.t === 'move') die.button.classList.remove('rolling');
    if (fresh && roll) {
      sound('dice');
      const who = view.last.seat;
      if (view.last.forfeitedBySixes) later(600, () => stamp(root, 'TOO GREEDY!', 'bad'));
      else if (view.last.die === 6) later(600, () => stamp(root, 'SIX!', 'gold'));
      else if (view.last.moves === false && who === msg.you) later(600, () => stamp(root, 'STUCK 💀', 'bad'));
    }

    const canRoll = mine && view.phase === 'roll';
    die.button.disabled = !canRoll;
    die.button.classList.toggle('ready', canRoll);
    const rolled = value == null ? '' : `${nameOf(msg.players[view.last?.seat ?? view.current ?? 0])} rolled ${value}.`;
    die.button.setAttribute('aria-label', canRoll ? 'Roll die' : rolled || 'Die');
    said.textContent = canRoll ? '👈 Roll!' : mine && view.phase === 'move' ? 'Pick a token' : '';
    if (rolled) said.append(el('span', { class: 'bg-sr', text: ` ${rolled}` }));
    root.style.setProperty('--turn', view.current == null ? '' : `var(--lx-q${quads[view.current]})`);

    const focused = moves.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    moves.replaceChildren(...[...movable].sort().map((token) => el('button', {
      type: 'button',
      class: `bg-token-btn q${quads[msg.you]}`,
      'data-key': token,
      'aria-label': `Move token ${token + 1}`,
      onclick: () => play({ token }),
    }, String(token + 1))));
    if (focused != null) moves.querySelector(`[data-key="${focused}"]`)?.focus();

    const over = Boolean(msg.result);
    if (over && wasOver === false) {
      const winner = msg.result.winners?.[0];
      later(remaining(), () => {
        if (msg.you != null && winner !== msg.you) {
          sound('lose');
          stamp(root, 'GG 🫡', 'bad');
        } else {
          sound('win');
          stamp(root, 'WINNER!', 'gold');
          confetti(root);
        }
      });
    }
    wasOver = over;
  }

  // Time left in the longest running hop.
  function remaining() {
    let left = 0;
    for (const node of nodes.values()) {
      if (node.anim?.playState !== 'running') continue;
      const timing = node.anim.effect.getTiming();
      left = Math.max(left, timing.duration + timing.delay - (node.anim.currentTime || 0));
    }
    return left;
  }

  return {
    update,
    destroy() {
      timers.forEach(clearTimeout);
      timers.clear();
      nodes.forEach((node) => node.anim?.cancel());
      root.remove();
    },
  };
}
