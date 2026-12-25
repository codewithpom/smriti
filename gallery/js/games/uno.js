// Uno table: the others round the felt, the piles in the middle, your hand underneath. All card art is CSS.
// Every state is drawn at once; the flights and shouts run on top and are thrown away by the next state.
import { el, plural } from '../util.js';
import { avatar, burst, buzz, moment, podium, reduced, shake, sound, versus } from './fx.js';

const COLOUR_NAMES = { r: 'Red', g: 'Green', b: 'Blue', y: 'Yellow', w: 'Wild' };
const COLOUR_MARKS = { r: '▲', g: '●', b: '◆', y: '★', w: '✦' };
const VALUE_NAMES = { skip: 'Skip', rev: 'Reverse', '+2': '+2', wild: 'Wild', '+4': '+4' };
const VALUE_ART = { skip: '⊘', rev: '⇄', wild: '✦' };
const PICK_ORDER = ['r', 'b', 'y', 'g'];
const COLOUR_ORDER = ['r', 'y', 'g', 'b', 'w'];
const VALUE_ORDER = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'skip', 'rev', '+2', 'wild', '+4'];
const ONE_ROW = 10;
const TAP_PLAYS_UP_TO = 7;
const SLOP_PX = 8;
const CATCH_AFTER_MS = 1000;
const SEND_LOCK_MS = 1500;
const PODIUM_AFTER_MS = 900;
const MAX_LINES = 60;

const valueName = (card) => VALUE_NAMES[card.v] || card.v;
const cardName = (card) => (card.c === 'w' ? valueName(card) : `${COLOUR_NAMES[card.c]} ${valueName(card)}`);
const sameCard = (a, b) => a.c === b.c && a.v === b.v;

function cardFace(card) {
  const art = VALUE_ART[card.v] || card.v;
  const corner = (extra) => el('span', { class: `un-corner ${extra}`, 'aria-hidden': 'true' },
    el('b', null, art), el('i', null, COLOUR_MARKS[card.c]));
  return [
    corner(''),
    el('span', { class: 'un-badge', 'aria-hidden': 'true' }, el('span', null, art)),
    corner('un-corner-end'),
  ];
}

const faceCard = (card, extra, label) => el('div', {
  class: `un-face un-${card.c} ${extra}`,
  role: label ? 'img' : null,
  'aria-label': label,
  'aria-hidden': label ? null : 'true',
}, cardFace(card));

const cardBack = () => el('span', { class: 'un-back', 'aria-hidden': 'true' }, el('b', null, '✦'));

const ARROWS = '<svg viewBox="0 0 100 100" fill="none" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round">'
  + '<path d="M13 34A40 40 0 0 1 66 13"/><path d="M59 6l9 8-9 7"/>'
  + '<path d="M87 66A40 40 0 0 1 34 87"/><path d="M41 94l-9-8 9-7"/></svg>';

