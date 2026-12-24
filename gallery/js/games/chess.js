// Chess board: drag a piece, or tap it and then a marked square. Legal moves come from the server.
// `mount` is the live table; `replay` steps through a finished game from its SAN moves.
import { el, plural } from '../util.js';
import { mountToss } from './toss.js';
import { reduced, sound, buzz, moment, avatar, versus, podium } from './fx.js';

const FILES = 'abcdefgh';
const NAMES = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
const VALUES = { q: 9, r: 5, b: 3, n: 3, p: 1 };
const COLOUR = { w: 'white', b: 'black' };
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
const SLIDE_MS = 260;
const PLAY_STEP_MS = 900;
// States closer together than this are a catch-up, not moves to watch.
const QUICK_MS = 350;
const FALL_MS = 700;
const PARKED_MS = 5000;

// ---- positions and SAN (the browser has no chess.js)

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

const colourOf = (piece) => (piece === piece.toUpperCase() ? 'w' : 'b');
const fileOf = (square) => FILES.indexOf(square[0]);
const rankOf = (square) => Number(square[1]);

// Whether `piece` standing on `from` attacks `to`.
function attacks(pieces, piece, from, to) {
  const df = fileOf(to) - fileOf(from);
  const dr = rankOf(to) - rankOf(from);
  if (!df && !dr) return false;
  const type = piece.toLowerCase();
  if (type === 'p') return Math.abs(df) === 1 && dr === (colourOf(piece) === 'w' ? 1 : -1);
  if (type === 'n') return Math.abs(df * dr) === 2;
  if (type === 'k') return Math.abs(df) <= 1 && Math.abs(dr) <= 1;
  const straight = !df || !dr;
  const diagonal = Math.abs(df) === Math.abs(dr);
  if (!(type === 'r' ? straight : type === 'b' ? diagonal : straight || diagonal)) return false;
  const steps = Math.max(Math.abs(df), Math.abs(dr));
  for (let i = 1; i < steps; i += 1) {
    if (pieces.has(FILES[fileOf(from) + Math.sign(df) * i] + (rankOf(from) + Math.sign(dr) * i))) return false;
  }
  return true;
}

// A pinned piece may not move: true if the mover's king would be attacked afterwards.
function exposes(pieces, from, to) {
  const after = new Map(pieces);
  const piece = after.get(from);
  after.delete(from);
  after.set(to, piece);
  const colour = colourOf(piece);
  const king = colour === 'w' ? 'K' : 'k';
  const at = [...after].find(([, p]) => p === king)?.[0];
  return !!at && [...after].some(([square, p]) => colourOf(p) !== colour && attacks(after, p, square, at));
}

export function startPosition() {
  return { pieces: parseFen(START), turn: 'w' };
}

