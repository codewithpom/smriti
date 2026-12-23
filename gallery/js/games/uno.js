// Uno table: felt, fanned hand, deal and play animations. All card art is drawn here in CSS.
import { el } from '../util.js';
import { avatar, confetti, reduced, sound, stamp } from './fx.js';

const COLOUR_NAMES = { r: 'Red', g: 'Green', b: 'Blue', y: 'Yellow', w: 'Wild' };
const COLOUR_MARKS = { r: '▲', g: '●', b: '◆', y: '★', w: '✦' };
const VALUE_NAMES = { skip: 'Skip', rev: 'Reverse', '+2': '+2', wild: 'Wild', '+4': '+4' };
const VALUE_ART = { skip: '⊘', rev: '⇄', wild: '✦' };
const SHOUTS = { skip: ['SKIPPED 💀', 'bad'], rev: ['UNO REVERSE!', 'gold'], '+2': ['+2 LOL', 'bad'], wild: ['CHAOS!', 'gold'], '+4': ['+4 EMOTIONAL DAMAGE', 'bad'] };

const valueName = (card) => VALUE_NAMES[card.v] || card.v;
const cardName = (card) => (card.c === 'w' ? valueName(card) : `${COLOUR_NAMES[card.c]} ${valueName(card)}`);

function cardFace(card) {
  const art = VALUE_ART[card.v] || card.v;
  return [
    el('span', { class: 'ux-corner', 'aria-hidden': 'true' }, art),
    el('span', { class: 'ux-badge', 'aria-hidden': 'true' }, el('span', null, art)),
    el('span', { class: 'ux-mark', 'aria-hidden': 'true' }, COLOUR_MARKS[card.c]),
    el('span', { class: 'ux-corner ux-corner-end', 'aria-hidden': 'true' }, art),
  ];
}

const staticCard = (card, extra, label) => el('div', {
  class: `ux-card ux-${card.c} ${extra}`,
  role: label ? 'img' : null,
  'aria-label': label,
  'aria-hidden': label ? null : 'true',
}, cardFace(card));

const cardBack = (extra = '') => el('span', { class: `ux-back ${extra}`, 'aria-hidden': 'true' }, el('b', null, '✦'));