export function mount(host, { send, nameOf, ui }) {
  const seats = el('ul', { class: 'plain un-seats', 'aria-label': 'Other players' });
  const ringArt = el('span', { class: 'un-ring-art' });
  ringArt.innerHTML = ARROWS;
  const ring = el('span', { class: 'un-ring', 'aria-hidden': 'true' }, ringArt);
  const deckStack = el('span', { class: 'un-stack' });
  const deckPenalty = el('span', { class: 'un-penalty', 'aria-hidden': 'true' });
  const deckLabel = el('span', { class: 'un-deck-label' });
  const deck = el('button', { type: 'button', class: 'un-deck', 'data-key': 'draw', onclick: () => act({ draw: true }) },
    deckStack, deckPenalty, deckLabel);
  const pile = el('div', { class: 'un-pile' });
  const colourPill = el('p', { class: 'un-colour' });
  const prompt = el('p', { class: 'un-prompt' });
  const pass = el('button', { type: 'button', class: 'un-pass', 'data-key': 'pass', hidden: true, onclick: () => act({ pass: true }) }, 'Pass ›');
  const catcher = el('button', { type: 'button', class: 'un-catch', 'data-key': 'catch', hidden: true, onclick: () => send({ catch: true }) });
  const mine = el('p', { class: 'un-mine' });
  const uno = el('button', { type: 'button', class: 'un-call', 'data-key': 'uno', onclick: () => send({ say: true }) }, 'UNO!');
  const flood = el('span', { class: 'un-flood', 'aria-hidden': 'true' });
  const table = el('div', { class: 'un-table' },
    flood, seats,
    el('div', { class: 'un-centre' }, ring, el('div', { class: 'un-piles' }, deck, pile), colourPill),
    el('div', { class: 'un-foot' },
      el('div', { class: 'un-side' }, mine, pass, catcher),
      prompt,
      el('div', { class: 'un-side' }, uno)));
  const hand = el('div', { class: 'un-hand', role: 'group', 'aria-label': 'Your cards' });
  const picker = el('div', {
    class: 'un-picker',
    role: 'group',
    'aria-label': 'Choose a colour',
    hidden: true,
    onclick: (event) => {
      if (event.target === picker) cancelChoice();
    },
    onkeydown: (event) => {
      if (event.key === 'Escape') cancelChoice();
    },
  });
  const over = el('div', { class: 'un-over', hidden: true });
  const flights = el('div', { class: 'un-flights', 'aria-hidden': 'true' });
  const spoken = el('p', { class: 'sr-only', role: 'status' });
  const moveList = el('ol', { class: 'un-moves' });
  const root = el('section', { class: 'un', 'aria-label': 'Uno' }, table, hand, picker, over, flights, spoken);
  host.append(root);
  ui?.sheet('uno-moves', { icon: '📜', label: 'Moves', content: moveList });

  let message = null;
  let previous = null;
  let choosing = null; // key of the wild card waiting for a colour
  let raised = null; // key of the card lifted out of the hand
  let drag = null;
  let locked = null;
  let catchSeat = null;
  let catchReady = false;
  let catchTimer = null;
  let overTimer = null;
  let showOver = false;
  let watchedFromStart = false;
  let pileHistory = [];
  const taken = []; // cards each seat had to take
  const catches = [];
  const seatNodes = new Map();
  const cards = new Map(); // key -> the slot element in the hand
  const timers = new Set();
  const moving = new Set();

  const seatName = (seat) => {
    if (seat === message.you) return 'You';
    const player = message.players?.[seat];
    return player ? nameOf(player) : `Seat ${seat + 1}`;
  };
  const seated = () => message.you !== null && message.you !== undefined && !message.view.dropped.includes(message.you);
  const myMoves = () => {
    const myTurn = seated() && !message.result && message.turn?.includes(message.you);
    return myTurn && Array.isArray(message.legal) ? message.legal : [];
  };

  function describe(last) {
    if (!last) return '';
    const who = seatName(last.seat);
    if (last.type === 'play') return `${who} played ${cardName(last.card)}${last.card.c === 'w' ? `, ${COLOUR_NAMES[last.color]}` : ''}.`;
    if (last.type === 'draw') return last.n ? `${who} drew ${plural(last.n, 'card')}.` : `${who} could not draw, the pile is empty.`;
    if (last.type === 'pass') return `${who} passed.`;
    if (last.type === 'catch') return `${who} caught ${seatName(last.target)}, who took ${plural(last.n, 'card')}.`;
    return `${who} left the game.`;
  }

  function note(line) {
    if (!line) return;
    moveList.prepend(el('li', null, line));
    while (moveList.childElementCount > MAX_LINES) moveList.lastElementChild.remove();
  }

  // ---- sending

  // One card, draw or pass at a time: a second tap must not play whatever slid into that place.
  function act(move) {
    if (locked) return;
    locked = setTimeout(unlock, SEND_LOCK_MS);
    send(move);
  }

  function unlock() {
    clearTimeout(locked);
    locked = null;
  }

  // ---- effects

  function later(run, ms) {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
  }

  function animate(node, frames, options) {
    if (!node?.animate) return;
    const animation = node.animate(frames, options);
    moving.add(animation);
    animation.onfinish = () => moving.delete(animation);
  }

  // Drops everything still in the air. What is drawn underneath is already right.
  function settle() {
    timers.forEach(clearTimeout);
    timers.clear();
    moving.forEach((animation) => animation.cancel());
    moving.clear();
    flights.replaceChildren();
    root.querySelectorAll('.un-cross, .un-round').forEach((node) => node.remove());
  }

  const centreOf = (node) => {
    const box = node.getBoundingClientRect();
    const base = root.getBoundingClientRect();
    return { x: box.left + box.width / 2 - base.left, y: box.top + box.height / 2 - base.top };
  };

  const placeOf = (seat) => (seat === message.you ? hand : seatNodes.get(seat)?.node) || table;

  // Moves a node that already sits in its place so that it arrives there from somewhere else.
  function arrive(node, origin, { delay = 0, tilt = -20, duration = 340 } = {}) {
    if (reduced()) {
      animate(node, [{ opacity: 0 }, { opacity: 1 }], { duration: 160, delay, fill: 'backwards' });
      return;
    }
    const from = centreOf(origin);
    const to = centreOf(node);
    const rest = getComputedStyle(node).transform;
    const end = rest === 'none' ? '' : rest;
    animate(node, [
      { transform: `translate(${from.x - to.x}px, ${from.y - to.y}px) ${end} rotate(${tilt}deg) scale(.75)`, opacity: 0 },
      { opacity: 1, offset: 0.15 },
      { transform: end || 'none', opacity: 1 },
    ], { duration, delay, easing: 'cubic-bezier(.2,.9,.3,1.15)', fill: 'backwards' });
  }

  // Face-down cards from the draw pile to a seat.
  function dealTo(seat, count, { delay = 0, gap = 90, each } = {}) {
    for (let i = 0; i < count; i++) {
      later(() => each?.(i), delay + i * gap);
      if (reduced() || seat === message.you) continue;
      const card = cardBack();
      const from = centreOf(deckStack);
      const to = centreOf(placeOf(seat));
      card.style.left = `${from.x}px`;
      card.style.top = `${from.y}px`;
      flights.append(card);
      animate(card, [
        { transform: 'translate(-50%, -50%) scale(1)', opacity: 0 },
        { opacity: 1, offset: 0.1 },
        { transform: `translate(calc(-50% + ${to.x - from.x}px), calc(-50% + ${to.y - from.y}px)) rotate(200deg) scale(.45)`, opacity: 0.9 },
      ], { duration: 360, delay: delay + i * gap, easing: 'ease-in', fill: 'both' });
      later(() => card.remove(), delay + i * gap + 380);
    }
  }

  function label(seat, text) {
    const at = centreOf(placeOf(seat));
    const node = el('b', { class: 'un-count-pop' }, text);
    node.style.left = `${at.x}px`;
    node.style.top = `${at.y}px`;
    flights.append(node);
    return node;
  }

  // +2, +4 and stacked penalties: the cards slam down one after another, counted.
  function slam(seat, n, delay = 0) {
    let counter = null;
    taken[seat] = (taken[seat] || 0) + n;
    dealTo(seat, n, {
      delay,
      gap: n > 8 ? 90 : 160,
      each: (i) => {
        counter?.remove();
        counter = label(seat, `+${i + 1}`);
        sound('card-slam');
        shake(table, 0.25 + Math.min(0.75, i / 8));
        if (seat === message.you) buzz('tap');
      },
    });
    later(() => flights.querySelectorAll('.un-count-pop').forEach((node) => node.remove()), delay + n * 160 + 700);
    if (n >= 8) moment(root, `Take ${n}!`, { level: 'huge', tone: 'bad' });
    else if (n >= 6) {
      moment(root, `+${n}!`, { level: 'medium', tone: 'bad' });
      shake(root, n / 10);
    }
  }

  function cross(seat) {
    const target = seat === message.you ? hand : seatNodes.get(seat)?.node;
    if (!target) return;
    const mark = el('span', { class: 'un-cross', 'aria-hidden': 'true' }, '✕');
    target.append(mark);
    animate(mark, [
      { transform: 'scale(2.6)', opacity: 0 },
      { transform: 'scale(.9)', opacity: 1, offset: 0.2 },
      { transform: 'scale(1)', opacity: 1, offset: 0.85 },
      { transform: 'scale(1)', opacity: 0 },
    ], { duration: 1300, fill: 'both' });
    later(() => mark.remove(), 1300);
  }

  function colourFlood() {
    animate(flood, reduced()
      ? [{ opacity: 0.8, clipPath: 'circle(100% at 50% 55%)' }, { opacity: 0, clipPath: 'circle(100% at 50% 55%)' }]
      : [
        { opacity: 1, clipPath: 'circle(0% at 50% 55%)' },
        { opacity: 1, clipPath: 'circle(90% at 50% 55%)', offset: 0.6 },
        { opacity: 0, clipPath: 'circle(100% at 50% 55%)' },
      ], { duration: 700, easing: 'ease-out' });
  }

  function deal(delay = 0) {
    const view = message.view;
    later(() => sound('shuffle'), delay);
    view.counts.forEach((count, seat) => {
      if (seat !== message.you && count) dealTo(seat, Math.min(count, 4), { delay: delay + seat * 40, gap: 110 });
    });
    [...hand.querySelectorAll('.un-card')].forEach((node, i) => arrive(node, deck, { delay: delay + i * 80 }));
    arrive(pile.lastElementChild, deck, { delay: delay + 600, tilt: 90 });
  }

  function roundCard(view) {
    const won = view.lastRound;
    const card = el('div', { class: 'un-round' },
      el('p', { class: 'un-round-title' }, `Round ${won.round}`),
      message.players?.[won.winner] ? avatar(message.players[won.winner], 56) : null,
      el('p', { class: 'un-round-name' }, won.winner === message.you ? 'You take it!' : `${seatName(won.winner)} takes it`),
      el('ul', { class: 'plain' }, view.roundWins.map((wins, seat) => (view.dropped.includes(seat) ? null : el('li', null,
        el('span', null, seatName(seat)),
        el('span', { class: 'un-stars', role: 'img', 'aria-label': plural(wins, 'round') }, stars(wins, view.options.rounds)))))));
    root.append(card);
    sound(won.winner === message.you ? 'win' : 'fanfare');
    animate(card, [
      { opacity: 0, transform: reduced() ? 'none' : 'scale(.7)' },
      { opacity: 1, transform: 'scale(1)', offset: 0.12 },
      { opacity: 1, transform: 'scale(1)', offset: 0.88 },
      { opacity: 0, transform: 'scale(1)' },
    ], { duration: 2000, fill: 'both' });
    later(() => card.remove(), 2000);
  }

  // What happened between the last state and this one.
  function react(view, before) {
    const last = view.last;
    if (view.round > before.round) {
      note(`${seatName(view.lastRound.winner)} won round ${view.lastRound.round}.`);
      roundCard(view);
      deal(1800);
      return;
    }
    const grew = view.counts.map((count, seat) => count - before.counts[seat]);
    const moved = JSON.stringify(last) !== before.lastJson || grew.some(Boolean);
    const saidSeat = view.called !== null && before.called === null ? view.called
      : before.exposed !== null && view.exposed === null && !moved ? before.exposed : null;
    if (saidSeat !== null) {
      note(`${seatName(saidSeat)} said UNO.`);
      moment(root, 'UNO!', { level: 'medium', tone: 'gold' });
      sound('six');
    }
    if (view.pending > before.pending && view.pending >= 6) {
      moment(root, `+${view.pending}!`, { level: 'medium', tone: 'bad' });
      shake(root, view.pending / 12);
    }
    if (!moved || !last) return;
    note(describe(last));
    if (last.type === 'play') {
      const special = last.card.v === '+2' || last.card.v === '+4';
      sound(special ? 'card-slam' : 'card');
      arrive(pile.lastElementChild, placeOf(last.seat), { tilt: 120 });
      if (special) shake(table, view.pending >= 4 ? 0.7 : 0.4);
      if (last.card.v === 'skip') {
        const step = (from) => {
          let seat = from;
          do seat = (seat + view.dir + view.counts.length) % view.counts.length;
          while (view.dropped.includes(seat));
          return seat;
        };
        cross(step(last.seat));
        sound('hit');
      }
      if (last.card.v === 'rev') {
        sound('slide');
        animate(ring, reduced() ? [{ opacity: 0 }, { opacity: 1 }] : [{ rotate: '0deg', scale: 1.35 }, { rotate: `${view.dir * 540}deg`, scale: 1 }], { duration: 700, easing: 'ease-out' });
      }
      if (last.card.c === 'w') {
        sound('pop');
        colourFlood();
      }
      grew.forEach((n, seat) => {
        if (seat !== last.seat && n > 0) slam(seat, n, 300);
      });
    } else if (last.type === 'draw') {
      if (!last.n) return;
      if (before.pending) {
        slam(last.seat, last.n);
      } else {
        sound('card');
        dealTo(last.seat, 1);
      }
    } else if (last.type === 'catch') {
      catches[last.seat] = (catches[last.seat] || 0) + 1;
      moment(root, 'Caught!', { level: 'medium', tone: 'bad' });
      sound('out');
      cross(last.target);
      slam(last.target, last.n, 350);
    }
  }

  function finish() {
    const winner = message.result.winners?.[0];
    if (winner === message.you) {
      moment(root, 'You win!', { level: 'huge', tone: 'good' });
      sound('win');
      buzz('huge');
      return;
    }
    if (winner !== undefined) moment(root, `${seatName(winner)} wins!`, { level: 'medium', tone: 'gold' });
    sound(seated() ? 'lose' : 'fanfare');
  }

  // ---- drawing the state

  const stars = (wins, rounds) => '★'.repeat(wins) + '☆'.repeat(Math.max(0, rounds - wins));

  function renderSeats(view) {
    const total = view.counts.length;
    const order = message.you === null || message.you === undefined
      ? view.counts.map((count, seat) => seat)
      : Array.from({ length: total - 1 }, (_, i) => (message.you + i + 1) % total);
    const nodes = order.map((seat, place) => {
      const player = message.players?.[seat];
      const who = JSON.stringify([player?.uid, player?.pid, seatName(seat)]);
      let entry = seatNodes.get(seat);
      if (!entry || entry.who !== who) {
        entry = {
          who,
          fan: el('span', { class: 'un-fan', 'aria-hidden': 'true' }),
          count: el('b', { class: 'un-count', 'aria-hidden': 'true' }),
          stars: el('span', { class: 'un-stars', 'aria-hidden': 'true' }),
          last: el('b', { class: 'un-last', 'aria-hidden': 'true' }, '1!'),
          text: el('span', { class: 'sr-only' }),
        };
        entry.node = el('li', { class: 'un-seat' },
          el('span', { class: 'un-head' }, player ? avatar(player, 40) : el('span', { class: 'fx-avatar' }, '?'), entry.stars, entry.last),
          el('span', { class: 'un-name', 'aria-hidden': 'true' }, seatName(seat)),
          el('span', { class: 'un-held' }, entry.fan, entry.count),
          entry.text);
        seatNodes.set(seat, entry);
      }
      const out = view.dropped.includes(seat);
      const turn = !message.result && view.current === seat;
      const count = view.counts[seat];
      entry.node.classList.toggle('is-turn', turn);
      entry.node.classList.toggle('is-out', out);
      if (turn) entry.node.setAttribute('aria-current', 'true');
      else entry.node.removeAttribute('aria-current');
      // The ends of the row sit lower, round the edge of the table.
      const edge = order.length > 2 ? Math.abs(place - (order.length - 1) / 2) / ((order.length - 1) / 2) : 0;
      entry.node.style.setProperty('--edge', (edge * edge).toFixed(2));
      entry.fan.replaceChildren(...Array.from({ length: out ? 0 : Math.min(count, 4) }, cardBack));
      entry.count.textContent = out ? 'left' : String(count);
      entry.last.hidden = out || count !== 1;
      entry.stars.textContent = view.options.rounds > 1 && !out ? stars(view.roundWins[seat], view.options.rounds) : '';
      entry.text.textContent = out ? `${seatName(seat)} left the game`
        : `${seatName(seat)}: ${plural(count, 'card')}${view.options.rounds > 1 ? `, ${plural(view.roundWins[seat], 'round')} won` : ''}${turn ? ', to play' : ''}`;
      return entry.node;
    });
    if (nodes.length !== seats.childElementCount || nodes.some((node, i) => seats.children[i] !== node)) seats.replaceChildren(...nodes);
  }

  function renderTable(view, moves) {
    const canDraw = moves.some((move) => move.draw);
    const pending = view.pending;
    deck.disabled = !canDraw;
    deck.classList.toggle('is-ready', canDraw);
    deck.setAttribute('aria-label', canDraw ? (pending ? `Take ${pending} cards` : 'Draw a card') : `Draw pile, ${view.deck} cards`);
    if (!deckStack.childElementCount) deckStack.append(cardBack(), cardBack(), cardBack());
    deckPenalty.textContent = pending ? `+${pending}` : '';
    deckLabel.textContent = canDraw ? (pending ? `Take ${pending}` : 'Draw') : `${view.deck} left`;

    const last = pileHistory.at(-1);
    if (!last || !sameCard(last.card, view.top)) {
      pileHistory = [...pileHistory.slice(-3), { card: view.top, tilt: Math.round(Math.random() * 14 - 7) }];
    }
    pile.replaceChildren(...pileHistory.map((entry, i) => {
      const isTop = i === pileHistory.length - 1;
      const node = faceCard(entry.card, isTop ? 'un-top' : 'un-under', isTop ? `Top card: ${cardName(entry.card)}` : null);
      const depth = pileHistory.length - 1 - i;
      node.style.setProperty('--tilt', `${depth ? entry.tilt + (depth % 2 ? 11 : -11) : entry.tilt / 2}deg`);
      return node;
    }));

    table.dataset.colour = view.color;
    flood.dataset.colour = view.color;
    ring.classList.toggle('is-back', view.dir !== 1);
    colourPill.replaceChildren(
      el('span', { class: `un-dot un-${view.color}`, 'aria-hidden': 'true' }, COLOUR_MARKS[view.color]),
      COLOUR_NAMES[view.color],
      el('span', { class: 'sr-only' }, view.dir === 1 ? ', playing clockwise' : ', playing anticlockwise'));

    prompt.textContent = headline(view, moves);
    prompt.classList.toggle('is-mine', moves.length > 0);
    pass.hidden = !moves.some((move) => move.pass);

    const me = seated() ? message.you : null;
    mine.hidden = me === null || view.options.rounds === 1;
    if (!mine.hidden) {
      mine.textContent = `You ${stars(view.roundWins[me], view.options.rounds)}`;
    }

    const playable = moves.some((move) => move.play !== undefined);
    const exposed = me !== null && !message.result && view.exposed === me;
    const early = playable && view.hand?.length === 2 && view.called !== me;
    uno.hidden = me === null;
    uno.disabled = !(exposed || early);
    uno.classList.toggle('is-called', me !== null && view.called === me);
    uno.setAttribute('aria-label', exposed ? 'Say UNO now' : view.called === me && me !== null ? 'UNO said' : 'Say UNO');
    uno.replaceChildren(view.called === me && me !== null ? 'UNO ✓' : 'UNO!', exposed ? el('small', null, 'Say it!') : '');
  }

  function headline(view, moves) {
    if (message.result) return '';
    const pending = view.pending;
    if (moves.length) {
      const playable = moves.some((move) => move.play !== undefined);
      if (pending) return playable ? `Stack or take ${pending}` : `Take ${pending}`;
      if (view.drawn) return playable ? 'Play a card or pass' : 'No match. Pass';
      if (!playable && view.hand?.length === 1 && !/^\d$/.test(view.hand[0].v)) return 'Finish on a number. Draw';
      return playable ? 'Your turn' : 'No match. Draw';
    }
    const name = seatName(view.current);
    return pending ? `${name} faces +${pending}` : `${name}’s turn`;
  }

  function renderCatch(view) {
    const target = view.exposed;
    const allowed = seated() && !message.result && target !== null && target !== message.you;
    if (!allowed || target !== catchSeat) {
      clearTimeout(catchTimer);
      catchSeat = allowed ? target : null;
      catchReady = false;
      if (allowed) {
        catchTimer = setTimeout(() => {
          catchReady = true;
          renderCatch(message.view);
        }, CATCH_AFTER_MS);
      }
    }
    const show = allowed && catchReady;
    if (show && catcher.hidden) {
      const player = message.players?.[target];
      catcher.replaceChildren(player ? avatar(player, 34) : '', el('span', null, 'Catch!'));
      catcher.setAttribute('aria-label', `Catch ${seatName(target)}`);
      sound('pop');
    }
    catcher.hidden = !show;
  }

  // ---- the hand

  function renderHand(view, moves) {
    const own = view.hand || [];
    const seen = {};
    const list = own
      .map((card, index) => ({ card, index }))
      .sort((a, b) => COLOUR_ORDER.indexOf(a.card.c) - COLOUR_ORDER.indexOf(b.card.c)
        || VALUE_ORDER.indexOf(a.card.v) - VALUE_ORDER.indexOf(b.card.v))
      .map((item) => {
        const id = `${item.card.c}${item.card.v}`;
        seen[id] = (seen[id] || 0) + 1;
        return { ...item, key: `${id}-${seen[id]}` };
      });
    const added = [];
    const keep = new Set(list.map((item) => item.key));
    for (const key of cards.keys()) if (!keep.has(key)) cards.delete(key);
    if (!keep.has(raised)) raised = null;
    const slots = list.map(({ card, index, key }) => {
      let slot = cards.get(key);
      if (!slot) {
        slot = el('span', { class: 'un-slot' }, el('button', {
          type: 'button',
          class: `un-card un-face un-${card.c}`,
          'data-key': `card-${key}`,
          // Pointers are handled by the whole hand; this is the keyboard.
          onclick: (event) => {
            if (event.detail === 0) tryPlay(key);
          },
        }, cardFace(card)));
        cards.set(key, slot);
        added.push(slot.firstChild);
      }
      const button = slot.firstChild;
      const playable = moves.some((move) => move.play === index);
      button.dataset.index = index;
      button.classList.toggle('can', playable);
      button.classList.toggle('is-raised', raised === key || choosing === key);
      button.setAttribute('aria-label', playable ? `Play ${cardName(card)}` : `${cardName(card)}, cannot be played now`);
      button.setAttribute('aria-disabled', String(!playable));
      return slot;
    });
    const focused = hand.contains(document.activeElement) ? document.activeElement : null;
    const split = slots.length > ONE_ROW ? Math.ceil(slots.length / 2) : slots.length;
    const rows = [slots.slice(0, split), slots.slice(split)].filter((row) => row.length);
    const shape = rows.map((row) => row.map((slot) => slot.firstChild.dataset.key).join()).join('|');
    if (hand.dataset.shape !== shape) {
      hand.dataset.shape = shape;
      hand.querySelectorAll('.un-row').forEach((row) => row.remove());
      hand.append(...rows.map((row) => el('div', { class: 'un-row' }, row)));
      if (focused?.isConnected) focused.focus();
    }
    hand.classList.toggle('is-two', rows.length > 1);
    const buttons = slots.map((slot) => slot.firstChild);
    const stop = buttons.includes(focused) ? focused : buttons.find((button) => button.classList.contains('can')) || buttons[0];
    for (const button of buttons) button.tabIndex = button === stop ? 0 : -1;
    return added;
  }

  const keyOf = (button) => button.dataset.key.slice('card-'.length);

  function setRaised(key) {
    if (raised !== key && key) sound('tap');
    raised = key;
    for (const [other, slot] of cards) slot.firstChild.classList.toggle('is-raised', other === key);
  }

  function tryPlay(key) {
    const button = cards.get(key)?.firstChild;
    if (!button) return;
    if (!button.classList.contains('can')) {
      if (!reduced()) animate(button, [{ translate: '0' }, { translate: '-5px' }, { translate: '5px' }, { translate: '0' }], { duration: 200 });
      return;
    }
    const index = Number(button.dataset.index);
    if (message.view.hand[index].c === 'w') {
      choosing = key;
      render();
      picker.querySelector('button')?.focus();
    } else {
      act({ play: index });
    }
  }

  function cardAt(x, y) {
    const lifted = cards.get(raised)?.firstChild;
    if (lifted) {
      const box = lifted.getBoundingClientRect();
      if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) return raised;
    }
    const rows = [...hand.querySelectorAll('.un-row')];
    const row = rows.findLast((node) => y >= node.getBoundingClientRect().top) || rows[0];
    if (!row) return null;
    const slots = [...row.children];
    const slot = slots.findLast((node) => x >= node.getBoundingClientRect().left) || slots[0];
    return keyOf(slot.firstChild);
  }

  function dropDrag() {
    const button = cards.get(drag?.key)?.firstChild;
    if (button) {
      button.style.translate = '';
      button.classList.remove('is-dragged');
    }
    drag = null;
  }

  hand.addEventListener('pointerdown', (event) => {
    if (event.button > 0 || drag) return;
    const key = cardAt(event.clientX, event.clientY);
    if (!key) return;
    hand.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, key, x: event.clientX, y: event.clientY, wasRaised: raised === key, moved: false, up: false };
    setRaised(key);
  });
  hand.addEventListener('pointermove', (event) => {
    if (event.pointerId !== drag?.id) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    const button = cards.get(drag.key)?.firstChild;
    if (!button) return;
    if (Math.hypot(dx, dy) > SLOP_PX) drag.moved = true;
    if (!drag.up && -dy > button.offsetHeight * 0.55) {
      drag.up = true;
      button.classList.add('is-dragged');
    }
    if (drag.up) {
      button.style.translate = `${dx}px ${dy}px`;
    } else if (drag.moved) {
      const key = cardAt(event.clientX, event.clientY);
      if (key && key !== drag.key) {
        drag.key = key;
        setRaised(key);
      }
    }
  });
  hand.addEventListener('pointerup', (event) => {
    if (event.pointerId !== drag?.id) return;
    const { key, moved, up, wasRaised, y } = drag;
    dropDrag();
    // A flick or a drag towards the table plays; coming back down does not.
    if (up) {
      if (y - event.clientY > cards.get(key)?.firstChild.offsetHeight * 0.55) tryPlay(key);
    } else if (!moved && (wasRaised || cards.size <= TAP_PLAYS_UP_TO)) {
      tryPlay(key);
    }
  });
  hand.addEventListener('pointercancel', dropDrag);
  hand.addEventListener('keydown', (event) => {
    const rows = [...hand.querySelectorAll('.un-row')].map((row) => [...row.children].map((slot) => slot.firstChild));
    const all = rows.flat();
    const at = all.indexOf(event.target);
    if (at < 0) return;
    const row = rows.findIndex((buttons) => buttons.includes(event.target));
    const column = rows[row].indexOf(event.target);
    const other = rows[event.key === 'ArrowUp' ? row - 1 : row + 1];
    let next = null;
    if (event.key === 'ArrowLeft') next = all[at - 1];
    else if (event.key === 'ArrowRight') next = all[at + 1];
    else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') next = other?.[Math.min(column, other.length - 1)];
    else return;
    event.preventDefault();
    if (!next) return;
    for (const button of all) button.tabIndex = button === next ? 0 : -1;
    setRaised(null);
    next.focus();
  });

  // ---- the colour picker

  function cancelChoice() {
    const key = choosing;
    choosing = null;
    raised = null;
    render();
    cards.get(key)?.firstChild.focus();
  }

  function renderPicker() {
    picker.hidden = choosing === null;
    if (choosing === null) {
      picker.replaceChildren();
      return;
    }
    if (picker.childElementCount) return;
    picker.append(el('div', { class: 'un-sheet' },
      el('p', null, 'Pick a colour'),
      el('div', { class: 'un-quarters' }, PICK_ORDER.map((color) => el('button', {
        type: 'button',
        class: `un-pick un-${color}`,
        'data-key': `colour-${color}`,
        onclick: () => {
          const index = Number(cards.get(choosing)?.firstChild.dataset.index);
          choosing = null;
          raised = null;
          renderPicker();
          act({ play: index, color });
        },
      }, el('span', { 'aria-hidden': 'true' }, COLOUR_MARKS[color]), COLOUR_NAMES[color]))),
      el('button', { type: 'button', class: 'un-cancel', 'data-key': 'colour-cancel', onclick: cancelChoice }, 'Cancel')));
  }

  // ---- the end

  function renderOver(view) {
    const winner = message.result.winners?.[0];
    const rounds = view.options.rounds;
    const standing = view.counts
      .map((count, seat) => ({ seat, count, out: view.dropped.includes(seat), wins: view.roundWins[seat] }))
      .sort((a, b) => (b.seat === winner) - (a.seat === winner) || a.out - b.out || b.wins - a.wins || a.count - b.count);
    const playerAt = (seat) => message.players?.[seat] || { label: `Seat ${seat + 1}` };
    const places = standing.map((row, i) => {
      let line = row.out ? 'left' : row.count ? `${plural(row.count, 'card')} left` : 'all gone';
      if (rounds > 1 && !row.out) line = plural(row.wins, 'round');
      return { player: playerAt(row.seat), rank: i + 1, line };
    });
    const awards = [];
    const award = (title, values, line) => {
      const best = Math.max(0, ...values.filter(Boolean));
      if (best) awards.push({ title, player: playerAt(values.indexOf(best)), line: line(best) });
    };
    const losers = standing.filter((row) => row.seat !== winner && !row.out);
    award('Card collector', view.counts.map((count, seat) => (losers.some((row) => row.seat === seat) && count > 1 ? count : 0)), (n) => `${plural(n, 'card')} left`);
    if (watchedFromStart) {
      award('Card magnet', taken, (n) => `made to take ${n}`);
      award('Eagle eye', catches, (n) => (n === 1 ? '1 catch' : `${n} catches`));
    }
    const close = losers.find((row) => row.count === 1);
    if (close && awards.length < 3) awards.push({ title: 'So close', player: playerAt(close.seat), line: 'one card away' });
    over.replaceChildren(podium({ title: winner === message.you ? 'You win!' : winner === undefined ? 'Draw' : `${seatName(winner)} wins`, places, awards }));
  }

  // ----

  function render() {
    const view = message.view;
    const focused = root.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    const moves = myMoves();
    if (choosing !== null) {
      const index = Number(cards.get(choosing)?.firstChild.dataset.index);
      if (!moves.some((move) => move.play === index)) choosing = null;
    }
    root.classList.toggle('is-mine', moves.length > 0);
    renderSeats(view);
    renderTable(view, moves);
    renderCatch(view);
    const added = renderHand(view, moves);
    renderPicker();
    const ended = Boolean(message.result);
    over.hidden = !(ended && showOver);
    table.hidden = hand.hidden = ended && showOver;
    if (ended && showOver) renderOver(view);
    spoken.textContent = `${describe(view.last)} ${prompt.textContent}`;
    if (focused && !root.contains(document.activeElement)) root.querySelector(`[data-key="${focused}"]`)?.focus();
    return added;
  }

  const signatureOf = (view) => JSON.stringify([view.last, view.counts, view.deck, view.top, view.color, view.current, view.called, view.exposed, view.pending, view.round, view.dropped, Boolean(message.result)]);

  function update(next) {
    if (!next.view?.counts) return;
    message = next;
    const view = next.view;
    const before = previous;
    const signature = signatureOf(view);
    const changed = before !== null && before.signature !== signature;
    if (changed) {
      settle();
      unlock();
      dropDrag();
    }
    if (before === null) {
      showOver = Boolean(next.result);
      watchedFromStart = view.round === 1 && !view.last && !next.result;
      if (view.last) note(describe(view.last));
    }
    if (next.result && before && !before.over) {
      overTimer = setTimeout(() => {
        showOver = true;
        render();
      }, document.hidden ? 0 : PODIUM_AFTER_MS);
    }
    const added = render();
    const myTurn = myMoves().length > 0;
    previous = {
      signature,
      lastJson: JSON.stringify(view.last),
      counts: view.counts,
      called: view.called,
      exposed: view.exposed,
      pending: view.pending,
      round: view.round,
      over: Boolean(next.result),
      myTurn,
    };
    if (document.hidden) {
      watchedFromStart = false; // the awards only count what was seen
      return;
    }
    if (before === null) {
      if (!watchedFromStart) return;
      const sides = view.counts.map((count, seat) => {
        const player = next.players?.[seat] || { label: seatName(seat) };
        return { name: nameOf(player), players: [player] };
      });
      const rounds = view.options.rounds > 1 ? `first to ${view.options.rounds}` : 'one round';
      versus(root, sides, `Stacking ${view.options.stack ? 'on' : 'off'}, ${rounds}`);
      deal(1300);
      return;
    }
    if (!changed) return;
    react(view, before);
    if (view.round === before.round) added.forEach((node, i) => arrive(node, deck, { delay: i * (added.length > 8 ? 60 : 130) }));
    if (next.result && !before.over) finish();
    else if (myTurn && !before.myTurn) {
      sound('turn');
      buzz('turn');
    }
  }

  // Coming back to the page must show the table as it is, with nothing half way.
  const onVisibility = () => {
    if (document.hidden) {
      settle();
      dropDrag();
    }
  };
  document.addEventListener('visibilitychange', onVisibility);
  const sparks = () => {
    if (!uno.disabled) burst(root, { ...centreOf(uno), kind: 'star' });
  };
  uno.addEventListener('pointerdown', sparks);

  return {
    update,
    destroy() {
      settle();
      unlock();
      clearTimeout(catchTimer);
      clearTimeout(overTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      root.remove();
    },
  };
}