// Applies one legal SAN move and returns the new position plus what happened. Throws on text it cannot place.
export function applySan(position, san) {
  const { turn } = position;
  const pieces = new Map(position.pieces);
  const own = (letter) => (turn === 'w' ? letter.toUpperCase() : letter.toLowerCase());
  const move = { san, colour: turn, from: null, to: null, captured: null, capturedAt: null, rook: null, promotion: null };
  const text = san.replace(/[+#!?]+$/, '');
  const relocate = (from, to) => {
    pieces.set(to, pieces.get(from));
    pieces.delete(from);
  };

  if (text === 'O-O' || text === 'O-O-O') {
    const rank = turn === 'w' ? 1 : 8;
    const long = text === 'O-O-O';
    move.from = `e${rank}`;
    move.to = `${long ? 'c' : 'g'}${rank}`;
    move.rook = { from: `${long ? 'a' : 'h'}${rank}`, to: `${long ? 'd' : 'f'}${rank}` };
    relocate(move.from, move.to);
    relocate(move.rook.from, move.rook.to);
  } else {
    const parts = /^([KQRBN])?([a-h])?([1-8])?(x)?([a-h][1-8])(?:=([QRBN]))?$/.exec(text);
    if (!parts) throw new Error(`bad move ${san}`);
    const [, letter, file, rank, takes, to, promotion] = parts;
    const piece = own(letter || 'p');
    let from;
    if (letter) {
      from = [...pieces.keys()].find((square) => pieces.get(square) === piece
        && (!file || square[0] === file) && (!rank || square[1] === rank)
        && attacks(pieces, piece, square, to) && !exposes(pieces, square, to));
    } else {
      const back = turn === 'w' ? -1 : 1;
      const near = (takes ? file : to[0]) + (rankOf(to) + back);
      from = pieces.get(near) === piece || takes ? near : to[0] + (rankOf(to) + 2 * back);
    }
    if (!from || pieces.get(from) !== piece) throw new Error(`bad move ${san}`);
    move.from = from;
    move.to = to;
    if (takes) {
      // An empty target on a capture is en passant.
      move.capturedAt = pieces.has(to) ? to : to[0] + from[1];
      move.captured = pieces.get(move.capturedAt);
      pieces.delete(move.capturedAt);
    }
    relocate(from, to);
    if (promotion) {
      move.promotion = promotion.toLowerCase();
      pieces.set(to, own(promotion));
    }
  }
  return { pieces, turn: turn === 'w' ? 'b' : 'w', move };
}

// Every position of a game, [start, after move 1, ...]. Stops early at a move it cannot read.
function positions(moves) {
  const list = [startPosition()];
  for (const san of moves) {
    try {
      list.push(applySan(list[list.length - 1], san));
    } catch {
      break;
    }
  }
  return list;
}

// ---- piece art (original, 45 x 45, filled by CSS)

const BASE = 'M10 40.5c0-3 2.5-5 5-5h15c2.5 0 5 2 5 5z';
const SHAPES = {
  p: [['body', `M22.5 9a6.5 6.5 0 0 1 4 11.6c1.6.9 3 1.8 3 3.4h-3c0 5 2.5 8.500 5 11.500h-18c2.500-3 5-6.500 5-11.500h-3c0-1.6 1.400-2.500 3-3.4A6.500 6.500 0 0 1 22.500 9z`], ['body', BASE]],
  r: [['body', 'M11 8h5v4h4V8h5v4h4V8h5v9l-4 3.500V30l3 5.500H12L15 30v-9.500L11 17z'], ['body', BASE], ['line', 'M15 20.500h15M15 30h15']],
  n: [['body', 'M15 35.500c0-8 3-10.500 6.500-14-3 .500-5.500 1.500-7 4-2.500 1-5.500-.500-5.500-3.500 2-3 5-7 7.500-9.500l1-6.500 4.500 4c8 .500 12.500 7 12.500 14.500 0 5-.500 8-1.500 11z'], ['body', BASE], ['dot', 'M19.500 14.500a1.700 1.700 0 1 0 .1 0z'], ['line', 'M26 12c4 3 5.500 8 4.500 15']],
  b: [['body', 'M22.500 4.500a3 3 0 1 1-.1 0z'], ['body', 'M22.500 10c6 4 9 9 9 13.500 0 3.500-2 5.500-3.500 6.500l2 5.500H15l2-5.500c-1.500-1-3.500-3-3.500-6.500 0-4.500 3-9.500 9-13.500z'], ['body', BASE], ['line', 'M22.500 16v10M18.500 20h8M17 30h11']],
  q: [['body', 'M11 35.500 7 14l8.500 10L16 9l6.500 14L29 9l.500 15L38 14l-4 21.500z'], ['body', BASE], ['body', 'M7 9.500a3 3 0 1 1-.1 0zM16 4.500a3 3 0 1 1-.1 0zM29 4.500a3 3 0 1 1-.1 0zM38 9.500a3 3 0 1 1-.1 0z'], ['line', 'M12 31h21']],
  k: [['body', 'M20.500 3h4v4h4v4h-4v5h-4v-5h-4V7h4z'], ['body', 'M12 35.500C5 27 7 17 15 16.500c4 0 6.500 2.500 7.500 5 1-2.500 3.500-5 7.500-5 8 .500 10 10.500 3 19z'], ['body', BASE], ['line', 'M22.500 22v9M12.500 31.500c6-2 14-2 20 0']],
};

function svg(viewBox, paths, attrs) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  node.setAttribute('viewBox', viewBox);
  node.setAttribute('aria-hidden', 'true');
  node.setAttribute('focusable', 'false');
  for (const [name, value] of Object.entries(attrs || {})) node.setAttribute(name, value);
  for (const [cls, d] of paths) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('class', cls);
    path.setAttribute('d', d);
    node.append(path);
  }
  return node;
}

const art = (piece) => svg('0 0 45 45', SHAPES[piece.toLowerCase()], { class: `cx-art cx-${colourOf(piece)}` });

// ---- the board, shared by the live table and the replay

function squareOrder(flipped) {
  const order = [];
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      order.push(FILES[flipped ? 7 - col : col] + (flipped ? row + 1 : 8 - row));
    }
  }
  return order;
}

// Squares are kept between draws (focus and running animations survive); only changed pieces are replaced.
function createBoard(attrs, onPick) {
  const node = el('div', { class: 'cx-board', ...attrs });
  let order = [];
  let cells = new Map();

  function orient(flipped) {
    const next = squareOrder(flipped);
    if (next[0] === order[0]) return;
    order = next;
    cells = new Map(order.map((square, i) => {
      const dark = (fileOf(square) + rankOf(square)) % 2;
      const cell = el(onPick ? 'button' : 'div', {
        type: onPick ? 'button' : null,
        class: 'cx-sq',
        'data-square': square,
        'data-tone': dark ? 'dark' : 'light',
        onclick: onPick ? (event) => onPick(square, event) : null,
      },
      el('span', { class: 'cx-slot', 'aria-hidden': 'true' }),
      i % 8 === 0 ? el('span', { class: 'cx-rank', 'aria-hidden': 'true', text: square[1] }) : null,
      i >= 56 ? el('span', { class: 'cx-file', 'aria-hidden': 'true', text: square[0] }) : null);
      return [square, cell];
    }));
    node.replaceChildren(...cells.values());
  }

  function place(pieces) {
    for (const [square, cell] of cells) {
      const slot = cell.querySelector(':scope > .cx-slot:not(.cx-gone)');
      const piece = pieces.get(square) || '';
      if ((slot.dataset.piece || '') === piece) continue;
      slot.dataset.piece = piece;
      slot.replaceChildren(...(piece ? [art(piece)] : []));
    }
  }

  // The piece now on `to` glides in from `from`.
  function slide(from, to) {
    const slot = cells.get(to)?.querySelector(':scope > .cx-slot:not(.cx-gone)');
    if (!slot || reduced() || !slot.animate) return;
    const a = order.indexOf(from);
    const b = order.indexOf(to);
    const dx = ((a % 8) - (b % 8)) * 100;
    const dy = (Math.floor(a / 8) - Math.floor(b / 8)) * 100;
    slot.animate(
      [{ transform: `translate(${dx}%, ${dy}%)`, zIndex: 3 }, { transform: 'translate(0, 0)', zIndex: 3 }],
      { duration: SLIDE_MS, easing: 'cubic-bezier(.3, .7, .3, 1)' });
  }

  // The captured piece shrinks away under the piece that took it.
  function fade(square, piece) {
    const cell = cells.get(square);
    if (!cell || reduced() || !cell.animate) return;
    const gone = el('span', { class: 'cx-slot cx-gone', 'aria-hidden': 'true' }, art(piece));
    cell.prepend(gone);
    gone.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.4)' }], { duration: SLIDE_MS + 120, fill: 'forwards' })
      .onfinish = () => gone.remove();
  }

  return { node, orient, place, slide, fade, cell: (square) => cells.get(square), cells: () => cells, order: () => order };
}

