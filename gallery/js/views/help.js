// #/help: numbers to call for someone whose phone is dead, on a borrowed phone. No Google sign-in.
// Nothing is stored or logged. Everything with a number in it lives in this view's memory and is wiped by reset().
import { el, plural, postJSON } from '../util.js';
import { API, NEAR_NAME } from '../config.js';
import { areasForPin, findAreas } from '../areas.js';
import { callLink, whatsappLink, helpMessage, roundSpot, localPhone, AREA_CREDIT } from '../near-text.js';

const PATH = '/near/help';
const SESSION_MS = 10 * 60 * 1000;
const NEW_TAB = { target: '_blank', rel: 'noopener noreferrer' };

const waitText = (s) => (s >= 90 ? plural(Math.ceil(s / 60), 'minute') : plural(Math.max(1, Math.ceil(s || 60)), 'second'));
function errorText(data) {
  switch (data?.error) {
    case 'wrong_login': return 'That email or help password is not right. Check both and try again.';
    case 'wait': return `Too many wrong tries. Wait ${waitText(data.retry)}, then try again.`;
    case 'daily_limit': return 'Help has already been used 3 times in the last 24 hours. The limit is 3 uses a day. Call 112 or a number you remember.';
    case 'session_over': return 'This session has ended and everything was cleared. Log in again (3 uses a day).';
    case 'bad_location': return 'That place did not work. It must be in India. Try a PIN code or area name.';
    case 'no_looks_left': return 'You have searched 2 times, the limit for one login. Numbers already shown stay here.';
    case 'not_configured': return 'Help is not set up on this site yet. Call 112.';
    case 'bad_request': return 'That was not accepted. Check what you typed and try again.';
    default: return 'Could not reach the server. Check the internet and try again. You can still call 112.';
  }
}

// Frees the login on the server. Sent so that it survives the page closing.
function endSession(token) {
  const body = JSON.stringify({ step: 'end', token });
  try { if (navigator.sendBeacon?.(API + PATH, new Blob([body], { type: 'application/json' }))) return; } catch { /* use fetch */ }
  fetch(API + PATH, { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true }).catch(() => {});
}

