// Pen fight on a school desk. The server simulates each flick; this file only draws and replays it.
import { el } from '../util.js';
import { avatar, confetti, reduced, sound, stamp } from './fx.js';

// Table and pen sizes match the server simulation.
const WIDTH = 100;
const HEIGHT = 60;
const HALF = 7;
// Floor drawn around the desk, so a fallen pen has somewhere to go.
const PAD = 7;
const VIEW_W = WIDTH + PAD * 2;
const VIEW_H = HEIGHT + PAD * 2;
const GRAB_PIXELS = 24;
const FULL_DRAG = 35;
const FRAME_MS = 1000 / 24;
const FALL_MS = 700;
const SPARK_MS = 450;
const PEN_COLOURS = [['#ff7a8a', '#e0223f', '#8d0f26'], ['#7fc4ff', '#1f6fe0', '#0c3a86']];

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const isOff = (pen) => pen.x < 0 || pen.x > WIDTH || pen.y < 0 || pen.y > HEIGHT;

function closestOn(pen, x, y) {
  const ax = Math.cos(pen.a);
  const ay = Math.sin(pen.a);
  const along = clamp((x - pen.x) * ax + (y - pen.y) * ay, -HALF, HALF);
  return { x: pen.x + ax * along, y: pen.y + ay * along };
}

// Where two pens are nearest, for placing the sparks.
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