// The slide and fade for a move that has just been placed on the board.
function animateMove(board, move, dragged = false) {
  if (move.capturedAt) board.fade(move.capturedAt, move.captured);
  if (!dragged) board.slide(move.from, move.to);
  if (move.rook) board.slide(move.rook.from, move.rook.to);
}

function moveList(onPick) {
  const node = el('ol', { class: 'cx-moves', 'aria-label': 'Moves' });
  let shown = '';
  function draw(moves, current) {
    const key = `${current}:${moves.join(' ')}`;
    if (key === shown) return;
    shown = key;
    const chip = (san, i) => el(onPick ? 'button' : 'span', {
      type: onPick ? 'button' : null,
      class: i === current - 1 ? 'cx-move is-current' : 'cx-move',
      'aria-current': i === current - 1 ? 'step' : null,
      onclick: onPick ? () => onPick(i + 1) : null,
      text: san,
    });
    const rows = [];
    for (let i = 0; i < moves.length; i += 2) {
      rows.push(el('li', {},
        el('span', { class: 'cx-num', text: `${i / 2 + 1}.` }),
        chip(moves[i], i),
        i + 1 < moves.length ? chip(moves[i + 1], i + 1) : null));
    }
    node.replaceChildren(...rows);
    node.hidden = !rows.length;
    // Keep the current move in view without scrolling the page.
    const active = node.querySelector('.is-current');
    if (active) node.scrollLeft = active.parentElement.offsetLeft - node.clientWidth / 2;
    else node.scrollLeft = 0;
  }
  return { node, draw };
}

// Pieces each side has taken, and how far ahead in material each side is.
function tallies(list) {
  const taken = { w: [], b: [] };
  for (const { move } of list) if (move?.captured) taken[move.colour].push(move.captured);
  for (const side of Object.values(taken)) side.sort((a, b) => VALUES[b.toLowerCase()] - VALUES[a.toLowerCase()]);
  const lead = { w: 0, b: 0 };
  for (const piece of list[list.length - 1].pieces.values()) lead[colourOf(piece)] += VALUES[piece.toLowerCase()] || 0;
  return { taken, lead: { w: lead.w - lead.b, b: lead.b - lead.w } };
}

function fillTray(tray, taken, lead) {
  tray.replaceChildren(...taken.map(art), lead > 0 ? el('b', { class: 'cx-lead', text: `+${lead}` }) : '');
  tray.setAttribute('aria-label', taken.length ? `Captured: ${taken.map((p) => NAMES[p.toLowerCase()]).join(', ')}` : 'Nothing captured');
}

// ---- what the finished game was, worked out from its moves

// Why a game with no winner ended. The server only says that it is a draw.
function drawReason(list) {
  const end = list.at(-1);
  const others = [...end.pieces].filter(([, piece]) => piece.toLowerCase() !== 'k');
  const minor = others.length === 1 && 'bn'.includes(others[0][1].toLowerCase());
  const oneColourBishops = others.every(([square, piece]) => piece.toLowerCase() === 'b'
    && (fileOf(square) + rankOf(square)) % 2 === (fileOf(others[0][0]) + rankOf(others[0][0])) % 2);
  if (minor || oneColourBishops) return 'too few pieces to mate';
  const key = ({ pieces, turn }) => `${turn} ${[...pieces].map((entry) => entry.join('')).sort().join()}`;
  const last = key(end);
  if (list.filter((position) => key(position) === last).length >= 3) return 'the same position three times';
  const quiet = list.slice(-100).every(({ move }) => move && !move.captured && !/^[a-h]/.test(move.san));
  return list.length > 100 && quiet ? 'the fifty move rule' : 'stalemate';
}

