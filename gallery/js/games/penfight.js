import { el } from '../util.js';

// Table and pen sizes match the server simulation.
const WIDTH = 100;
const HEIGHT = 60;
const HALF = 7;
const GRAB_PIXELS = 24;
const FULL_DRAG = 35;
const FRAME_MS = 1000 / 24;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

export function mount(host, { send, nameOf }) {
  const status = el('p', { class: 'pen-status', role: 'status' });
  const legend = el('ul', { class: 'pen-legend' });
  const canvas = el('canvas', { class: 'pen-table', role: 'img', 'aria-label': 'Pen fighting table' });

  function slider(label, min, max, value, unit) {
    const output = el('output', null, `${value}${unit}`);
    const input = el('input', {
      type: 'range',
      min,
      max,
      step: 1,
      value,
      oninput: () => {
        output.textContent = `${input.value}${unit}`;
        aim = sliderAim();
        draw();
      },
    });
    input.value = String(value);
    const row = el('label', { class: 'pen-slider' }, el('span', null, label), input, output);
    const set = (next) => {
      input.value = String(Math.round(next));
      output.textContent = `${input.value}${unit}`;
    };
    return { row, input, set };
  }

  const angle = slider('Angle', -180, 180, 0, '°');
  const power = slider('Power', 5, 100, 40, '%');
  const offset = slider('Hit point', -100, 100, 0, '%');
  const flickButton = el('button', { type: 'button', class: 'btn btn-primary pen-button', onclick: () => flick(sliderAim()) }, 'Flick');
  const controls = el('div', { class: 'pen-controls', hidden: true },
    el('p', { class: 'pen-help' }, 'Drag from your pen towards where you want to flick. A longer drag is stronger. Or use the sliders.'),
    angle.row,
    power.row,
    offset.row,
    flickButton);
  const root = el('section', { class: 'pen-board' }, status, legend, canvas, controls);
  host.append(root);

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const darkScheme = window.matchMedia('(prefers-color-scheme: dark)');

  let message = null;
  let seenFlicks = null;
  let replay = null;
  let replayPens = null;
  let drag = null;
  let aim = null;
  let wasMine = false;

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
    send(move);
  }

  function grabPoint(pen, move) {
    const reach = move.offset * HALF;
    return { x: pen.x + Math.cos(pen.a) * reach, y: pen.y + Math.sin(pen.a) * reach };
  }

  function drawPen(context, colours, pen, seat, gone) {
    context.save();
    context.translate(pen.x, pen.y);
    context.globalAlpha = gone ? 0.3 : 1;
    context.rotate(pen.a);
    context.lineCap = 'round';
    context.lineWidth = 2;
    context.strokeStyle = seat === 0 ? colours.first : colours.second;
    context.beginPath();
    context.moveTo(-HALF, 0);
    context.lineTo(HALF, 0);
    context.stroke();
    // The nib end and the seat number tell the pens apart without colour.
    context.fillStyle = colours.text;
    context.beginPath();
    context.arc(HALF, 0, 0.7, 0, Math.PI * 2);
    context.fill();
    context.rotate(-pen.a);
    context.font = '600 4px system-ui, sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(String(seat + 1), 0, -4);
    context.restore();
  }

  function drawAim(context, colours, pen, move) {
    const from = grabPoint(pen, move);
    const length = move.power * FULL_DRAG;
    const toX = from.x + Math.cos(move.angle) * length;
    const toY = from.y + Math.sin(move.angle) * length;
    context.strokeStyle = colours.text;
    context.fillStyle = colours.text;
    context.lineWidth = 0.5;
    context.setLineDash([1.5, 1]);
    context.beginPath();
    context.moveTo(from.x, from.y);
    context.lineTo(toX, toY);
    context.stroke();
    context.setLineDash([]);
    context.beginPath();
    context.arc(from.x, from.y, 1, 0, Math.PI * 2);
    context.arc(toX, toY, 0.6, 0, Math.PI * 2);
    context.fill();
  }

  function draw() {
    const width = canvas.clientWidth;
    if (!width) return;
    const ratio = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round((width * HEIGHT * ratio) / WIDTH);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    const style = getComputedStyle(canvas);
    const token = (name) => style.getPropertyValue(name).trim();
    const colours = { table: token('--raised'), text: token('--text'), first: token('--accent'), second: token('--c3') };
    const context = canvas.getContext('2d');
    context.setTransform(pixelWidth / WIDTH, 0, 0, pixelHeight / HEIGHT, 0, 0);
    context.fillStyle = colours.table;
    context.fillRect(0, 0, WIDTH, HEIGHT);
    const view = message?.view;
    if (!view?.pens) return;
    const pens = replayPens || view.pens;
    pens.forEach((pen, seat) => drawPen(context, colours, pen, seat, !replay && view.out[seat]));
    if (aim && isMine()) drawAim(context, colours, pens[message.you], aim);
  }

  function framePens(frames, position) {
    const low = Math.floor(position);
    const high = Math.min(low + 1, frames.length - 1);
    const part = position - low;
    const mix = (i) => frames[low][i] + (frames[high][i] - frames[low][i]) * part;
    return [0, 3].map((i) => ({ x: mix(i), y: mix(i + 1), a: mix(i + 2) }));
  }

  function stopReplay() {
    if (replay) cancelAnimationFrame(replay.request);
    replay = null;
    replayPens = null;
  }

  function startReplay(frames) {
    stopReplay();
    if (reducedMotion.matches || frames.length < 2) return;
    let start = null;
    replayPens = framePens(frames, 0);
    const step = (now) => {
      start ??= now;
      const position = (now - start) / FRAME_MS;
      if (position >= frames.length - 1) {
        replay = null;
        replayPens = null;
        refresh();
        return;
      }
      replayPens = framePens(frames, position);
      draw();
      replay.request = requestAnimationFrame(step);
    };
    replay = { request: requestAnimationFrame(step) };
  }

  function headline() {
    const view = message.view;
    if (!view?.pens) return 'Waiting for players.';
    if (replay) return 'Flick in progress.';
    if (message.result) {
      const winner = message.result.winners?.[0];
      if (winner === undefined) return 'The game ended in a draw.';
      return winner === message.you ? 'You won.' : `${seatName(winner)} won.`;
    }
    const whose = view.current === message.you ? 'Your turn to flick.' : `${seatName(view.current)} to flick.`;
    return `${whose} Flick ${view.flicks + 1} of 60.`;
  }

  function refresh() {
    const view = message.view;
    const mine = isMine();
    status.textContent = headline();
    legend.replaceChildren(...[0, 1].map((seat) => el('li', { class: `pen-player pen-player-${seat + 1}` },
      el('span', { class: 'pen-swatch', 'aria-hidden': 'true' }),
      `${seat + 1}: ${view?.pens ? seatName(seat) : 'waiting'}`,
      !replay && view?.out?.[seat] ? ' (off the table)' : '')));
    controls.hidden = !mine;
    canvas.classList.toggle('pen-aiming', Boolean(mine));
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
    draw();
  }

  function tablePoint(event) {
    const box = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) / box.width) * WIDTH,
      y: ((event.clientY - box.top) / box.height) * HEIGHT,
      unitsPerPixel: WIDTH / box.width,
    };
  }

  canvas.addEventListener('pointerdown', (event) => {
    if (!isMine() || !event.isPrimary || event.button !== 0) return;
    const point = tablePoint(event);
    const pen = message.view.pens[message.you];
    const ax = Math.cos(pen.a);
    const ay = Math.sin(pen.a);
    const along = clamp((point.x - pen.x) * ax + (point.y - pen.y) * ay, -HALF, HALF);
    const distance = Math.hypot(point.x - pen.x - ax * along, point.y - pen.y - ay * along);
    if (distance > GRAB_PIXELS * point.unitsPerPixel) return;
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, offset: along / HALF, move: null };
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
  const redraw = () => draw();
  window.addEventListener('themechange', redraw);
  darkScheme.addEventListener('change', redraw);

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
      window.removeEventListener('themechange', redraw);
      darkScheme.removeEventListener('change', redraw);
      root.remove();
    },
  };
}
