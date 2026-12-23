// Ludo board as SVG. Each seat has its own colour, token shape and token number.
import { el } from '../util.js';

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
const HOMES = [[6.4, 7.5], [7.5, 6.4], [8.6, 7.5], [7.5, 8.6]];

function shape(tag, attrs, ...kids) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  node.append(...kids);
  return node;
}

function tokenShape(quad, x, y) {
  const cls = `lu-token q${quad}`;
  const kind = SHAPES[quad];
  if (kind === 'circle') return shape('circle', { cx: x, cy: y, r: 0.42, class: cls });
  if (kind === 'square') return shape('rect', { x: x - 0.38, y: y - 0.38, width: 0.76, height: 0.76, class: cls });
  if (kind === 'triangle') return shape('path', { d: `M${x} ${y - 0.5}L${x + 0.5} ${y + 0.36}H${x - 0.5}Z`, class: cls });
  return shape('path', { d: `M${x} ${y - 0.52}L${x + 0.52} ${y}L${x} ${y + 0.52}L${x - 0.52} ${y}Z`, class: cls });
}

function drawBase(svg, quads) {
  YARDS.forEach(([x, y], quad) => {
    svg.append(shape('rect', { x: x + 0.1, y: y + 0.1, width: 5.8, height: 5.8, rx: 0.4, class: `lu-yard q${quad}${quads.includes(quad) ? '' : ' unused'}` }));
  });
  RING.forEach(([x, y], i) => {
    const start = i % 13 === 0 ? ` lu-start q${i / 13}` : '';
    svg.append(shape('rect', { x, y, width: 1, height: 1, class: `lu-cell${start}` }));
    if (SAFE.has(i)) {
      const star = shape('text', { x: x + 0.5, y: y + 0.78, class: 'lu-safe' });
      star.textContent = '☆';
      svg.append(star);
    }
  });
  COLUMNS.forEach((cells, quad) => {
    cells.forEach(([x, y]) => svg.append(shape('rect', { x, y, width: 1, height: 1, class: `lu-cell lu-lane q${quad}` })));
  });
  svg.append(shape('rect', { x: 6, y: 6, width: 3, height: 3, class: 'lu-centre' }));
}

export function mount(host, { send, nameOf }) {
  const svg = shape('svg', { viewBox: '-0.05 -0.05 15.1 15.1', class: 'lu-board', role: 'group', 'aria-label': 'Ludo board' });
  const legend = el('ul', { class: 'plain lu-legend' });
  const die = el('p', { class: 'lu-die', role: 'status' });
  const actions = el('div', { class: 'rv-actions' });
  const root = el('div', { class: 'lu' }, legend, svg, die, actions);
  host.append(root);

  function play(move) {
    actions.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    svg.querySelectorAll('[role="button"]').forEach((g) => {
      g.removeAttribute('role');
      g.removeAttribute('tabindex');
      g.classList.remove('legal');
    });
    send(move);
  }

  function update(msg) {
    const view = msg.view;
    const quads = view.starts.slice(0, view.seats).map((start) => Math.floor(start / 13));
    const mine = msg.status === 'playing' && msg.you != null && msg.turn.includes(msg.you);
    const movable = new Set(mine && view.phase === 'move' ? (msg.legal || []).filter((m) => m.token != null).map((m) => m.token) : []);
    const focusKey = document.activeElement?.getAttribute?.('data-token');

    svg.replaceChildren();
    drawBase(svg, quads);

    const stacks = new Map();
    const placed = [];
    view.tokens.forEach((tokens, seat) => {
      if (view.dropped.includes(seat) || seat >= view.seats) return;
      const quad = quads[seat];
      tokens.forEach((pos, token) => {
        let spot;
        if (pos < 0) {
          const [x, y] = YARDS[quad];
          spot = [x + 2 + (token % 2) * 2, y + 2 + Math.floor(token / 2) * 2];
        } else if (pos >= 56) {
          spot = HOMES[quad];
        } else {
          const [x, y] = pos <= 50 ? RING[(view.starts[seat] + pos) % 52] : COLUMNS[quad][pos - 51];
          spot = [x + 0.5, y + 0.5];
        }
        const key = spot.join(',');
        const count = stacks.get(key) || 0;
        stacks.set(key, count + 1);
        placed.push({ seat, quad, token, pos, spot, count });
      });
    });

    for (const { seat, quad, token, pos, spot, count } of placed) {
      const x = spot[0] + (count % 2) * 0.28 - (count > 1 ? 0.14 : 0);
      const y = spot[1] - Math.floor(count / 2) * 0.28;
      const legal = seat === msg.you && movable.has(token);
      let where = `${pos} steps along`;
      if (pos < 0) where = 'in the yard';
      else if (pos >= 56) where = 'home';
      const number = shape('text', { x, y: y + 0.19, class: 'lu-num' });
      number.textContent = String(token + 1);
      const group = shape('g', { class: legal ? 'lu-piece legal' : 'lu-piece', 'data-token': `${seat}-${token}`, 'aria-label': `${nameOf(msg.players[seat])} token ${token + 1}, ${where}` });
      if (legal) {
        group.setAttribute('role', 'button');
        group.setAttribute('tabindex', '0');
        group.append(shape('circle', { cx: x, cy: y, r: 0.72, class: 'lu-hit' }));
        group.addEventListener('click', () => play({ token }));
        group.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          play({ token });
        });
      } else {
        group.setAttribute('role', 'img');
      }
      group.append(tokenShape(quad, x, y), number);
      svg.append(group);
    }
    if (focusKey) svg.querySelector(`[data-token="${focusKey}"][tabindex]`)?.focus();

    legend.replaceChildren(...quads.map((quad, seat) => el('li', { class: view.current === seat && msg.status === 'playing' ? 'is-turn' : '' },
      el('span', { class: `lu-mark q${quad}`, 'aria-hidden': 'true', text: MARKS[quad] }),
      el('span', { text: `${nameOf(msg.players[seat])}${seat === msg.you ? ' (you)' : ''}${view.dropped.includes(seat) ? ', left' : ''}` }),
      view.current === seat && msg.status === 'playing' ? el('span', { class: 'pill', text: 'Turn' }) : null)));

    die.textContent = view.die == null ? '' : `${nameOf(msg.players[view.current])} rolled ${view.die}.`;
    actions.replaceChildren();
    if (mine && view.phase === 'roll') actions.append(el('button', { type: 'button', class: 'btn btn-primary', onclick: () => play({ roll: true }) }, 'Roll die'));
    for (const token of [...movable].sort()) {
      actions.append(el('button', { type: 'button', class: 'btn', onclick: () => play({ token }) }, `Move token ${token + 1}`));
    }
  }

  return {
    update,
    destroy() {
      root.remove();
    },
  };
}