// At most two true and friendly things about the game.
function facts(list, nameFor) {
  const found = [];
  const moves = list.slice(1).map((position) => position.move);
  const promoted = moves.find((move) => move.promotion);
  if (promoted) found.push(`${nameFor(promoted.colour)} turned a pawn into a ${NAMES[promoted.promotion]}.`);
  const last = moves.at(-1);
  if (last.san.endsWith('#')) {
    found.push(`The ${NAMES[list.at(-1).pieces.get(last.to).toLowerCase()]} gave the checkmate.`);
  }
  const travelled = new Map(); // square -> moves made by the piece standing there
  let busiest = { count: 2 };
  for (const move of moves) {
    const count = (travelled.get(move.from) || 0) + 1;
    travelled.delete(move.from);
    travelled.set(move.to, count);
    if (move.rook) {
      travelled.set(move.rook.to, (travelled.get(move.rook.from) || 0) + 1);
      travelled.delete(move.rook.from);
    }
    if (count > busiest.count) {
      const position = list[moves.indexOf(move) + 1];
      busiest = { count, colour: move.colour, piece: position.pieces.get(move.to).toLowerCase() };
    }
  }
  if (busiest.piece) found.push(`${nameFor(busiest.colour)}'s ${NAMES[busiest.piece]} was busiest, with ${busiest.count} moves.`);
  const castled = moves.filter((move) => move.rook);
  if (castled.length === 2) found.push('Both kings castled to safety.');
  else if (castled.length) found.push(`${nameFor(castled[0].colour)} castled to keep the king safe.`);
  const taken = moves.filter((move) => move.captured).length;
  if (taken >= 6) found.push(`${taken} pieces were captured.`);
  return found.slice(0, 2);
}

// "White knight from g1 to f3."
function spokenMove(move, piece) {
  const side = move.colour === 'w' ? 'White' : 'Black';
  let text = `${side} ${NAMES[piece.toLowerCase()]} from ${move.from} to ${move.to}`;
  if (move.rook) text = `${side} castles ${move.to[0] === 'g' ? 'short' : 'long'}`;
  else if (move.promotion) text = `${side} pawn to ${move.to}, now a ${NAMES[move.promotion]}`;
  if (move.captured) text += `, takes ${NAMES[move.captured.toLowerCase()]}`;
  if (move.san.endsWith('#')) return `${text}. Checkmate.`;
  return move.san.endsWith('+') ? `${text}. Check.` : `${text}.`;
}

// ---- live table

