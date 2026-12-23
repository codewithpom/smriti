// Hand cricket board: scoreboard, last ball and six number buttons.
import { el } from '../util.js';

export function mount(host, { send, nameOf }) {
  const info = el('p', { class: 'muted' });
  const score = el('div', { class: 'hc-score' });
  const reveal = el('p', { class: 'hc-reveal', role: 'status' });
  const hint = el('p', { class: 'muted small', role: 'status' });
  const pad = el('div', { class: 'hc-pad', role: 'group', 'aria-label': 'Pick a number' });
  const buttons = [1, 2, 3, 4, 5, 6].map((pick) => el('button', {
    type: 'button',
    class: 'btn hc-pick',
    onclick: () => {
      buttons.forEach((b) => { b.disabled = true; });
      hint.textContent = `You picked ${pick}.`;
      send({ pick });
    },
  }, String(pick)));
  pad.append(...buttons);
  const root = el('div', { class: 'hc' }, info, score, reveal, pad, hint);
  host.append(root);
  let shown = '';

  function update(msg) {
    const view = msg.view;
    const seated = msg.you != null;
    const playing = msg.status === 'playing';
    const target = view.target == null ? '' : ` Target ${view.target}.`;
    info.textContent = `Innings ${view.innings}. Balls ${view.balls} of 30.${target}`;
    score.replaceChildren(...view.scores.map((runs, seat) => el('div', { class: view.batting === seat ? 'hc-side is-batting' : 'hc-side' },
      el('span', { text: nameOf(msg.players[seat]) }),
      el('b', { text: String(runs) }),
      el('span', { class: 'muted small', text: view.batting === seat ? 'Batting' : 'Bowling' }),
      playing && view.picked[seat] ? el('span', { class: 'pill', text: 'Picked' }) : null)));
    const last = view.last;
    const text = last
      ? `Last ball: ${nameOf(msg.players[0])} showed ${last.picks[0]}, ${nameOf(msg.players[1])} showed ${last.picks[1]}.${last.out ? ' Out!' : ''}`
      : '';
    const key = `${view.innings}:${view.balls}:${text}`;
    if (key !== shown) {
      reveal.textContent = text;
      shown = key;
    }
    pad.hidden = !seated || !playing;
    const canPick = seated && playing && msg.turn.includes(msg.you) && !view.picked[msg.you];
    buttons.forEach((b) => { b.disabled = !canPick; });
    if (!seated || !playing) hint.textContent = '';
    else hint.textContent = canPick ? 'Pick a number.' : 'Waiting for the other pick.';
  }

  return {
    update,
    destroy() {
      root.remove();
    },
  };
}
