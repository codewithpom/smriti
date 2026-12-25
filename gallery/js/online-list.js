// "Online now" list with a voice invite button, shared by the chat tab and anything else that wants it.
import { hub, playerName } from './live.js';
import { el } from './util.js';
import { avatar } from './games/fx.js';
import { inLounge, joinLounge } from './voice-lounge.js';

const INVITE_WAIT_MS = 30 * 1000;

// Invites someone to the common voice room. Joins the room first when the sender is not in it.
export async function inviteToVoice(pid) {
  if (!inLounge()) {
    const joined = await joinLounge();
    if (!joined) return false;
  }
  return hub.send({ t: 'voice.invite', pid });
}

export function onlineList({ onInvite, label = '🎙️ Invite', open = false } = {}) {
  const invited = new Map(); // pid -> timer
  const offs = [];
  let expanded = open;
  let note = '';

  const heading = el('button', { type: 'button', class: 'online-toggle btn btn-quiet', 'aria-expanded': String(expanded) });
  const body = el('div', { class: 'online-body' });
  const status = el('p', { class: 'online-note small muted', role: 'status' });
  const root = el('section', { class: 'online-list' }, heading, body, status);

  function setNote(text) {
    note = text;
    status.textContent = text;
  }

  function invite(pid) {
    if (invited.has(pid)) return;
    invited.set(pid, setTimeout(() => {
      invited.delete(pid);
      render();
    }, INVITE_WAIT_MS));
    setNote('');
    render();
    Promise.resolve(onInvite?.(pid)).then((ok) => {
      if (ok !== false) return;
      clearTimeout(invited.get(pid));
      invited.delete(pid);
      setNote('Could not send the invite. Try again.');
      render();
    }, () => {
      clearTimeout(invited.get(pid));
      invited.delete(pid);
      setNote('Could not send the invite. Try again.');
      render();
    });
  }

  function render() {
    const me = hub.state.me?.pid;
    const people = hub.state.online.filter((pid) => pid !== me);
    heading.textContent = `Online now (${people.length})`;
    heading.setAttribute('aria-expanded', String(expanded));
    body.hidden = !expanded;
    body.replaceChildren(...(people.length
      ? people.map((pid) => el('div', { class: 'online-row' },
        el('span', { class: 'online-who' }, avatar({ pid }, 32), el('span', { text: playerName({ pid }) })),
        el('button', {
          type: 'button',
          class: 'btn online-invite',
          disabled: invited.has(pid),
          onclick: () => invite(pid),
        }, invited.has(pid) ? 'Invited' : label)))
      : [el('p', { class: 'lb-empty muted small', text: 'Nobody else right now.' })]));
    status.textContent = note;
  }

  heading.addEventListener('click', () => {
    expanded = !expanded;
    render();
  });

  offs.push(
    hub.on('online', render),
    hub.on('hello', render),
    hub.on('status', render),
    hub.on('invite.error', (info) => setNote(info.text)));

  render();

  root.destroy = () => {
    offs.forEach((off) => off());
    for (const timer of invited.values()) clearTimeout(timer);
    invited.clear();
  };
  return root;
}