export function mount(host, { send, nameOf }) {
  const status = el('p', { class: 'px-status', role: 'status' });
  const legend = el('ul', { class: 'plain bg-seats' });
  const canvas = el('canvas', { class: 'px-table', role: 'img', 'aria-label': 'Pen fighting table' });

  function slider(icon, label, min, max, value, unit) {
    const output = el('output', null, `${value}${unit}`);
    const input = el('input', {
      type: 'range',
      min,
      max,
      step: 1,
      value,
      'aria-label': label,
      oninput: () => {
        output.textContent = `${input.value}${unit}`;
        aim = sliderAim();
        draw();
      },
    });
    input.value = String(value);
    const row = el('label', { class: 'px-slider' }, el('span', { 'aria-hidden': 'true', title: label }, icon), input, output);
    const set = (next) => {
      input.value = String(Math.round(next));
      output.textContent = `${input.value}${unit}`;
    };
    return { row, input, set };
  }

  const angle = slider('🧭', 'Angle', -180, 180, 0, '°');
  const power = slider('💪', 'Power', 5, 100, 40, '%');
  const offset = slider('🎯', 'Hit point', -100, 100, 0, '%');
  const flickButton = el('button', { type: 'button', class: 'px-flick', onclick: () => flick(sliderAim()) }, 'Flick! 👉');
  const controls = el('div', { class: 'px-controls', hidden: true },
    el('p', { class: 'px-help' }, '☝️ Drag your pen. Longer = harder.'),
    el('details', { class: 'px-fine' }, el('summary', null, 'Sliders'), angle.row, power.row, offset.row),
    flickButton);
  const root = el('section', { class: 'bg-root px' }, status, legend, canvas, controls);
  host.append(root);

  let message = null;
  let seenFlicks = null;
  let replay = null;
  let shown = null;
  let drag = null;
  let aim = null;
  let wasMine = false;
  let wasOver = null;
  let request = 0;
  let sparks = [];
  let falls = [null, null];
  let desk = null;

  const seatName = (seat) => {
    if (seat === message.you) return 'You';
    const player = message.players?.[seat];
    return player ? nameOf(player) : `Seat ${seat + 1}`;
  };

  const isMine = () => Boolean(message?.view?.pens)
    && message.you !== null
    && !message.result
    && !replay
    && message.turn?.includes(message.you);

  function sliderAim() {
    return {
      angle: (Number(angle.input.value) * Math.PI) / 180,
      power: Number(power.input.value) / 100,
      offset: Number(offset.input.value) / 100,
    };
  }

  function flick(move) {
    if (!isMine()) return;
    sound('pick');
    send(move);
  }

  function grabPoint(pen, move) {
    const reach = move.offset * HALF;
    return { x: pen.x + Math.cos(pen.a) * reach, y: pen.y + Math.sin(pen.a) * reach };
  }

  // ---- drawing, all in table units

  function box(context, x, y, w, h, r, fill) {
    context.fillStyle = fill;
    context.beginPath();
    if (context.roundRect) context.roundRect(x, y, w, h, r);
    else context.rect(x, y, w, h);
    context.fill();
  }

  function paintDesk(context) {
    box(context, -PAD, -PAD, VIEW_W, VIEW_H, 0, '#4a4f63');
    for (let x = -PAD; x < WIDTH + PAD; x += 9) {
      for (let y = -PAD; y < HEIGHT + PAD; y += 9) {
        if ((Math.round((x + y) / 9) & 1) === 0) box(context, x, y, 9, 9, 0, '#545a70');
      }
    }
    box(context, 1, 2.6, WIDTH, HEIGHT, 3, 'rgb(0 0 0 / .4)');
    box(context, -0.8, -0.8, WIDTH + 1.6, HEIGHT + 2.8, 3, '#7a4a21');
    const wood = context.createLinearGradient(0, 0, WIDTH, HEIGHT);
    wood.addColorStop(0, '#e3ac63');
    wood.addColorStop(0.5, '#cf9048');
    wood.addColorStop(1, '#b97b38');
    box(context, 0, 0, WIDTH, HEIGHT, 2, wood);
    context.save();
    context.beginPath();
    context.rect(0, 0, WIDTH, HEIGHT);
    context.clip();
    context.strokeStyle = 'rgb(105 55 15 / .22)';
    context.lineWidth = 0.25;
    for (let i = 0; i < 34; i += 1) {
      const y = i * 1.85;
      context.beginPath();
      context.moveTo(0, y);
      for (let x = 10; x <= WIDTH; x += 10) context.lineTo(x, y + Math.sin(x * 0.07 + i * 1.7) * 1.1);
      context.stroke();
    }
    context.strokeStyle = 'rgb(80 40 10 / .45)';
    context.lineWidth = 0.35;
    for (const y of [20, 40]) {
      context.beginPath();
      context.moveTo(0, y);
      context.lineTo(WIDTH, y);
      context.stroke();
    }
    // Scratches left behind by generations of bored students.
    context.strokeStyle = 'rgb(60 30 10 / .35)';
    context.beginPath();
    for (const d of [3, 6]) {
      context.moveTo(8 + d, 46);
      context.lineTo(8 + d, 55);
      context.moveTo(8, 46 + d);
      context.lineTo(17, 46 + d);
    }
    context.stroke();
    context.fillStyle = 'rgb(60 30 10 / .35)';
    context.font = 'italic 700 3.6px "Comic Sans MS", cursive';
    context.textAlign = 'left';
    context.textBaseline = 'alphabetic';
    context.fillText('BACKBENCHERS ♛', 70, 55);
    context.fillText('no cheating!!', 8, 9);
    context.restore();
    context.fillStyle = '#5b3a1c';
    for (const [x, y] of [[2.5, 2.5], [WIDTH - 2.5, 2.5], [2.5, HEIGHT - 2.5], [WIDTH - 2.5, HEIGHT - 2.5]]) {
      context.beginPath();
      context.arc(x, y, 0.8, 0, Math.PI * 2);
      context.fill();
    }
  }

  function drawPen(context, pen, seat, fall) {
    const [light, main, dark] = PEN_COLOURS[seat];
    context.save();
    context.translate(pen.x, pen.y);
    if (fall > 0) {
      const outX = pen.x < 0 ? -1 : pen.x > WIDTH ? 1 : 0;
      const outY = pen.y < 0 ? -1 : pen.y > HEIGHT ? 1 : 0;
      context.translate(outX * fall * 2, outY * fall * 2 + fall * fall * 2);
      context.globalAlpha = 1 - fall * 0.45;
      context.scale(1 - fall * 0.45, 1 - fall * 0.45);
    }
    context.rotate(pen.a + fall * 2.4);
    // Shadow sits lower than the pen, and further as it falls.
    context.save();
    context.translate(0.7 + fall * 3, 0.9 + fall * 3);
    box(context, -HALF - 0.8, -1.2, HALF * 2 + 1.8, 2.4, 1.2, 'rgb(0 0 0 / .3)');
    context.restore();
    const barrel = context.createLinearGradient(0, -1.3, 0, 1.3);
    barrel.addColorStop(0, light);
    barrel.addColorStop(0.45, main);
    barrel.addColorStop(1, dark);
    box(context, -HALF - 0.4, -1.2, HALF * 2 - 1.8, 2.4, 0.5, barrel);
    box(context, -HALF - 1, -1.05, 1.1, 2.1, 0.5, dark);
    box(context, 1.2, -1.4, 4, 2.8, 0.5, '#20232e');
    context.fillStyle = '#d8dce6';
    context.beginPath();
    context.moveTo(5.2, -1.1);
    context.lineTo(HALF + 0.6, -0.25);
    context.lineTo(HALF + 0.6, 0.25);
    context.lineTo(5.2, 1.1);
    context.fill();
    box(context, HALF + 0.4, -0.25, 0.8, 0.5, 0.2, dark);
    // Cap clip and shine.
    box(context, -HALF, -1.85, 5.4, 0.55, 0.25, '#e9ecf4');
    box(context, -HALF + 0.4, -0.8, HALF * 2 - 3.4, 0.4, 0.2, 'rgb(255 255 255 / .55)');
    context.fillStyle = '#fff';
    context.beginPath();
    context.arc(-1.8, 0.1, 1.05, 0, Math.PI * 2);
    context.fill();
    context.translate(-1.8, 0.1);
    context.rotate(-pen.a - fall * 2.4);
    context.fillStyle = dark;
    context.font = '800 1.8px system-ui, sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(String(seat + 1), 0, 0.1);
    context.restore();
  }

  function drawAim(context, pen, move) {
    const from = grabPoint(pen, move);
    const length = move.power * FULL_DRAG;
    const colour = `hsl(${Math.round(120 * (1 - move.power))} 95% 48%)`;
    context.save();
    context.translate(from.x, from.y);
    context.rotate(move.angle);
    context.lineJoin = 'round';
    context.beginPath();
    context.moveTo(0, -0.35);
    context.lineTo(length, -0.7 - move.power * 1.2);
    context.lineTo(length, -2 - move.power * 1.6);
    context.lineTo(length + 3.8, 0);
    context.lineTo(length, 2 + move.power * 1.6);
    context.lineTo(length, 0.7 + move.power * 1.2);
    context.lineTo(0, 0.35);
    context.closePath();
    context.fillStyle = colour;
    context.strokeStyle = '#fff';
    context.lineWidth = 0.5;
    context.stroke();
    context.fill();
    context.restore();
    context.fillStyle = '#fff';
    context.strokeStyle = '#1b1b28';
    context.lineWidth = 0.9;
    context.font = '900 4.2px system-ui, sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    const text = `${Math.round(move.power * 100)}%${move.power > 0.85 ? ' 🔥' : ''}`;
    const x = clamp(from.x, 6, WIDTH - 6);
    const y = from.y < 12 ? from.y + 6 : from.y - 6;
    context.strokeText(text, x, y);
    context.fillText(text, x, y);
  }

  function drawSpark(context, spark, age) {
    context.save();
    context.translate(spark.x, spark.y);
    context.globalAlpha = 1 - age;
    context.lineCap = 'round';
    for (let i = 0; i < 12; i += 1) {
      const a = (i * Math.PI) / 6 + 0.3;
      const reach = 2 + age * (i % 2 ? 7 : 11);
      context.strokeStyle = ['#fff', '#ffd84a', '#ff6a2a'][i % 3];
      context.lineWidth = 0.7 * (1 - age) + 0.2;
      context.beginPath();
      context.moveTo(Math.cos(a) * reach * 0.5, Math.sin(a) * reach * 0.5);
      context.lineTo(Math.cos(a) * reach, Math.sin(a) * reach);
      context.stroke();
    }
    context.fillStyle = '#fff6c2';
    context.beginPath();
    context.arc(0, 0, 2.4 * (1 - age), 0, Math.PI * 2);
    context.fill();
    context.restore();
  }

  function draw(now = performance.now()) {
    const width = canvas.clientWidth;
    if (!width) return;
    const ratio = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round((pixelWidth * VIEW_H) / VIEW_W);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      desk = null;
    }
    const scale = pixelWidth / VIEW_W;
    if (!desk) {
      desk = el('canvas', { width: pixelWidth, height: pixelHeight });
      const back = desk.getContext('2d');
      back.setTransform(scale, 0, 0, scale, PAD * scale, PAD * scale);
      paintDesk(back);
    }
    const context = canvas.getContext('2d');
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.drawImage(desk, 0, 0);
    context.setTransform(scale, 0, 0, scale, PAD * scale, PAD * scale);
    const view = message?.view;
    if (!view?.pens) return;
    const pens = shown || view.pens;
    pens.forEach((pen, seat) => {
      let fall = 0;
      if (falls[seat] !== null) fall = reduced() ? 1 : clamp((now - falls[seat]) / FALL_MS, 0, 1);
      else if (!replay && view.out[seat]) fall = 1;
      drawPen(context, pen, seat, fall);
    });
    for (const spark of sparks) drawSpark(context, spark, clamp((now - spark.at) / SPARK_MS, 0, 1));
    if (aim && isMine()) drawAim(context, pens[message.you], aim);
  }

  // ---- replay

  function framePens(frames, position) {
    const low = Math.floor(position);
    const high = Math.min(low + 1, frames.length - 1);
    const part = position - low;
    const mix = (i) => frames[low][i] + (frames[high][i] - frames[low][i]) * part;
    return [0, 3].map((i) => ({ x: mix(i), y: mix(i + 1), a: mix(i + 2) }));
  }

  function stopReplay() {
    cancelAnimationFrame(request);
    request = 0;
    replay = null;
    shown = null;
    sparks = [];
    falls = [null, null];
  }

  const movedSince = (frames, frame, seat) => [0, 1, 2].some((i) => frames[frame][seat * 3 + i] !== frames[0][seat * 3 + i]);

  // The first frame where both pens have moved is the hit.
  function findHit(frames) {
    const frame = frames.findIndex((_, i) => movedSince(frames, i, 0) && movedSince(frames, i, 1));
    return frame < 0 ? null : { frame, ...contactPoint(framePens(frames, Math.max(0, frame - 0.5))) };
  }

  function step(now) {
    request = 0;
    if (replay) {
      replay.start ??= now;
      const { frames } = replay;
      const position = Math.min((now - replay.start) / FRAME_MS, frames.length - 1);
      shown = framePens(frames, position);
      if (replay.hit && position >= replay.hit.frame - 0.5) {
        sparks.push({ x: replay.hit.x, y: replay.hit.y, at: now });
        replay.hit = null;
        sound('hit');
        stamp(root, 'THWACK!', 'gold');
      }
      shown.forEach((pen, seat) => {
        if (falls[seat] !== null || !isOff(pen)) return;
        falls[seat] = now;
        sound('out');
        stamp(root, seat === message.you ? 'NOOO 😭' : 'YEET!', seat === message.you ? 'bad' : 'gold');
      });
      if (position >= frames.length - 1) {
        replay = null;
        shown = null;
        refresh();
      }
    }
    sparks = sparks.filter((spark) => now - spark.at < SPARK_MS);
    draw(now);
    const falling = falls.some((start) => start !== null && now - start < FALL_MS);
    // A state update during the replay may already have asked for the next frame.
    if (!request && (replay || sparks.length || falling)) request = requestAnimationFrame(step);
  }

  function startReplay(frames) {
    stopReplay();
    sound('move');
    if (reduced() || frames.length < 2) return;
    shown = framePens(frames, 0);
    replay = { frames, start: null, hit: findHit(frames) };
    request = requestAnimationFrame(step);
  }

  // ---- state

  function headline() {
    const view = message.view;
    if (!view?.pens) return 'Waiting for players.';
    if (replay) return '💨';
    if (message.result) {
      const winner = message.result.winners?.[0];
      if (winner === undefined) return 'Draw.';
      return winner === message.you ? '🏆 You won.' : `🏆 ${seatName(winner)} won.`;
    }
    const whose = view.current === message.you ? 'Your flick!' : `${seatName(view.current)}…`;
    return `${whose} ${view.flicks + 1}/60`;
  }

  function finish() {
    const over = Boolean(message.result);
    if (over && wasOver === false) {
      const winner = message.result.winners?.[0];
      if (message.you !== null && winner !== message.you) sound('lose');
      else {
        sound('win');
        confetti(root);
      }
    }
    wasOver = over;
  }

  function refresh() {
    const view = message.view;
    const mine = isMine();
    status.textContent = headline();
    legend.replaceChildren(...[0, 1].map((seat) => {
      const player = view?.pens ? message.players?.[seat] : null;
      const current = !replay && !message.result && view?.current === seat;
      return el('li', { class: `bg-seat q${seat}${current ? ' is-turn' : ''}`, 'aria-current': current ? 'true' : null },
        player ? avatar(player, 32) : null,
        el('span', { class: 'bg-name' }, view?.pens ? seatName(seat) : 'waiting'),
        el('span', { class: 'px-swatch', role: 'img', 'aria-label': `pen ${seat + 1}` }, String(seat + 1)),
        !replay && view?.out?.[seat] ? el('span', null, '🕳️ off') : null);
    }));
    root.classList.toggle('is-mine', Boolean(mine));
    controls.hidden = !mine;
    canvas.classList.toggle('px-aiming', Boolean(mine));
    if (mine && !wasMine) {
      const me = view.pens[message.you];
      const them = view.pens[1 - message.you];
      angle.set((Math.atan2(them.y - me.y, them.x - me.x) * 180) / Math.PI);
      aim = sliderAim();
    }
    if (!mine) {
      aim = null;
      drag = null;
    }
    wasMine = mine;
    // The winner is only announced once the flick has played out.
    if (!replay) finish();
    draw();
  }

  // ---- drag to flick

  function tablePoint(event) {
    const rect = canvas.getBoundingClientRect();
    const unitsPerPixel = VIEW_W / canvas.clientWidth;
    return {
      x: (event.clientX - rect.left - canvas.clientLeft) * unitsPerPixel - PAD,
      y: (event.clientY - rect.top - canvas.clientTop) * unitsPerPixel - PAD,
      unitsPerPixel,
    };
  }

  canvas.addEventListener('pointerdown', (event) => {
    if (!isMine() || !event.isPrimary || event.button !== 0) return;
    const point = tablePoint(event);
    const pen = message.view.pens[message.you];
    const near = closestOn(pen, point.x, point.y);
    if (Math.hypot(point.x - near.x, point.y - near.y) > GRAB_PIXELS * point.unitsPerPixel) return;
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    const along = (near.x - pen.x) * Math.cos(pen.a) + (near.y - pen.y) * Math.sin(pen.a);
    drag = { id: event.pointerId, offset: clamp(along / HALF, -1, 1), move: null };
    aim = null;
    draw();
  });

  canvas.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const point = tablePoint(event);
    const from = grabPoint(message.view.pens[message.you], drag);
    const length = Math.hypot(point.x - from.x, point.y - from.y);
    // A very short drag cancels the flick.
    drag.move = length < 2 ? null : {
      angle: Math.atan2(point.y - from.y, point.x - from.x),
      power: clamp(length / FULL_DRAG, 0.05, 1),
      offset: drag.offset,
    };
    aim = drag.move;
    draw();
  });

  canvas.addEventListener('pointerup', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const { move } = drag;
    drag = null;
    if (!move) return;
    angle.set((move.angle * 180) / Math.PI);
    power.set(move.power * 100);
    offset.set(move.offset * 100);
    flick(move);
  });

  canvas.addEventListener('pointercancel', () => {
    drag = null;
    aim = null;
    draw();
  });

  const observer = new ResizeObserver(() => draw());
  observer.observe(canvas);

  return {
    update(next) {
      message = next;
      const view = message.view;
      if (view?.pens) {
        // A flick is replayed once. Joining a game midway shows the pens where they are.
        if (seenFlicks !== null && view.flicks !== seenFlicks) startReplay(view.frames);
        seenFlicks = view.flicks;
      }
      refresh();
    },
    destroy() {
      stopReplay();
      observer.disconnect();
      root.remove();
    },
  };
}
