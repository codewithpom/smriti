// The coin toss shown before handcricket and chess: call, flip, choose.
import { el } from '../util.js';
import { reduced, sound, stamp } from './fx.js';

const FLIP_MS = 1600;
const SIDES = { heads: 'Heads', tails: 'Tails' };

export function mountToss(host, { send, nameOf, choices }) {
  const coin = el('div', { class: 'toss-coin', 'aria-hidden': 'true' },
    el('span', { class: 'toss-face heads', text: 'H' }),
    el('span', { class: 'toss-face tails', text: 'T' }));
  const line = el('p', { class: 'toss-line', role: 'status' });
  const actions = el('div', { class: 'toss-actions' });
  const root = el('div', { class: 'toss g-card', hidden: true }, el('h3', { class: 'toss-title', text: 'Toss time' }), el('div', { class: 'toss-stage' }, coin), line, actions);
  host.append(root);

  let msg = null;
  let flipped = false;
  let timer = null;
  let sentFor = null; // phase whose move is already on its way

  const button = (text, move, cls) => el('button', {
    type: 'button', class: `g-btn ${cls}`,
    onclick: () => {
      sentFor = msg.view.phase;
      sound('pick');
      for (const b of actions.children) b.disabled = true;
      send(move);
    },
  }, text);

  function render() {
    const view = msg.view;
    const toss = view.toss;
    const over = view.phase === 'play' || view.phase === 'done' || msg.status === 'finished';
    root.hidden = !timer && (over || !toss || msg.status === 'waiting');
    if (timer || root.hidden) return;
    coin.classList.toggle('show-tails', toss.coin === 'tails');
    const mine = (seat) => msg.you != null && msg.you === seat;
    let text = '';
    let buttons = [];
    if (view.phase === 'toss') {
      if (mine(toss.caller)) {
        text = 'Your call!';
        buttons = [button('Heads', { call: 'heads' }, 'sun'), button('Tails', { call: 'tails' }, 'sky')];
      } else text = `${nameOf(toss.caller)} is calling the toss...`;
    } else if (view.phase === 'choose') {
      const result = `${SIDES[toss.coin] || ''}! `;
      if (mine(toss.winner)) {
        text = `${result}You won the toss. Pick one.`;
        buttons = choices.map((choice, i) => button(choice.label, { choose: choice.id }, i ? 'sky' : 'pink'));
      } else text = `${result}${nameOf(toss.winner)} won the toss and is choosing...`;
    }
    line.textContent = text;
    if (sentFor === view.phase) for (const b of buttons) b.disabled = true;
    actions.replaceChildren(...buttons);
  }

  function land() {
    timer = null;
    coin.classList.remove('flipping');
    render();
    if (!root.hidden) stamp(root, SIDES[msg.view.toss.coin] || 'Toss', 'gold');
  }

  return {
    update(next) {
      if (!next?.view) return;
      const previous = msg;
      msg = next;
      // An error reply leaves the phase unchanged, so a fresh state message re-enables the buttons.
      sentFor = null;
      const toss = next.view.toss;
      if (!toss?.coin) flipped = false;
      else if (!flipped) {
        flipped = true;
        const justTossed = (previous && !previous.view.toss?.coin) || next.events?.some((e) => e.t === 'toss');
        if (justTossed && !reduced()) {
          root.hidden = false;
          line.textContent = `${nameOf(toss.caller)} called ${toss.call}...`;
          actions.replaceChildren();
          coin.classList.remove('show-tails', 'flipping');
          void coin.offsetWidth; // restart the animation
          coin.classList.toggle('show-tails', toss.coin === 'tails');
          coin.classList.add('flipping');
          sound('coin');
          timer = setTimeout(land, FLIP_MS);
        } else if (justTossed) sound('coin');
      }
      render();
    },
    destroy() {
      clearTimeout(timer);
      root.remove();
    },
  };
}
