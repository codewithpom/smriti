// Common chat room. Message text is untrusted: it only ever becomes a text node.
import { hub, personOf, playerName, confirmButton } from '../live.js';
import { el, avatar } from '../util.js';
import { loungeCard } from '../voice-lounge.js';
import { musicCard } from '../music.js';
import { onlineList, inviteToVoice } from '../online-list.js';

const MAX_LENGTH = 500;
const GROUP_MS = 5 * 60 * 1000;
const ERRORS = {
  rate_limited: 'You are sending messages too fast. Wait a few seconds, then send again.',
  muted: 'You are muted for a while and cannot send messages.',
};

function relativeTime(at) {
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

export function mount(host) {
  const offs = [];
  let sent = '';
  let last = null;

  const notice = el('p', { class: 'muted', role: 'status' });
  const retry = el('button', { type: 'button', class: 'btn', onclick: () => hub.retry() }, 'Try again');
  const log = el('div', { class: 'chat-log', role: 'region', 'aria-label': 'Messages', tabindex: '0' });
  const announce = el('div', { class: 'sr-only', 'aria-live': 'polite' });
  const error = el('p', { class: 'chat-error small', role: 'alert' });
  const count = el('span', { class: 'muted small' });
  const input = el('textarea', { class: 'chat-input', rows: '2', maxlength: String(MAX_LENGTH), 'aria-label': 'Message', placeholder: 'Write a message' });
  const submit = el('button', { type: 'submit', class: 'btn btn-primary' }, 'Send');
  const form = el('form', { class: 'chat-form' }, input, el('div', { class: 'chat-form-side' }, submit, count));
  const reports = el('section', { class: 'chat-reports' });
  const room = el('div', { class: 'chat-room' }, log, error, form, reports);
  const online = onlineList({ onInvite: inviteToVoice });

  host.append(el('div', { class: 'chat' },
    el('h1', { text: 'Chat' }),
    loungeCard(),
    musicCard(),
    online,
    el('div', { class: 'live-notice' }, notice, retry),
    room, announce));

  const isAdmin = () => !!hub.state.me?.admin;
  const atBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 48;

  function toBottom() {
    log.scrollTop = log.scrollHeight;
    seen();
  }

  function seen() {
    if (!document.hidden && atBottom()) hub.markRead();
  }

  function actions(msg) {
    const box = el('div', { class: 'chat-actions', hidden: true });
    const report = el('button', {
      type: 'button',
      class: 'btn btn-quiet',
      onclick: () => {
        if (!hub.send({ t: 'chat.report', id: msg.id })) return;
        report.textContent = 'Reported';
        report.disabled = true;
      },
    }, 'Report');
    box.append(report);
    if (isAdmin()) {
      box.append(
        confirmButton('Delete', 'Confirm delete', () => hub.send({ t: 'chat.del', id: msg.id }), 'btn btn-quiet'),
        confirmButton('Mute 1 hour', 'Confirm mute', () => hub.send({ t: 'mute', uid: msg.uid, minutes: 60 }), 'btn btn-quiet'));
    }
    const more = el('button', {
      type: 'button',
      class: 'btn btn-quiet chat-more',
      'aria-label': `Actions for message from ${playerName(msg)}`,
      'aria-expanded': 'false',
      onclick: () => {
        box.hidden = !box.hidden;
        more.setAttribute('aria-expanded', String(!box.hidden));
      },
    }, '⋯');
    return [more, box];
  }

  function row(msg) {
    const mine = msg.uid === hub.state.me?.uid;
    const grouped = !!last && last.uid === msg.uid && msg.at - last.at < GROUP_MS;
    last = msg;
    const person = personOf(msg) || { name: playerName(msg) };
    const head = grouped ? null : el('div', { class: 'chat-head' },
      el('b', { text: mine ? 'You' : playerName(msg) }),
      el('time', { class: 'muted small', 'data-at': String(msg.at), datetime: new Date(msg.at).toISOString() }, relativeTime(msg.at)));
    const controls = !mine || isAdmin() ? actions(msg) : [];
    return el('div', { class: grouped ? 'chat-msg grouped' : 'chat-msg' },
      el('div', { class: 'chat-face' }, grouped ? null : avatar(person, 'avatar-sm')),
      el('div', { class: 'chat-body' }, head, el('p', { class: 'chat-text', text: msg.text }), controls[1]),
      controls[0]);
  }

  function renderLog() {
    const stick = atBottom();
    const top = log.scrollTop;
    last = null;
    log.replaceChildren(...hub.state.chat.map(row));
    if (!hub.state.chat.length) log.append(el('p', { class: 'empty', text: 'No messages yet.' }));
    if (stick) toBottom();
    else log.scrollTop = top;
  }

  function onChat({ msg }) {
    const stick = atBottom() || msg.uid === hub.state.me?.uid;
    log.querySelector('.empty')?.remove();
    log.append(row(msg));
    if (msg.uid !== hub.state.me?.uid) announce.textContent = `${playerName(msg)}: ${msg.text}`;
    else sent = '';
    if (stick) toBottom();
  }

  function renderReports() {
    reports.replaceChildren();
    if (!isAdmin()) return;
    const rows = hub.state.reports;
    reports.append(el('h2', { class: 'section-title', text: `Reports (${rows.length})` }));
    if (!rows.length) reports.append(el('p', { class: 'muted', text: 'Nothing reported.' }));
    for (const item of rows) {
      const msg = item.msg || item;
      const id = item.msgId ?? msg.id;
      reports.append(el('div', { class: 'chat-report' },
        el('div', { class: 'chat-body' },
          el('b', { text: playerName(msg) }),
          el('p', { class: 'chat-text', text: msg.text || 'Message no longer kept.' })),
        el('div', { class: 'chat-actions' },
          confirmButton('Delete', 'Confirm delete', () => hub.send({ t: 'chat.del', id })),
          msg.uid ? confirmButton('Mute 1 hour', 'Confirm mute', () => hub.send({ t: 'mute', uid: msg.uid, minutes: 60 })) : null)));
    }
  }

  function renderStatus() {
    const status = hub.state.status;
    const ready = status === 'open' && !!hub.state.me;
    if (status === 'unavailable') notice.textContent = 'Chat is not switched on yet.';
    else if (ready) notice.textContent = '';
    else notice.textContent = 'Connecting…';
    retry.hidden = status !== 'unavailable' || hub.disabled;
    room.hidden = !hub.state.me || status === 'unavailable';
    submit.disabled = !ready;
  }

  function updateCount() {
    count.textContent = input.value.length ? `${input.value.length}/${MAX_LENGTH}` : '';
  }

  function send() {
    const text = input.value.trim().slice(0, MAX_LENGTH);
    if (!text) return;
    error.textContent = '';
    if (!hub.send({ t: 'chat', text })) {
      error.textContent = 'Not connected. Your message was not sent.';
      return;
    }
    sent = text;
    input.value = '';
    updateCount();
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    send();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    send();
  });
  input.addEventListener('input', updateCount);
  log.addEventListener('scroll', seen, { passive: true });

  offs.push(
    hub.on('status', renderStatus),
    hub.on('hello', () => {
      renderStatus();
      renderLog();
      renderReports();
      toBottom();
    }),
    hub.on('chat', onChat),
    hub.on('chat.del', () => {
      renderLog();
      renderReports();
    }),
    hub.on('reports', renderReports),
    hub.on('error', (msg) => {
      // "Listen together" shares these codes and shows its own.
      if (!ERRORS[msg.code] || String(msg.re || '').startsWith('music.')) return;
      error.textContent = ERRORS[msg.code];
      if (!input.value && sent) input.value = sent;
      sent = '';
      updateCount();
    }));

  const timer = setInterval(() => {
    if (document.hidden) return;
    for (const time of log.querySelectorAll('time[data-at]')) time.textContent = relativeTime(Number(time.dataset.at));
  }, 60000);
  const onVisible = () => seen();
  document.addEventListener('visibilitychange', onVisible);

  renderStatus();
  renderLog();
  renderReports();
  requestAnimationFrame(toBottom);

  return {
    title: 'Chat',
    unmount() {
      clearInterval(timer);
      online.destroy();
      document.removeEventListener('visibilitychange', onVisible);
      offs.forEach((off) => off());
    },
  };
}