export function mount(root) {
  let token = null, me = null, spot = null, people = null, looksLeft = 2;
  let deadline = 0, timer = 0, geoTimer = 0;
  let run = 0; // bumped by reset(): answers that started before it are thrown away
  let seq = 0; // bumped by each new location choice
  let sending = false;

  const status = el('p', { class: 'nh-status', role: 'status' });
  const clock = el('span', { class: 'nh-clock', role: 'timer' });
  const done = el('button', { type: 'button', class: 'btn nh-btn', hidden: true, onclick: () => reset('Cleared. You can close this page.') }, 'Done');
  const body = el('div', { class: 'nh-body' });
  const bar = el('div', { class: 'nh-bar' }, el('a', { class: 'btn nh-btn nh-sos', href: 'tel:112' }, 'Call 112'), clock, done);

  root.append(el('div', { class: 'nh' },
    el('p', { class: 'nh-eyebrow' }, NEAR_NAME),
    el('h1', { text: 'Phone dead? Get help', tabindex: '-1' }),
    bar, status, body,
    el('p', { class: 'nh-back' }, el('a', { href: '#/' }, 'Back to sign in')),
    el('p', { class: 'muted small' }, 'Area data: ', AREA_CREDIT.map(([text, href], i) => [i ? '; ' : '', el('a', { href, ...NEW_TAB }, text)]), '.')));

  const say = (text, bad) => { status.textContent = text; status.classList.toggle('is-bad', !!bad); };
  const heading = (text) => el('h2', { tabindex: '-1', text });
  const focus = (node) => { node.focus({ preventScroll: true }); node.scrollIntoView({ block: 'nearest' }); };

  function reset(message, bad) {
    run++;
    if (token) endSession(token);
    token = me = spot = people = null;
    looksLeft = 2;
    sending = false;
    clearInterval(timer);
    clearTimeout(geoTimer);
    body.querySelectorAll('input').forEach((i) => { i.value = ''; });
    body.replaceChildren();
    clock.textContent = '';
    done.hidden = true;
    say(message || '', bad);
    loginStep();
  }

  // ---- step 1: log in
  function loginStep() {
    const field = (attrs) => el('input', { class: 'input nh-input', autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', required: true, ...attrs });
    const who = field({ id: 'nh-who', type: 'text', maxlength: '100' });
    // A password box, so the borrowed phone's keyboard does not learn the words; marked as a one-time code, so its browser does not offer to save them.
    const pass = field({ id: 'nh-pass', type: 'password', autocomplete: 'one-time-code', maxlength: '100' });
    let hidden = true;
    const show = el('button', { type: 'button', class: 'btn nh-btn', 'aria-pressed': 'false', 'aria-controls': 'nh-pass', onclick: () => {
      hidden = !hidden;
      pass.type = hidden ? 'password' : 'text';
      show.textContent = hidden ? 'Show' : 'Hide';
      show.setAttribute('aria-pressed', String(!hidden));
    } }, 'Show');
    const go = el('button', { type: 'submit', class: 'btn btn-primary nh-btn' }, 'Get numbers');
    const form = el('form', { class: 'nh-step', autocomplete: 'off', onsubmit: async (e) => {
      e.preventDefault();
      if (go.disabled) return;
      if (!who.value.trim() || !pass.value) { say('Enter your school email or reg number, and your help password.', true); return; }
      go.disabled = true;
      say('Checking…');
      const mine = run;
      const r = await postJSON(PATH, { step: 'login', who: who.value.trim(), password: pass.value });
      if (mine !== run) { if (r.ok) endSession(r.data.token); return; }
      if (!r.ok) { go.disabled = false; say(errorText(r.data), true); return; }
      start(r.data);
    } },
    el('h2', { text: 'Log in with your help password' }),
    el('label', { for: 'nh-who' }, 'School email or reg number'), who,
    el('label', { for: 'nh-pass' }, 'Help password'),
    el('div', { class: 'nh-row' }, pass, show),
    go,
    el('p', { class: 'muted nh-note', text: 'This is not your Google password. 3 uses a day. This site saves nothing on this phone, but calls and WhatsApp messages stay in its history.' }));
    body.append(form);
  }

  // ---- steps 2 and 3
  let family, results, finder;

  function start(data) {
    token = data.token;
    me = { name: data.name, parentPhone: data.parentPhone };
    // The borrowed phone's clock may be wrong, so never trust more than ten minutes, or none at all.
    const left = data.until - Date.now();
    deadline = Date.now() + (left > 0 && left < SESSION_MS ? left : SESSION_MS);
    body.querySelectorAll('input').forEach((i) => { i.value = ''; });
    family = el('section', { class: 'nh-step' });
    results = el('section', { class: 'nh-step', hidden: true });
    finder = el('section', { class: 'nh-step' });
    body.replaceChildren(family, results, finder);
    done.hidden = false;
    say(`Logged in. ${plural(data.usesLeft ?? 0, 'use')} left today (3 uses a day).`);
    showFamily();
    showFinder();
    tick();
    timer = setInterval(tick, 1000);
    focus(family.querySelector('h2'));
  }

  function tick() {
    if (!token) return;
    const s = Math.ceil((deadline - Date.now()) / 1000);
    if (s <= 0) { reset('Time is up. Everything was cleared. Log in again if you need to (3 uses a day).'); focus(body.querySelector('input')); return; }
    clock.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} left`;
    if (s === 60) say('1 minute left. Call now or note the number.', true);
  }

  const call = (phone, text, label, primary) => el('a', { class: `btn nh-btn${primary ? ' btn-primary' : ''}`, href: callLink(phone), 'aria-label': label }, text);
  const whatsapp = (phone, label) => el('a', { class: 'btn nh-btn', href: whatsappLink(phone, helpMessage(me.name, spot)), 'aria-label': label, ...NEW_TAB }, 'WhatsApp');

  function showFamily() {
    const phone = me.parentPhone;
    family.replaceChildren(heading('Your family'),
      phone
        ? el('div', { class: 'nh-card nh-family' },
          el('p', { class: 'nh-number', text: localPhone(phone) }),
          el('div', { class: 'nh-actions' }, call(phone, 'Call', 'Call your family', true), whatsapp(phone, 'WhatsApp your family')))
        : el('p', { text: 'No family number is saved. Find people near you below, or call 112.' }));
  }

  // ---- step 2: where are you
  function showFinder() {
    const locate = el('button', { type: 'button', class: 'btn btn-primary nh-btn', onclick: useLocation }, 'Use my location');
    const place = el('input', { id: 'nh-place', class: 'input nh-input', type: 'text', autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', maxlength: '60' });
    const choices = el('ul', { class: 'plain nh-choices' });
    const search = el('form', { class: 'nh-row', autocomplete: 'off', onsubmit: (e) => { e.preventDefault(); findPlace(place.value.trim(), choices); } },
      place, el('button', { type: 'submit', class: 'btn nh-btn' }, 'Search'));
    finder.replaceChildren(heading(people ? 'Search another place' : 'Find people near you'), locate,
      el('label', { for: 'nh-place' }, 'Or type a PIN code or area name'), search, choices);
  }

  function useLocation() {
    if (sending) return;
    const mine = run, turn = ++seq;
    let over = false;
    const current = () => !over && mine === run && turn === seq;
    const fail = (text) => { if (!current()) return; over = true; clearTimeout(geoTimer); say(text, true); };
    if (!navigator.geolocation) { fail('This phone cannot give a location. Type a PIN code or area name.'); return; }
    say('Finding your location…');
    clearTimeout(geoTimer);
    // The browser's own timeout does not run while its permission question is unanswered.
    geoTimer = setTimeout(() => fail('Finding your location took too long. Try again, or type a PIN code or area name.'), 20000);
    navigator.geolocation.getCurrentPosition((pos) => {
      if (!current()) return;
      over = true;
      clearTimeout(geoTimer);
      look({ lat: pos.coords.latitude, lon: pos.coords.longitude });
    }, (err) => {
      fail(err.code === 1 ? 'Location was not allowed. Type a PIN code or area name instead.'
        : err.code === 3 ? 'Finding your location took too long. Try again, or type a PIN code or area name.'
          : 'Your location is not available. Type a PIN code or area name instead.');
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  }

  async function findPlace(text, choices) {
    const mine = run, turn = ++seq;
    clearTimeout(geoTimer);
    choices.replaceChildren();
    const digits = text.replace(/\s/g, '');
    const isPin = /^\d+$/.test(digits);
    if (isPin ? digits.length !== 6 : text.length < 2) { say(isPin ? 'A PIN code has 6 digits.' : 'Type a PIN code or an area name.', true); return; }
    say('Searching…');
    let found;
    try { found = await (isPin ? areasForPin(digits) : findAreas(text)); } catch { found = null; }
    if (mine !== run || turn !== seq) return;
    if (!found) { say('Could not load the area list. Check the internet and try again.', true); return; }
    if (!found.length) { say(isPin ? 'That PIN code was not found. Try an area name.' : 'No area found. Try a PIN code.', true); return; }
    choices.replaceChildren(...found.map((a) => el('li', {}, el('button', { type: 'button', class: 'btn nh-btn nh-choice', onclick: () => {
      if (!sending) look({ lat: a.lat, lon: a.lon, area: a.area });
    } }, `${a.area}, ${a.district} ${a.pin}`))));
    say('Tap your area in the list.');
    focus(choices.querySelector('button'));
  }

  // ---- step 3: people near the spot. The exact spot stays here; the server gets a rounded one.
  async function look(where) {
    spot = where;
    showFamily();
    if (people) showPeople();
    sending = true;
    say('Finding people near you…');
    const mine = run;
    const r = await postJSON(PATH, { step: 'near', token, ...roundSpot(where) });
    if (mine !== run) return;
    sending = false;
    if (!r.ok) {
      const code = r.data?.error;
      if (code === 'session_over') { token = null; reset(errorText(r.data), true); focus(body.querySelector('input')); return; }
      if (code === 'no_looks_left') finder.replaceChildren();
      say(errorText(r.data), true);
      return;
    }
    people = r.data.people || [];
    looksLeft = r.data.looksLeft ?? 0;
    showPeople();
    if (looksLeft > 0) showFinder();
    else finder.replaceChildren(el('p', { class: 'muted', text: 'No more searches in this login (2 searches each).' }));
    say(people.length ? `${people.length === 1 ? '1 person' : `${people.length} people`} found.` : 'No one found near you.');
    focus(results.querySelector('h2'));
  }

  function personCard(p) {
    const phone = p.phone, parent = p.parentPhone;
    return el('li', { class: 'nh-card' },
      el('h3', {}, p.name, p.trusted ? el('span', { class: 'pill nh-pill' }, 'Trusted') : null),
      el('p', { class: 'muted', text: [p.area, p.distance].filter(Boolean).join(' · ') }),
      phone ? el('p', { class: 'nh-phone', text: localPhone(phone) }) : null,
      el('div', { class: 'nh-actions' },
        phone ? call(phone, 'Call', `Call ${p.name}`, true) : null,
        phone ? whatsapp(phone, `WhatsApp ${p.name}`) : null,
        parent ? call(parent, 'Call parent', `Call parent of ${p.name}`, !phone) : null),
      p.instagram ? el('a', { class: 'nh-insta', href: `https://www.instagram.com/${encodeURIComponent(p.instagram)}/`, ...NEW_TAB }, `Instagram @${p.instagram}`) : null);
  }

  function showPeople() {
    results.hidden = false;
    results.replaceChildren(heading('People near you'),
      people.length
        ? el('ul', { class: 'plain nh-people' }, people.map(personCard))
        : el('p', { text: 'No one is listed near you. Call your family number above, or 112.' }));
  }

  // Leaving or closing the page wipes it, so the back button shows an empty form.
  const onHide = () => reset();
  const onShow = (e) => { if (e.persisted) reset(); };
  const onVisible = () => { if (document.visibilityState === 'visible') tick(); };
  window.addEventListener('pagehide', onHide);
  window.addEventListener('pageshow', onShow);
  document.addEventListener('visibilitychange', onVisible);
  loginStep();

  return {
    title: 'Get help',
    unmount() {
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('pageshow', onShow);
      document.removeEventListener('visibilitychange', onVisible);
      reset();
      root.replaceChildren();
    },
  };
}