export function mount(host, { send, nameOf }) {
  const status = el('p', { class: 'ux-status', role: 'status' });
  const players = el('ul', { class: 'plain bg-seats ux-players' });
  const arrow = el('span', { class: 'ux-dir', 'aria-hidden': 'true' }, '↻');
  const deck = el('button', { type: 'button', class: 'ux-deck', 'data-key': 'draw', onclick: () => play({ draw: true }) });
  const pile = el('div', { class: 'ux-pile' });
  const colourTag = el('p', { class: 'ux-colour' });
  const actions = el('div', { class: 'ux-actions' });
  const felt = el('div', { class: 'ux-felt' }, arrow, el('div', { class: 'ux-middle' }, deck, pile), colourTag, actions);
  const chooser = el('div', {
    class: 'ux-chooser',
    role: 'group',
    'aria-label': 'Choose a colour',
    hidden: true,
    onkeydown: (event) => {
      if (event.key === 'Escape') cancelChoice();
    },
  });
  const hand = el('div', { class: 'ux-hand', role: 'group', 'aria-label': 'Your cards' });
  const root = el('section', { class: 'bg-root ux' }, status, players, felt, chooser, hand);
  host.append(root);

  let message = null;
  let pending = null;
  let previous = null;
  let wasOver = null;
  let history = [];
  let dealt = false;
  let playedFrom = null;

  const seatName = (seat) => {
    if (seat === message.you) return 'You';
    const player = message.players?.[seat];
    return player ? nameOf(player) : `Seat ${seat + 1}`;
  };

  function describe(last) {
    if (!last) return '';
    const who = seatName(last.seat);
    if (last.type === 'play') return `${who} played ${cardName(last.card)}.`;
    if (last.type === 'draw') return `${who} drew ${last.n ? 'a card' : 'nothing, the pile is empty'}.`;
    if (last.type === 'pass') return `${who} passed.`;
    return `${who} left the game.`;
  }

  function play(move) {
    send(move);
  }

  // Slides a node in from another element (or a screen point) to where it now sits.
  function flyFrom(node, origin, delay = 0, tilt = -25) {
    if (reduced() || !origin || !node.animate) return;
    const from = origin.getBoundingClientRect ? origin.getBoundingClientRect() : origin;
    const to = node.getBoundingClientRect();
    if (!to.width) return;
    const dx = from.left + from.width / 2 - to.left - to.width / 2;
    const dy = from.top + from.height / 2 - to.top - to.height / 2;
    const rest = getComputedStyle(node).transform;
    const end = rest === 'none' ? '' : rest;
    node.animate(
      [{ transform: `translate(${dx}px, ${dy}px) ${end} rotate(${tilt}deg) scale(.7)`, opacity: 0.3 }, { transform: end || 'none', opacity: 1 }],
      { duration: 380, delay, easing: 'cubic-bezier(.2,.9,.3,1.2)', fill: 'backwards' });
  }

  function choose(index) {
    pending = index;
    render();
    chooser.querySelector('button')?.focus();
  }

  function cancelChoice() {
    const index = pending;
    pending = null;
    render();
    hand.querySelector(`[data-key="card-${index}"]`)?.focus();
  }

  function renderPlayers(view) {
    players.replaceChildren(...view.counts.map((count, seat) => {
      const out = view.dropped.includes(seat);
      const current = !message.result && view.current === seat;
      const player = message.players?.[seat];
      const note = out ? 'left' : `${count} ${count === 1 ? 'card' : 'cards'}${current ? ', to play' : ''}`;
      return el('li', { class: `bg-seat${current ? ' is-turn' : ''}${out ? ' is-out' : ''}`, 'data-seat': seat, 'aria-current': current ? 'true' : null },
        player ? avatar(player, 32) : null,
        el('span', { class: 'bg-name' }, seatName(seat)),
        el('span', { class: 'ux-mini', 'aria-hidden': 'true' }, out ? '👋' : Array.from({ length: Math.min(count, 6) }, () => cardBack('small'))),
        el('span', { class: count === 1 && !out ? 'ux-count is-last' : 'ux-count', 'aria-hidden': 'true' }, out ? '' : String(count)),
        el('span', { class: 'bg-sr' }, note));
    }));
  }

  function renderTable(view, moves, playedNow, seatMoved) {
    const canDraw = moves.some((move) => move.draw);
    deck.disabled = !canDraw;
    deck.classList.toggle('ready', canDraw);
    deck.setAttribute('aria-label', canDraw ? 'Draw a card' : `Draw pile, ${view.deck} cards`);
    deck.replaceChildren(cardBack(), cardBack(), cardBack('top'), el('span', { class: 'ux-deck-count' }, String(view.deck)));

    const top = staticCard(view.top, 'ux-top', `Top card: ${cardName(view.top)}`);
    pile.replaceChildren(...history.slice(-4, -1).map((entry) => {
      const under = staticCard(entry.card, 'ux-under');
      under.style.setProperty('--tilt', `${entry.tilt}deg`);
      return under;
    }), top);
    top.style.setProperty('--tilt', `${history.at(-1)?.tilt ?? 0}deg`);
    if (playedNow) {
      const origin = seatMoved === message.you ? playedFrom || hand : players.querySelector(`[data-seat="${seatMoved}"]`);
      flyFrom(top, origin, 0, 120);
    }
    playedFrom = null;

    felt.className = `ux-felt is-${view.color}`;
    arrow.classList.toggle('back', view.dir !== 1);
    colourTag.replaceChildren(
      el('span', { class: `ux-dot ux-${view.color}`, 'aria-hidden': 'true' }, COLOUR_MARKS[view.color]),
      COLOUR_NAMES[view.color],
      el('span', { class: 'bg-sr' }, `. ${view.dir === 1 ? 'Order: forward.' : 'Order: reversed.'} ${describe(view.last)}`));
  }

  function renderHand(view, moves, added) {
    if (!view.hand) {
      hand.replaceChildren();
      return;
    }
    const middle = (view.hand.length - 1) / 2;
    const spread = Math.min(6, 40 / Math.max(1, view.hand.length));
    hand.replaceChildren(...view.hand.map((card, index) => {
      const playable = moves.some((move) => move.play === index);
      const off = index - middle;
      const node = el('button', {
        type: 'button',
        class: `ux-card ux-${card.c}${playable ? ' can' : ''}`,
        'data-key': `card-${index}`,
        'aria-label': playable ? `Play ${cardName(card)}` : `${cardName(card)}, cannot be played now`,
        'aria-disabled': playable ? null : 'true',
        'aria-pressed': pending === index ? 'true' : null,
        onclick: (event) => {
          if (!playable) return;
          playedFrom = event.currentTarget.getBoundingClientRect();
          if (card.c === 'w') choose(index);
          else play({ play: index });
        },
      }, cardFace(card));
      node.style.setProperty('--turn', `${(off * spread).toFixed(2)}deg`);
      node.style.setProperty('--drop', `${Math.min(28, off * off * spread * 0.22).toFixed(1)}px`);
      return node;
    }));
    // New cards come off the draw pile, one after another.
    const cards = [...hand.children];
    cards.slice(cards.length - added).forEach((node, i) => {
      flyFrom(node, deck, i * 90);
    });
  }

  function renderChooser() {
    chooser.hidden = pending === null;
    if (pending === null) {
      chooser.replaceChildren();
      return;
    }
    chooser.replaceChildren(
      el('div', { class: 'ux-wheel' }, ['r', 'b', 'y', 'g'].map((color) => el('button', {
        type: 'button',
        class: `ux-pick ux-${color}`,
        'data-key': `colour-${color}`,
        'aria-label': COLOUR_NAMES[color],
        onclick: () => {
          const index = pending;
          pending = null;
          renderChooser();
          play({ play: index, color });
        },
      }, COLOUR_MARKS[color]))),
      el('button', { type: 'button', class: 'ux-cancel', 'data-key': 'colour-cancel', 'aria-label': 'Cancel', onclick: cancelChoice }, '✕'));
  }

  function renderActions(moves) {
    actions.replaceChildren(...(moves.some((move) => move.pass)
      ? [el('button', { type: 'button', class: 'btn btn-primary ux-pass', 'data-key': 'pass', onclick: () => play({ pass: true }) }, 'Pass ⏭')]
      : []));
  }

  function headline(view) {
    if (message.result) {
      const winner = message.result.winners?.[0];
      if (winner === undefined) return 'Draw.';
      return winner === message.you ? '🏆 You won.' : `🏆 ${seatName(winner)} won.`;
    }
    if (view.current !== message.you) return `${seatName(view.current)}…`;
    return view.drawn ? 'Play it or pass' : 'Your turn!';
  }

  // Sounds and shout stamps for what changed since the last message.
  function react(view) {
    const last = view.last;
    if (!last) return;
    if (last.type === 'draw') sound('card');
    if (last.type !== 'play') return;
    sound(['+2', '+4', 'skip'].includes(last.card.v) ? 'hit' : 'card');
    const shout = SHOUTS[last.card.v];
    if (view.counts[last.seat] === 1) {
      stamp(root, 'UNO!', 'gold');
      sound('six');
    } else if (shout) stamp(root, shout[0], shout[1]);
  }

  function render() {
    const view = message.view;
    const focused = root.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    if (!view?.counts) {
      status.textContent = 'Waiting for players.';
      felt.hidden = true;
      for (const part of [players, hand]) part.replaceChildren();
      chooser.hidden = true;
      return;
    }
    felt.hidden = false;
    const mine = message.you !== null && !message.result && message.turn?.includes(message.you);
    const moves = mine && Array.isArray(message.legal) ? message.legal : [];
    if (pending !== null && !moves.some((move) => move.play === pending)) pending = null;

    const signature = JSON.stringify([view.last, view.counts, view.deck, view.top]);
    const fresh = previous !== null && previous.signature !== signature;
    const playedNow = fresh && view.last?.type === 'play' && previous.counts[view.last.seat] !== view.counts[view.last.seat];
    const size = view.hand?.length ?? 0;
    const added = dealt ? Math.max(0, size - (previous?.size ?? size)) : size;
    if (playedNow || !history.length) history = [...history.slice(-3), { card: view.top, tilt: Math.round(Math.random() * 24 - 12) }];
    previous = { signature, counts: view.counts, size };

    status.textContent = headline(view);
    root.classList.toggle('is-mine', Boolean(mine));
    renderPlayers(view);
    renderTable(view, moves, playedNow, view.last?.seat);
    renderHand(view, moves, added);
    renderChooser();
    renderActions(moves);
    if (!dealt && size) sound('card');
    dealt = true;
    if (fresh) react(view);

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
    if (focused) root.querySelector(`[data-key="${focused}"]`)?.focus();
  }

  return {
    update(next) {
      message = next;
      render();
    },
    destroy() {
      root.remove();
    },
  };
}
