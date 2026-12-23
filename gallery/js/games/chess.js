// Chess board: select a piece, then a marked square. Legal moves come from the server.
import { el } from '../util.js';

const FILES = 'abcdefgh';
const NAMES = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
// Outline glyphs for white and solid glyphs for black, so the side does not depend on colour. U+FE0E keeps them as text.
const GLYPHS = {
  K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙',
  k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟',
};

function parseFen(fen) {
  const pieces = new Map();
  fen.split(' ')[0].split('/').forEach((row, r) => {
    let file = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) {
        file += Number(ch);
      } else {
        pieces.set(FILES[file] + (8 - r), ch);
        file += 1;
      }
    }
  });
  return pieces;
}

export function mount(host, { send }) {
  const board = el('div', { class: 'ch-board', role: 'group', 'aria-label': 'Chess board. Use the arrow keys to move between squares.' });
  const note = el('p', { class: 'ch-note', role: 'status' });
  const promo = el('div', { class: 'rv-actions', role: 'group', 'aria-label': 'Promote to', hidden: true });
  const history = el('p', { class: 'muted small ch-history' });
  const root = el('div', { class: 'ch' }, note, board, promo, history);
  host.append(root);

  let msg = null;
  let selected = null;
  let focused = null;
  let pieces = new Map();
  let legal = [];
  let order = [];

  function play(move) {
    selected = null;
    promo.hidden = true;
    legal = [];
    draw();
    send(move);
  }

  function choose(square) {
    focused = square;
    promo.hidden = true;
    const moves = legal.filter((m) => m.from === selected && m.to === square);
    if (moves.length) {
      if (!moves[0].promotion) {
        play({ from: selected, to: square });
        return;
      }
      const from = selected;
      promo.replaceChildren(
        el('span', { text: 'Promote to' }),
        ...moves.map((m) => el('button', { type: 'button', class: 'btn', onclick: () => play({ from, to: square, promotion: m.promotion }) }, NAMES[m.promotion])),
        el('button', {
          type: 'button',
          class: 'btn btn-quiet',
          onclick: () => {
            selected = null;
            promo.hidden = true;
            draw();
          },
        }, 'Cancel'));
      promo.hidden = false;
      promo.querySelector('button').focus();
      return;
    }
    selected = legal.some((m) => m.from === square) && square !== selected ? square : null;
    draw();
  }

  function label(square, piece, target) {
    const parts = [square];
    if (piece) parts.push(`${piece === piece.toUpperCase() ? 'white' : 'black'} ${NAMES[piece.toLowerCase()]}`);
    else parts.push('empty');
    if (square === selected) parts.push('selected');
    if (target) parts.push('legal target');
    const last = msg.view.last;
    if (last && (last.from === square || last.to === square)) parts.push('last move');
    return parts.join(', ');
  }

  function draw() {
    const view = msg.view;
    const turnColour = view.fen.split(' ')[1];
    const hadFocus = board.contains(document.activeElement);
    const targets = new Set(legal.filter((m) => m.from === selected).map((m) => m.to));
    const cells = order.map((square, i) => {
      const piece = pieces.get(square);
      const file = FILES.indexOf(square[0]);
      const classes = ['ch-sq', (file + Number(square[1])) % 2 ? 'dark' : 'light'];
      if (view.last && (view.last.from === square || view.last.to === square)) classes.push('last');
      if (square === selected) classes.push('selected');
      if (targets.has(square)) classes.push(piece ? 'target capture' : 'target');
      const inCheck = view.check && piece === (turnColour === 'w' ? 'K' : 'k');
      if (inCheck) classes.push('check');
      return el('button', {
        type: 'button',
        class: classes.join(' '),
        'data-square': square,
        tabindex: square === focused ? '0' : '-1',
        'aria-label': label(square, piece, targets.has(square)) + (inCheck ? ', in check' : ''),
        'aria-pressed': square === selected ? 'true' : null,
        onclick: () => choose(square),
      },
      piece ? el('span', { class: 'ch-piece', 'aria-hidden': 'true', text: `${GLYPHS[piece]}\uFE0E` }) : null,
      i % 8 === 0 ? el('span', { class: 'ch-rank', 'aria-hidden': 'true', text: square[1] }) : null,
      i >= 56 ? el('span', { class: 'ch-file', 'aria-hidden': 'true', text: square[0] }) : null);
    });
    board.replaceChildren(...cells);
    if (hadFocus) board.querySelector(`[data-square="${focused}"]`)?.focus();
  }

  function onKey(event) {
    const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -8, ArrowDown: 8 };
    const step = steps[event.key];
    if (event.key === 'Escape') {
      selected = null;
      promo.hidden = true;
      draw();
      return;
    }
    if (!step) return;
    event.preventDefault();
    const i = order.indexOf(event.target.dataset.square);
    const next = i + step;
    if (next < 0 || next > 63 || (Math.abs(step) === 1 && Math.floor(next / 8) !== Math.floor(i / 8))) return;
    focused = order[next];
    board.querySelectorAll('.ch-sq').forEach((b) => { b.tabIndex = b.dataset.square === focused ? 0 : -1; });
    board.querySelector(`[data-square="${focused}"]`).focus();
  }
  board.addEventListener('keydown', onKey);

  function update(next) {
    const changed = !msg || msg.view.fen !== next.view.fen;
    msg = next;
    const flipped = msg.you === 1;
    order = [];
    for (let row = 0; row < 8; row += 1) {
      for (let col = 0; col < 8; col += 1) {
        order.push(FILES[flipped ? 7 - col : col] + (flipped ? row + 1 : 8 - row));
      }
    }
    pieces = parseFen(msg.view.fen);
    legal = msg.status === 'playing' && msg.you != null && msg.turn.includes(msg.you) ? msg.legal || [] : [];
    if (changed || !legal.length) {
      selected = null;
      promo.hidden = true;
    }
    focused ||= flipped ? 'e7' : 'e2';
    const moves = msg.view.history || [];
    const played = moves.length ? `Last move ${moves[moves.length - 1]}.` : 'No moves yet.';
    note.textContent = `${played}${msg.view.check ? ' Check!' : ''}`;
    history.textContent = moves.map((san, i) => (i % 2 ? san : `${i / 2 + 1}. ${san}`)).join(' ');
    draw();
  }

  return {
    update,
    destroy() {
      root.remove();
    },
  };
}
