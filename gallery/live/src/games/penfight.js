// Two pens on a 100 x 60 table. A pen is a capsule: a segment of length 14 with radius 1, mass 1.
const WIDTH = 100;
const HEIGHT = 60;
const HALF = 7;
const RADIUS = 1;
const INERTIA = (2 * HALF) ** 2 / 12;
const STEP = 1 / 120;
const MAX_STEPS = 600;
const MAX_FLICKS = 60;
const MAX_FRAMES = 60;
const MAX_LOG = 2000;
const STEPS_PER_FRAME = 5;
// Tuned together: no opening flick can win, and a hard hit moves the target more than it carries the flicker after it.
const MIN_SPEED = 22;
const SPEED_RANGE = 70;
const FRICTION = 65;
const SPIN_FRICTION = 14;
const SPIN_SCALE = 0.4;
const RESTITUTION = 0.8;

function illegal() {
  throw new Error('illegal');
}

// Adding zero turns -0 into 0, so the state survives a JSON round trip unchanged.
function round(value, places) {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale + 0;
}

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

function wrapAngle(a) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

function ends(body) {
  const dx = Math.cos(body.a) * HALF;
  const dy = Math.sin(body.a) * HALF;
  return [
    { x: body.x - dx, y: body.y - dy },
    { x: body.x + dx, y: body.y + dy },
  ];
}

function closestOnSegment(p, s, e) {
  const dx = e.x - s.x;
  const dy = e.y - s.y;
  const t = clamp(((p.x - s.x) * dx + (p.y - s.y) * dy) / (dx * dx + dy * dy), 0, 1);
  return { x: s.x + dx * t, y: s.y + dy * t };
}

function side(s, e, p) {
  return (e.x - s.x) * (p.y - s.y) - (e.y - s.y) * (p.x - s.x);
}

// The nearest pair of points of the two pens, as [pointOnA, pointOnB, distance].
function closestPair(a, b) {
  const [a1, a2] = ends(a);
  const [b1, b2] = ends(b);
  if (side(a1, a2, b1) * side(a1, a2, b2) < 0 && side(b1, b2, a1) * side(b1, b2, a2) < 0) {
    const t = side(b1, b2, a1) / (side(b1, b2, a1) - side(b1, b2, a2));
    const cross = { x: a1.x + (a2.x - a1.x) * t, y: a1.y + (a2.y - a1.y) * t };
    return [cross, cross, 0];
  }
  const pairs = [
    [a1, closestOnSegment(a1, b1, b2)],
    [a2, closestOnSegment(a2, b1, b2)],
    [closestOnSegment(b1, a1, a2), b1],
    [closestOnSegment(b2, a1, a2), b2],
  ];
  let best = null;
  for (const [p, q] of pairs) {
    const distance = Math.hypot(q.x - p.x, q.y - p.y);
    if (!best || distance < best[2]) best = [p, q, distance];
  }
  return best;
}

function collide(a, b) {
  if (Math.hypot(b.x - a.x, b.y - a.y) > 2 * (HALF + RADIUS)) return;
  const [p, q, distance] = closestPair(a, b);
  if (distance >= 2 * RADIUS) return;

  let nx = distance ? q.x - p.x : b.x - a.x;
  let ny = distance ? q.y - p.y : b.y - a.y;
  const length = Math.hypot(nx, ny) || 1;
  nx = nx || ny ? nx / length : 1;
  ny /= length;

  const push = (2 * RADIUS - distance) / 2;
  const contactX = (p.x + q.x) / 2;
  const contactY = (p.y + q.y) / 2;
  const rax = contactX - a.x;
  const ray = contactY - a.y;
  const rbx = contactX - b.x;
  const rby = contactY - b.y;
  const relativeX = b.vx - b.w * rby - (a.vx - a.w * ray);
  const relativeY = b.vy + b.w * rbx - (a.vy + a.w * rax);
  const closing = relativeX * nx + relativeY * ny;

  a.x -= nx * push;
  a.y -= ny * push;
  b.x += nx * push;
  b.y += ny * push;
  if (closing >= 0) return;

  const crossA = rax * ny - ray * nx;
  const crossB = rbx * ny - rby * nx;
  const impulse = (-(1 + RESTITUTION) * closing) / (2 + (crossA * crossA + crossB * crossB) / INERTIA);
  a.vx -= impulse * nx;
  a.vy -= impulse * ny;
  a.w -= (crossA * impulse) / INERTIA;
  b.vx += impulse * nx;
  b.vy += impulse * ny;
  b.w += (crossB * impulse) / INERTIA;
}

function advance(body) {
  body.x += body.vx * STEP;
  body.y += body.vy * STEP;
  body.a += body.w * STEP;
  const speed = Math.hypot(body.vx, body.vy);
  const keep = speed ? Math.max(0, speed - FRICTION * STEP) / speed : 0;
  body.vx *= keep;
  body.vy *= keep;
  body.w = Math.sign(body.w) * Math.max(0, Math.abs(body.w) - SPIN_FRICTION * STEP);
}

