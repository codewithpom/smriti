import { el } from '../util.js';

const COLOUR_NAMES = { r: 'Red', g: 'Green', b: 'Blue', y: 'Yellow', w: 'Wild' };
const VALUE_NAMES = { skip: 'Skip', rev: 'Reverse', '+2': '+2', wild: 'Wild', '+4': '+4' };

const valueName = (card) => VALUE_NAMES[card.v] || card.v;
const cardName = (card) => (card.c === 'w' ? valueName(card) : `${COLOUR_NAMES[card.c]} ${valueName(card)}`);

function cardFace(card) {
  return [
    el('span', { class: valueName(card).length > 2 ? 'uno-value uno-word' : 'uno-value' }, valueName(card)),
    el('span', { class: 'uno-colour-name' }, COLOUR_NAMES[card.c]),
  ];
}

export function mount(host, { send, nameOf }) {
  const status = el('p', { class: 'uno-status', role: 'status' });
  const players = el('ul', { class: 'uno-players' });
  const table = el('div', { class: 'uno-table' });
  const chooser = el('div', { class: 'uno-chooser', role: 'group', 'aria-label': 'Choose a colour', hidden: true });
  const hand = el('div', { class: 'uno-hand', role: 'group', 'aria-label': 'Your cards' });
  const actions = el('div', { class: 'uno-actions' });
  const root = el('section', { class: 'uno-board' }, status, players, table, chooser, hand, actions);
  host.append(root);

  let message = null;
  let pending = null;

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

  function choose(index) {
    pending = index;
    render();
    chooser.querySelector('button')?.focus();
  }

  function renderPlayers(view) {
    players.replaceChildren(...view.counts.map((count, seat) => {
      const out = view.dropped.includes(seat);
      const current = !message.result && view.current === seat;
      const note = out ? 'left' : `${count} ${count === 1 ? 'card' : 'cards'}`;
      return el('li', { class: current ? 'uno-player uno-current' : 'uno-player', 'aria-current': current ? 'true' : null },
        el('span', { class: 'uno-name' }, seatName(seat)),
        el('span', { class: 'uno-count' }, current ? `${note}, to play` : note));
    }));
  }

  function renderTable(view) {
    table.replaceChildren(
      el('div', { class: `uno-card uno-${view.top.c}`, role: 'img', 'aria-label': `Top card: ${cardName(view.top)}` }, cardFace(view.top)),
      el('div', { class: 'uno-info' },
        el('strong', { class: 'uno-current-colour' },
          el('span', { class: `uno-swatch uno-${view.color}`, 'aria-hidden': 'true' }),
          `Colour: ${COLOUR_NAMES[view.color]}`),
        el('span', null, `Draw pile: ${view.deck}`),
        el('span', null, view.dir === 1 ? 'Order: forward' : 'Order: reversed'),
        el('span', null, describe(view.last))));
  }

  function renderHand(view, moves) {
    if (!view.hand) {
      hand.replaceChildren();
      return;
    }
    hand.replaceChildren(...view.hand.map((card, index) => {
      const playable = moves.some((move) => move.play === index);
      return el('button', {
        type: 'button',
        class: `uno-card uno-${card.c}`,
        'data-key': `card-${index}`,
        'aria-label': playable ? `Play ${cardName(card)}` : `${cardName(card)}, cannot be played now`,
        'aria-disabled': playable ? null : 'true',
        'aria-pressed': pending === index ? 'true' : null,
        onclick: () => {
          if (!playable) return;
          if (card.c === 'w') choose(index);
          else send({ play: index });
        },
      }, cardFace(card));
    }));
  }

  function renderChooser() {
    chooser.hidden = pending === null;
    if (pending === null) {
      chooser.replaceChildren();
      return;
    }
    chooser.replaceChildren(
      el('span', null, 'Choose a colour:'),
      ...['r', 'g', 'b', 'y'].map((color) => el('button', {
        type: 'button',
        class: `uno-pick uno-${color}`,
        'data-key': `colour-${color}`,
        onclick: () => {
          const play = pending;
          pending = null;
          renderChooser();
          send({ play, color });
        },
      }, COLOUR_NAMES[color])),
      el('button', {
        type: 'button',
        class: 'btn uno-button',
        'data-key': 'colour-cancel',
        onclick: () => {
          pending = null;
          render();
        },
      }, 'Cancel'));
  }

  function renderActions(moves) {
    const buttons = [];
    if (moves.some((move) => move.draw)) {
      buttons.push(el('button', { type: 'button', class: 'btn btn-primary uno-button', 'data-key': 'draw', onclick: () => send({ draw: true }) }, 'Draw a card'));
    }
    if (moves.some((move) => move.pass)) {
      buttons.push(el('button', { type: 'button', class: 'btn btn-primary uno-button', 'data-key': 'pass', onclick: () => send({ pass: true }) }, 'Pass'));
    }
    actions.replaceChildren(...buttons);
  }

  function headline(view) {
    if (message.result) {
      const winner = message.result.winners?.[0];
      if (winner === undefined) return 'The game ended in a draw.';
      return winner === message.you ? 'You won.' : `${seatName(winner)} won.`;
    }
    if (view.current !== message.you) return `${seatName(view.current)} is playing.`;
    return view.drawn ? 'Your turn: play the drawn card or pass.' : 'Your turn.';
  }

  function render() {
    const view = message.view;
    const focused = root.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    if (!view?.counts) {
      status.textContent = 'Waiting for players.';
      for (const part of [players, table, hand, actions]) part.replaceChildren();
      chooser.hidden = true;
      return;
    }
    const mine = message.you !== null && !message.result && message.turn?.includes(message.you);
    const moves = mine && Array.isArray(message.legal) ? message.legal : [];
    if (pending !== null && !moves.some((move) => move.play === pending)) pending = null;
    status.textContent = headline(view);
    renderPlayers(view);
    renderTable(view);
    renderHand(view, moves);
    renderChooser();
    renderActions(moves);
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