export function mount(host, { send, nameOf, ui }) {
  const toss = el('div', { class: 'cx-toss' });
  const spoken = el('p', { class: 'cx-sr', role: 'status' });
  const board = createBoard({ role: 'group', 'aria-label': 'Chess board. Use the arrow keys to move between squares.' }, choose);
  const promo = el('div', { class: 'cx-promo', role: 'group', 'aria-label': 'Promote to', hidden: true });
  const stage = el('div', { class: 'cx-stage' }, board.node, promo, toss);
  const top = playerBar();
  const bottom = playerBar();
  const endTitle = el('strong', { class: 'cx-end-title' });
  const endHow = el('span');
  const endFacts = el('span', { class: 'cx-facts' });
  const end = el('div', { class: 'cx-end', hidden: true }, endTitle, endHow, endFacts);
  const root = el('div', { class: 'cx cx-live' }, end, top.node, el('div', { class: 'cx-fit' }, stage), bottom.node, spoken);
  host.append(root);
  const coin = mountToss(toss, { send, nameOf, choices: [{ id: 'white', label: 'White' }, { id: 'black', label: 'Black' }] });

  // The sheet: the result, what has been taken, and every move.
  const history = moveList();
  const places = el('div');
  const takenBy = { w: el('span', { class: 'cx-name' }), b: el('span', { class: 'cx-name' }) };
  const trays = { w: el('span', { class: 'cx-tray', role: 'img' }), b: el('span', { class: 'cx-tray', role: 'img' }) };
  const noMoves = el('p', { class: 'cx-none', text: 'No moves yet.' });
  const sheet = el('div', { class: 'cx-sheet' }, places,
    ['w', 'b'].map((colour) => el('div', { class: 'cx-taken' },
      el('span', { class: 'cx-dot', 'data-colour': colour, role: 'img', 'aria-label': COLOUR[colour] }), takenBy[colour], trays[colour])),
    noMoves, history.node);

  let msg = null;
  let selected = null;
  let focused = null;
  let pieces = new Map();
  let legal = [];
  let list = [startPosition()];
  let press = null; // a pointer holding a piece: becomes a drag once it has moved
  let parked = null; // a dropped piece waiting for the server: { ghost, from, to }
  let swallowClick = false;
  let lastMoveAt = 0;
  const timers = new Set();

  function later(ms, run) {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
  }

  function playerBar() {
    const face = el('span', { class: 'cx-face' });
    const name = el('b', { class: 'cx-name' });
    const dot = el('span', { class: 'cx-dot', role: 'img' });
    const tray = el('span', { class: 'cx-tray', role: 'img' });
    const tag = el('span', { class: 'cx-tag' });
    const node = el('div', { class: 'cx-player' }, face,
      el('span', { class: 'cx-who' }, el('span', { class: 'cx-title' }, dot, name), tray), tag);
    let shownFor = '';
    return {
      node,
      draw(seat, colour, tally) {
        const player = msg.players?.[seat];
        const key = player ? `${seat}:${player.uid}` : String(seat);
        if (key !== shownFor) {
          shownFor = key;
          face.replaceChildren(...(player ? [avatar(player, 32)] : []));
        }
        const view = msg.view;
        name.textContent = seat === msg.you ? 'You' : nameOf(seat);
        dot.hidden = view.white == null;
        dot.dataset.colour = colour;
        dot.setAttribute('aria-label', `plays ${COLOUR[colour]}`);
        fillTray(tray, tally.taken[colour], tally.lead[colour]);
        const toMove = msg.status === 'playing' && view.phase === 'play' && !!msg.turn?.includes(seat);
        node.classList.toggle('is-turn', toMove);
        node.classList.toggle('is-check', toMove && view.check);
        tag.hidden = !toMove;
        if (view.check) tag.textContent = 'Check';
        else tag.textContent = seat === msg.you ? 'Your move' : 'To move';
      },
    };
  }

  // ---- moving

  function play(move) {
    selected = null;
    promo.hidden = true;
    legal = [];
    draw();
    send(move);
  }

  function cancelPromotion() {
    const square = focused;
    selected = null;
    promo.hidden = true;
    unpark();
    draw();
    board.cell(square)?.focus();
  }

  // Beside the pawn's column, on the side with more room, running down from the far rank.
  function showPromotion(from, to, moves) {
    const colour = colourOf(pieces.get(from));
    const column = board.order().indexOf(to) % 8;
    promo.style.left = column < 4 ? `${(column + 1) * 12.5}%` : 'auto';
    promo.style.right = column < 4 ? 'auto' : `${(8 - column) * 12.5}%`;
    promo.replaceChildren(
      ...moves.map((m) => el('button', {
        type: 'button',
        class: 'cx-pick',
        'aria-label': `Promote to ${NAMES[m.promotion]}`,
        onclick: () => play({ from, to, promotion: m.promotion }),
      }, art(colour === 'w' ? m.promotion.toUpperCase() : m.promotion))),
      el('button', { type: 'button', class: 'cx-pick cx-cancel', 'aria-label': 'Cancel', onclick: cancelPromotion }, '\u00d7'));
    promo.hidden = false;
    draw();
    promo.querySelector('button').focus();
  }

  function choose(square, event) {
    // The click that a browser may send after a drag.
    if (swallowClick && event?.detail) return;
    focused = square;
    promo.hidden = true;
    const moves = legal.filter((m) => m.from === selected && m.to === square);
    if (moves.length) {
      if (moves[0].promotion) showPromotion(selected, square, moves);
      else play({ from: selected, to: square });
      return;
    }
    unpark();
    selected = legal.some((m) => m.from === square) && square !== selected ? square : null;
    draw();
  }

  // ---- dragging

  function squareAt(x, y) {
    const box = board.node.getBoundingClientRect();
    const column = Math.floor((x - box.left) / (box.width / 8));
    const row = Math.floor((y - box.top) / (box.height / 8));
    return column < 0 || column > 7 || row < 0 || row > 7 ? null : board.order()[row * 8 + column];
  }

  // Where the ghost sits when its middle is at x, y on the screen.
  function ghostAt(x, y) {
    const box = stage.getBoundingClientRect();
    return `translate(${x - box.left}px, ${y - box.top}px) translate(-50%, -50%)`;
  }

  function middleOf(square) {
    const box = board.cell(square).getBoundingClientRect();
    return ghostAt(box.left + box.width / 2, box.top + box.height / 2);
  }

  function mark(square) {
    for (const [name, cell] of board.cells()) cell.classList.toggle('over', name === square);
  }

  function unpark() {
    if (!parked) return;
    parked.ghost.remove();
    board.cell(parked.from)?.classList.remove('lifted');
    board.cell(parked.to)?.classList.remove('landing');
    parked = null;
  }

  function dropDrag() {
    if (!press) return;
    if (press.ghost) {
      press.ghost.remove();
      board.cell(press.from)?.classList.remove('lifted');
      mark(null);
    }
    press = null;
  }

  function onPointerDown(event) {
    swallowClick = false;
    if (!event.isPrimary || event.button > 0) return;
    dropDrag();
    const square = event.target.closest('.cx-sq')?.dataset.square;
    if (!square || parked || !legal.some((m) => m.from === square)) return;
    press = { id: event.pointerId, from: square, x: event.clientX, y: event.clientY, touch: event.pointerType !== 'mouse', ghost: null };
  }

  // The point the dragged piece is over. Under a finger the piece is held above it, so it can be seen.
  function held(event) {
    const size = board.node.getBoundingClientRect().width / 8;
    return { x: event.clientX, y: event.clientY - (press.touch ? size * 1.15 : 0), size };
  }

  function onPointerMove(event) {
    if (!press || event.pointerId !== press.id) return;
    const { x, y, size } = held(event);
    if (!press.ghost) {
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < Math.max(8, size * 0.35)) return;
      board.node.setPointerCapture(press.id);
      selected = press.from;
      focused = press.from;
      promo.hidden = true;
      draw();
      press.ghost = el('span', { class: 'cx-ghost', 'aria-hidden': 'true' }, art(pieces.get(press.from)));
      press.ghost.style.width = press.ghost.style.height = `${size * 1.45}px`;
      stage.append(press.ghost);
      board.cell(press.from).classList.add('lifted');
      buzz('tap');
    }
    press.ghost.style.transform = ghostAt(x, y);
    mark(squareAt(x, y));
  }

  function onPointerUp(event) {
    if (!press || event.pointerId !== press.id) return;
    if (!press.ghost) {
      press = null;
      return;
    }
    swallowClick = true;
    const { x, y, size } = held(event);
    const { from, ghost } = press;
    const to = squareAt(x, y);
    press = null;
    mark(null);
    ghost.style.width = ghost.style.height = `${size}px`;
    if (to && legal.some((m) => m.from === from && m.to === to)) {
      ghost.style.transform = middleOf(to);
      ghost.classList.add('is-down');
      parked = { ghost, from, to };
      board.cell(to).classList.add('landing');
      // A refused move sends no new board, so the piece goes home by itself.
      later(PARKED_MS, () => {
        if (parked?.ghost !== ghost || !promo.hidden) return;
        unpark();
        update(msg);
      });
      choose(to);
      return;
    }
    const home = () => {
      ghost.remove();
      board.cell(from)?.classList.remove('lifted');
    };
    if (reduced() || !ghost.animate) {
      home();
      return;
    }
    ghost.animate([{ transform: ghostAt(x, y) }, { transform: middleOf(from) }], { duration: 180, easing: 'ease-out', fill: 'forwards' })
      .onfinish = home;
  }

  // ---- drawing

  function label(square, piece, target, inCheck) {
    const parts = [square];
    parts.push(piece ? `${COLOUR[colourOf(piece)]} ${NAMES[piece.toLowerCase()]}` : 'empty');
    if (square === selected) parts.push('selected');
    if (target) parts.push('legal target');
    const last = msg.view.last;
    if (last && (last.from === square || last.to === square)) parts.push('last move');
    if (inCheck) parts.push('in check');
    return parts.join(', ');
  }

  function draw() {
    const view = msg.view;
    const king = view.fen.split(' ')[1] === 'w' ? 'K' : 'k';
    const mate = view.check && !!view.history?.at(-1)?.endsWith('#');
    const targets = new Set(legal.filter((m) => m.from === selected).map((m) => m.to));
    board.place(pieces);
    for (const [square, cell] of board.cells()) {
      const piece = pieces.get(square);
      const inCheck = view.check && piece === king;
      cell.classList.toggle('last', !!view.last && (view.last.from === square || view.last.to === square));
      cell.classList.toggle('selected', square === selected);
      cell.classList.toggle('movable', legal.some((m) => m.from === square));
      cell.classList.toggle('target', targets.has(square));
      cell.classList.toggle('capture', targets.has(square) && !!piece);
      cell.classList.toggle('check', inCheck);
      cell.classList.toggle('mated', mate && piece === king);
      cell.tabIndex = square === focused ? 0 : -1;
      cell.setAttribute('aria-label', label(square, piece, targets.has(square), inCheck));
      if (square === selected) cell.setAttribute('aria-pressed', 'true');
      else cell.removeAttribute('aria-pressed');
    }
  }

  function seatOf(colour) {
    const white = msg.view.white ?? 0;
    return colour === 'w' ? white : 1 - white;
  }

  function resultText() {
    const result = msg.result || {};
    const winner = result.winners?.[0];
    const parsed = list.length - 1 === (msg.view.history?.length || 0);
    if (result.draw) return { title: 'Draw', how: parsed ? `By ${drawReason(list)}` : '' };
    if (winner == null) return { title: 'Game over', how: '' };
    const title = winner === msg.you ? 'You win' : `${nameOf(winner)} wins`;
    let how = { resign: 'by resignation', timeout: 'on time', forfeit: 'by forfeit' }[result.reason] || '';
    if (msg.view.history?.at(-1)?.endsWith('#')) how = 'by checkmate';
    return { title, how: how && how[0].toUpperCase() + how.slice(1) };
  }

  function drawEnd() {
    const over = msg.status === 'finished';
    end.hidden = !over;
    root.classList.toggle('is-over', over);
    if (!over) {
      places.replaceChildren();
      return;
    }
    const moves = msg.view.history || [];
    const { title, how } = resultText();
    const turn = Math.ceil(moves.length / 2);
    endTitle.textContent = title;
    endHow.textContent = [how, turn ? `on move ${turn}` : ''].filter(Boolean).join(' ') || 'No moves were played.';
    const known = msg.view.white != null && moves.length && list.length - 1 === moves.length;
    endFacts.textContent = known ? facts(list, (colour) => nameOf(seatOf(colour))).join(' ') : '';

    const winner = msg.result?.winners?.[0];
    const seats = [0, 1].filter((seat) => msg.players?.[seat]).sort((a, b) => (b === winner) - (a === winner));
    places.replaceChildren(podium({
      title,
      places: seats.map((seat, i) => ({
        player: msg.players[seat],
        rank: msg.result?.draw ? 1 : i + 1,
        line: msg.view.white == null ? '' : COLOUR[seat === msg.view.white ? 'w' : 'b'],
      })),
    }), el('p', { class: 'cx-none', text: `${how} after ${plural(turn, 'move')}`.trim() }));
  }

  function drawSheet(tally) {
    if (!ui || msg.view.white == null) return;
    const moves = msg.view.history || [];
    for (const colour of ['w', 'b']) {
      takenBy[colour].textContent = `${nameOf(seatOf(colour))} took`;
      fillTray(trays[colour], tally.taken[colour], tally.lead[colour]);
    }
    noMoves.hidden = moves.length > 0;
    history.draw(moves, moves.length);
    ui.sheet('moves', { icon: '\ud83d\udcdc', label: 'Moves', content: sheet });
  }

  // ---- sounds and moments for what has just happened

  function checkmate() {
    sound('die-land');
    buzz(msg.you == null || msg.result?.winners?.[0] === msg.you ? 'good' : 'bad');
    later(reduced() ? 0 : FALL_MS, () => {
      moment(stage, 'Checkmate', { level: 'medium', tone: 'neutral' });
      sound(msg.you != null && msg.result?.winners?.[0] !== msg.you ? 'lose' : 'turn');
    });
  }

  function celebrate(move, dragged) {
    animateMove(board, move, dragged);
    if (move.san.endsWith('#')) {
      checkmate();
      return;
    }
    if (move.rook) {
      sound('wood');
      later(150, () => sound('wood'));
    } else {
      sound(move.captured ? 'die-land' : 'wood');
    }
    if (msg.view.check) {
      later(120, () => sound('clock'));
      buzz('turn');
      moment(stage, 'Check', { level: 'small', tone: 'bad' });
    } else if (move.captured || msg.turn?.includes(msg.you)) {
      buzz('tap');
    }
  }

  function finale() {
    const result = msg.result || {};
    moment(stage, result.draw ? 'Draw' : 'Game over', { level: 'medium', tone: 'neutral' });
    if (result.draw) sound('turn');
    else sound(msg.you != null && result.winners?.[0] !== msg.you ? 'lose' : 'turn');
  }

  function intro() {
    versus(root, ['w', 'b'].map((colour) => {
      const seat = seatOf(colour);
      return { name: nameOf(seat), players: [msg.players?.[seat] || { label: nameOf(seat) }] };
    }), `${nameOf(seatOf('w'))} plays white and starts`);
  }

  // ---- keys, visibility and new states

  function onKey(event) {
    swallowClick = false;
    const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -8, ArrowDown: 8 };
    const step = steps[event.key];
    if (event.key === 'Escape') {
      dropDrag();
      cancelPromotion();
      return;
    }
    if (!step) return;
    event.preventDefault();
    const order = board.order();
    const i = order.indexOf(event.target.dataset.square);
    const next = i + step;
    if (next < 0 || next > 63 || (Math.abs(step) === 1 && Math.floor(next / 8) !== Math.floor(i / 8))) return;
    focused = order[next];
    for (const [square, cell] of board.cells()) cell.tabIndex = square === focused ? 0 : -1;
    board.cell(focused).focus();
  }

  const still = () => {
    for (const animation of root.getAnimations?.({ subtree: true }) ?? []) {
      // Endless ones cannot be finished.
      if (animation.effect?.getTiming().iterations !== Infinity) animation.finish();
    }
  };
  const onHidden = () => {
    if (!document.hidden) return;
    dropDrag();
    still();
  };

  board.node.addEventListener('keydown', onKey);
  board.node.addEventListener('pointerdown', onPointerDown);
  board.node.addEventListener('pointermove', onPointerMove);
  board.node.addEventListener('pointerup', onPointerUp);
  board.node.addEventListener('pointercancel', dropDrag);
  promo.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') cancelPromotion();
  });
  document.addEventListener('visibilitychange', onHidden);

  function update(next) {
    const before = msg;
    const changed = !before || before.view.fen !== next.view.fen || before.status !== next.status;
    msg = next;
    const view = msg.view;
    const moves = view.history || [];
    const flipped = msg.you != null && view.white != null && msg.you !== view.white;
    const refocus = board.node.contains(document.activeElement);
    const dropped = parked && view.last?.from === parked.from && view.last?.to === parked.to;
    if (changed) {
      dropDrag();
      unpark();
    }
    board.orient(flipped);
    pieces = parseFen(view.fen);
    list = positions(moves);
    legal = msg.status === 'playing' && msg.you != null && msg.turn?.includes(msg.you) ? (msg.legal || []).filter((m) => m.from) : [];
    if (changed || !legal.length) {
      selected = null;
      promo.hidden = true;
    }
    if (!before || (before.view.white == null && view.white != null)) focused = flipped ? 'e7' : 'e2';

    // Effects only for what changed while watching, never for the state found on load or reconnect.
    const newMove = !!before && moves.length === (before.view.history?.length || 0) + 1 && list.length === moves.length + 1;
    const watched = !document.hidden && performance.now() - lastMoveAt > QUICK_MS;
    if (newMove) lastMoveAt = performance.now();
    // Set before drawing, so the mated king falls rather than appearing already down.
    if (newMove && watched && moves.at(-1).endsWith('#')) root.classList.add('falls');
    draw();
    if (refocus) board.cell(focused)?.focus();

    const bottomColour = flipped ? 'b' : 'w';
    // Until colours are chosen the viewer's own seat stays at the bottom.
    const bottomSeat = view.white == null ? msg.you ?? 0 : seatOf(bottomColour);
    const tally = tallies(list);
    bottom.draw(bottomSeat, bottomColour, tally);
    top.draw(1 - bottomSeat, bottomColour === 'w' ? 'b' : 'w', tally);
    coin.update(msg);
    // A game that ends before the colours are chosen leaves no toss to show.
    toss.hidden = msg.status === 'finished' && (view.phase === 'toss' || view.phase === 'choose');
    drawEnd();
    drawSheet(tally);

    let line = '';
    if (newMove) {
      const move = list.at(-1).move;
      line = spokenMove(move, list.at(-2).pieces.get(move.from));
      if (msg.status === 'playing' && msg.turn?.includes(msg.you)) line += ' Your move.';
    }
    if (msg.status === 'finished' && before?.status !== 'finished') {
      const { title, how } = resultText();
      line = `${line} ${title}. ${how}`.trim();
    }
    if (line) spoken.textContent = line;

    if (!before || document.hidden) return;
    if (before.view.white == null && view.white != null && msg.status === 'playing') intro();
    if (newMove && watched) celebrate(list.at(-1).move, dropped);
    if (msg.status === 'finished' && before.status !== 'finished' && !moves.at(-1)?.endsWith('#')) finale();
  }

  return {
    update,
    destroy() {
      dropDrag();
      unpark();
      timers.forEach(clearTimeout);
      document.removeEventListener('visibilitychange', onHidden);
      // A tap skips the intro, which also clears its timer.
      root.querySelector('.fx-versus')?.click();
      for (const animation of root.getAnimations?.({ subtree: true }) ?? []) animation.cancel();
      coin.destroy();
      root.remove();
    },
  };
}