function isOff(body) {
  return body.x < 0 || body.x > WIDTH || body.y < 0 || body.y > HEIGHT;
}

function snapshot(bodies) {
  return bodies.flatMap((body) => [round(body.x, 2), round(body.y, 2), round(body.a, 2)]);
}

function thin(frames) {
  if (frames.length <= MAX_FRAMES) return frames;
  const picked = [];
  for (let i = 0; i < MAX_FRAMES; i++) {
    picked.push(frames[Math.round((i * (frames.length - 1)) / (MAX_FRAMES - 1))]);
  }
  return picked;
}

function simulate(bodies, out) {
  const frames = [snapshot(bodies)];
  for (let step = 1; step <= MAX_STEPS; step++) {
    for (let i = 0; i < 2; i++) {
      if (!out[i]) advance(bodies[i]);
    }
    if (!out[0] && !out[1]) collide(bodies[0], bodies[1]);
    for (let i = 0; i < 2; i++) {
      if (!out[i] && isOff(bodies[i])) out[i] = true;
    }
    const moving = bodies.some((body, i) => !out[i] && (body.vx || body.vy || body.w));
    if (!moving || step === MAX_STEPS || step % STEPS_PER_FRAME === 0) frames.push(snapshot(bodies));
    if (!moving) break;
  }
  return thin(frames);
}

// Only the flicks are logged: a timeout does nothing in this game, so it adds no entry.
export function record(state) {
  const flicks = state.flicks;
  return {
    summary: `${flicks} ${flicks === 1 ? 'flick' : 'flicks'}`,
    details: { kind: 'penfight', log: structuredClone(state.log || []) },
  };
}

function result(state) {
  if (state.out[0] || state.out[1]) {
    // When both pens leave on one flick, the flicker loses.
    const loser = state.out[0] && state.out[1] ? state.flicker : state.out.indexOf(true);
    return { winners: [1 - loser], draw: false };
  }
  return state.flicks >= MAX_FLICKS ? { winners: [], draw: true } : null;
}

function turn(state) {
  return result(state) ? [] : [state.current];
}

function within(value, low, high) {
  return Number.isFinite(value) && value >= low && value <= high;
}

export default {
  id: 'penfight',
  name: 'Pen fighting',
  min: 2,
  max: 2,
  turnMs: 45000,

  create() {
    return {
      pens: [
        { x: 25, y: 30, a: Math.PI / 2 },
        { x: 75, y: 30, a: -Math.PI / 2 },
      ],
      current: 0,
      flicker: null,
      flicks: 0,
      out: [false, false],
      frames: [],
      log: [],
    };
  },

  view(state) {
    return structuredClone({
      pens: state.pens,
      current: state.current,
      flicks: state.flicks,
      out: state.out,
      frames: state.frames,
    });
  },

  turn,

  legal(state, seat) {
    if (!turn(state).includes(seat)) return null;
    return { angle: [-Math.PI, Math.PI], power: [0.05, 1], offset: [-1, 1] };
  },

  move(state, seat, action) {
    if (!Number.isInteger(seat) || !turn(state).includes(seat)) illegal();
    if (!action || typeof action !== 'object') illegal();
    const { angle, power, offset } = action;
    if (!Number.isFinite(angle) || !within(power, 0.05, 1) || !within(offset, -1, 1)) illegal();

    const bodies = state.pens.map((pen) => ({ ...pen, vx: 0, vy: 0, w: 0 }));
    const body = bodies[seat];
    const impulse = MIN_SPEED + SPEED_RANGE * power;
    const reach = offset * HALF;
    const rx = Math.cos(body.a) * reach;
    const ry = Math.sin(body.a) * reach;
    // Hitting away from the middle trades some travel for spin.
    const travel = 1 - 0.25 * Math.abs(offset);
    body.vx = Math.cos(angle) * impulse * travel;
    body.vy = Math.sin(angle) * impulse * travel;
    body.w = ((rx * Math.sin(angle) - ry * Math.cos(angle)) * impulse * SPIN_SCALE) / INERTIA;

    const out = [...state.out];
    const frames = simulate(bodies, out);
    const newlyOut = out.flatMap((off, i) => (off && !state.out[i] ? [i] : []));
    const log = [...(state.log || []), { s: seat, power, out: newlyOut }].slice(-MAX_LOG);
    const next = {
      pens: bodies.map((pen) => ({ x: round(pen.x, 4), y: round(pen.y, 4), a: round(wrapAngle(pen.a), 4) })),
      current: 1 - seat,
      flicker: seat,
      flicks: state.flicks + 1,
      out,
      frames,
      log,
    };
    const events = [{ type: 'flick', seat }];
    out.forEach((gone, i) => {
      if (gone) events.push({ type: 'out', seat: i });
    });
    return { state: next, events };
  },

  result,

  timeout() {
    return null;
  },

  record,
};