// ---- replay of a stored game

const CONTROL_ICONS = {
  first: 'M6 5h3v14H6zM20 5v14L9.500 12z',
  prev: 'M17 5v14L6 12z',
  play: 'M7 5l13 7-13 7z',
  pause: 'M7 5h4v14H7zM14 5h4v14h-4z',
  next: 'M7 5l11 7-11 7z',
  last: 'M15 5h3v14h-3zM4 5l10.500 7L4 19z',
};

export function replay(host, { moves = [], white = null } = {}) {
  const list = positions(moves);
  const count = list.length - 1;
  const played = moves.slice(0, count);
  let ply = 0;
  let timer = null;

  const board = createBoard({ role: 'img' });
  board.orient(false);
  const stage = el('div', { class: 'cx-stage' }, board.node);
  const trays = { w: el('span', { class: 'cx-tray', role: 'img' }), b: el('span', { class: 'cx-tray', role: 'img' }) };
  const history = moveList((n) => {
    stop();
    show(n);
  });
  const counter = el('output', { class: 'cx-count' });
  const icon = (name) => svg('0 0 24 24', [['cx-icon', CONTROL_ICONS[name]]]);
  const button = (name, text, onclick) => el('button', { type: 'button', class: 'cx-ctl', 'aria-label': text, title: text, onclick }, icon(name));
  const step = (n) => () => {
    stop();
    show(n());
  };
  const first = button('first', 'First position', step(() => 0));
  const prev = button('prev', 'Previous move', step(() => ply - 1));
  const playButton = button('play', 'Play', toggle);
  const next = button('next', 'Next move', step(() => ply + 1));
  const last = button('last', 'Last position', step(() => count));
  playButton.classList.add('cx-main');
  const controls = el('div', { class: 'cx-controls', role: 'group', 'aria-label': 'Replay controls' }, first, prev, playButton, next, last);
  const root = el('div', { class: 'cx cx-replay', 'data-white': white == null ? null : String(white) },
    el('div', { class: 'cx-player' }, el('span', { class: 'cx-dot', 'data-colour': 'b', role: 'img', 'aria-label': 'Black' }), trays.b),
    stage,
    el('div', { class: 'cx-player' }, el('span', { class: 'cx-dot', 'data-colour': 'w', role: 'img', 'aria-label': 'White' }), trays.w),
    controls, counter, history.node);
  host.append(root);

  function show(n) {
    const target = Math.max(0, Math.min(count, n));
    const forward = target === ply + 1;
    ply = target;
    const { pieces, move } = list[ply];
    board.place(pieces);
    for (const [square, cell] of board.cells()) {
      cell.classList.toggle('last', !!move && (square === move.from || square === move.to));
    }
    board.node.setAttribute('aria-label', ply ? `Chess position after ${COLOUR[move.colour]} played ${move.san}` : 'Chess starting position');
    if (forward && move) {
      animateMove(board, move);
      sound(move.captured ? 'capture' : 'move');
    }
    const tally = tallies(list.slice(0, ply + 1));
    for (const colour of ['w', 'b']) fillTray(trays[colour], tally.taken[colour], tally.lead[colour]);
    history.draw(played, ply);
    counter.textContent = `${ply} / ${count}`;
    first.disabled = prev.disabled = ply === 0;
    next.disabled = last.disabled = ply === count;
    playButton.disabled = count === 0;
  }

  function setPlayIcon() {
    const text = timer ? 'Pause' : 'Play';
    playButton.replaceChildren(icon(timer ? 'pause' : 'play'));
    playButton.setAttribute('aria-label', text);
    playButton.title = text;
  }

  function stop() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
    setPlayIcon();
  }

  function advance() {
    if (!root.isConnected) {
      stop();
      return;
    }
    show(ply + 1);
    if (ply >= count) stop();
  }

  function toggle() {
    if (timer) {
      stop();
      return;
    }
    if (ply >= count) show(0);
    timer = setInterval(advance, PLAY_STEP_MS);
    setPlayIcon();
    advance();
  }

  root.addEventListener('keydown', (event) => {
    const to = { ArrowLeft: ply - 1, ArrowRight: ply + 1, Home: 0, End: count }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    stop();
    show(to);
  });

  show(0);
  return {
    destroy() {
      stop();
      root.remove();
    },
  };
}
