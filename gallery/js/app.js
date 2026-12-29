// Hash router, shell wiring (theme, menu, nav state, open-question count, sign-in gate).
import { store, load, onChange } from './store.js';
import { el, ls } from './util.js';
import { onUser, signIn, signOut, currentProfile, fetchMe } from './auth.js';
import * as lightbox from './views/lightbox.js';
import * as gallery from './views/gallery.js';
import * as discover from './views/discover.js';
import * as people from './views/people.js';
import * as person from './views/person.js';
import * as friends from './views/friends.js';
import * as places from './views/places.js';
import * as review from './views/review.js';
import { DEMO } from './config.js';
import { renderLanding } from './landing.js';
import { hub, playerName } from './live.js';
import { lounge, mountLoungeBar, joinLounge } from './voice-lounge.js';
import { mountMusicDock } from './music.js';
import { enterFullscreen } from './games/shell.js';

const SITE = 'RKMV Gallery';
const views = { discover, gallery, people, person, friends, places, review };
// Loaded on first visit, so the public pages do not download the admin and upload code.
const lazyViews = {
  admin: () => import('./views/admin.js'),
  upload: () => import('./views/upload.js'),
  chat: () => import('./views/chat.js'),
  games: () => import('./views/games.js'),
  diary: () => import('./views/diary.js'),
  near: () => import('./views/near.js'),
};
const navFor = { person: 'people' };
const REVIEW = location.hostname === '127.0.0.1' || DEMO; // local review server and the public demo: no sign-in gate
const view = document.getElementById('view');
const $ = (s) => document.querySelector(s);

let current = null; // {name, inst, hash} the view mounted under #view (also the base under the lightbox)
let fromBase = false; // lightbox was opened from the base view, so closing can use history.back()

const ctx = {
  store, parts: [], query: new URLSearchParams(),
  setList(list) { store.list = list; },
  // Change the URL without re-running the router (replaceState/pushState fire no hashchange).
  setHash(hash, replace = false) {
    history[replace ? 'replaceState' : 'pushState'](null, '', hash);
    if (current) current.hash = location.hash;
  },
  go(hash, replace = false) { if (replace) location.replace(hash); else location.hash = hash; },
  base: () => (current ? current.hash : '#/'),
  closeLightbox() { if (fromBase) history.back(); else location.replace(ctx.base()); },
};

function parse() {
  const h = location.hash.slice(1) || '/';
  const i = h.indexOf('?');
  const path = i < 0 ? h : h.slice(0, i);
  const parts = path.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  return { parts, query: new URLSearchParams(i < 0 ? '' : h.slice(i + 1)) };
}

function setNav(name) {
  const key = navFor[name] || name;
  document.querySelectorAll('[data-route]').forEach((a) => {
    if (a.dataset.route === key) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  // The phone menu scrolls sideways; keep the current page's link on screen.
  const nav = document.getElementById('nav');
  const link = nav?.querySelector('[aria-current="page"]');
  if (link && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = link.offsetLeft - (nav.clientWidth - link.offsetWidth) / 2;
}

function mountView(name, mod = views[name]) {
  current?.inst?.unmount?.();
  view.replaceChildren();
  const inst = mod.mount(view, ctx) || {};
  current = { name, inst, hash: location.hash || '#/' };
  document.title = `${inst.title || name} - ${SITE}`;
  $('#topbar-title').textContent = inst.title || SITE;
  setNav(name);
  window.scrollTo(0, 0);
  view.querySelector('h1')?.setAttribute('tabindex', '-1');
  view.querySelector('h1')?.focus({ preventScroll: true });
}

function showError(e) {
  view.replaceChildren(
    el('h1', { text: 'Could not load the gallery', tabindex: '-1' }),
    el('p', { class: 'muted', text: 'The photo data is missing or this page was opened as a file. Serve the folder over HTTP and check that data/photos.json and data/people.json exist.' }),
    el('p', { class: 'muted small', text: String(e && e.message || e) }));
}

// A screen that is not a mounted view (sign-in, waiting, denied). Clears `current` so the next route remounts.
function renderScreen(title, ...kids) {
  current?.inst?.unmount?.();
  current = null;
  view.replaceChildren(el('h1', { text: title, tabindex: '-1' }), ...kids);
  document.title = `${title} - ${SITE}`;
  $('#topbar-title').textContent = SITE;
  setNav('');
  view.querySelector('h1').focus({ preventScroll: true });
}

// ---- access gate: signed out -> sign-in, pending/blocked/invalid -> message, ok -> the app
let access = null; // cached check, cleared on every sign-in/out and on "Check again"
function firstUser() {
  return new Promise((resolve) => { const off = onUser((u) => { off(); resolve(u); }); });
}
// One /api/me round trip settles access for any account that already has a profile; only a first sign-in touches Firestore.
async function verifyAccess() {
  const me = await fetchMe();
  if (me?.admin) return { state: 'ok', admin: true }; // admins need no roster entry (the Function checks ADMIN_EMAILS)
  if (me?.exists) { // the server already read users/{uid}: no Firestore SDK needed
    if (me.status === 'approved') return { state: 'ok', admin: false };
    return { state: me.status === 'blocked' ? 'blocked' : 'pending' };
  }
  // First sign-in (no profile yet) or /api/me unreachable: the client checks the roster and creates the profile.
  const p = await currentProfile();
  if (!p) return { state: 'invalid' };
  if (p.status !== 'approved') return { state: p.status === 'blocked' ? 'blocked' : 'pending' };
  return { state: 'ok', admin: false };
}

// Last known good result per account. It only decides what the app shows while the real check runs; every photo and
// data request is still authorised by the server, so a stale cache cannot expose anything.
const CACHE_KEY = 'smriti.access';
const readCache = (uid) => { try { const c = JSON.parse(ls.get(CACHE_KEY)); return c && c.uid === uid && c.state === 'ok' ? c : null; } catch { return null; } };
const writeCache = (uid, a) => { try { if (a.state === 'ok') ls.set(CACHE_KEY, JSON.stringify({ uid, state: 'ok', admin: !!a.admin })); else ls.set(CACHE_KEY, ''); } catch { /* storage unavailable */ } };

async function computeAccess() {
  try {
    const user = await firstUser();
    if (!user) { writeCache('', { state: 'signed-out' }); return { state: 'signed-out' }; }
    const cached = readCache(user.uid);
    const t0 = performance.now();
    const real = verifyAccess().then((a) => {
      writeCache(user.uid, a);
      if (ls.get('smritiPerf')) console.info('[smriti] access check ms', Math.round(performance.now() - t0), a.state);
      return a;
    });
    if (!cached) load().catch(() => { /* the gate below decides; the server enforces approval */ }); // data fetch overlaps the check
    if (!cached) return await real;
    // Returning member: open the app now, confirm in the background, and only redraw if the answer changed.
    real.then((a) => {
      if (a.state === cached.state && !!a.admin === !!cached.admin) return;
      access = Promise.resolve(a);
      route();
    }, () => { /* keep the cached view; the next sign-in event re-checks */ });
    return { state: 'ok', admin: cached.admin };
  } catch (error) {
    return { state: 'error', error };
  }
}
function checkAccess() {
  if (REVIEW) return Promise.resolve({ state: 'ok', admin: false });
  if (!access) {
    access = computeAccess().then((a) => { if (a.state === 'error') access = null; return a; });
  }
  return access;
}

// Nav links and sign-out button follow the access state (elements are cloned for the menu, so match all).
function setRoles(acc) {
  document.querySelectorAll('[data-role="member"]').forEach((e) => { e.hidden = acc.state !== 'ok'; });
  document.querySelectorAll('[data-role="admin"]').forEach((e) => { e.hidden = !acc.admin; });
  document.querySelectorAll('[data-sign-out]').forEach((e) => { e.hidden = acc.state === 'signed-out' || DEMO; });
  if (DEMO) document.querySelectorAll('[data-route="upload"]').forEach((e) => { e.hidden = true; }); // uploads need an account
  if (REVIEW) document.querySelectorAll('[data-route="chat"], [data-route="games"], [data-route="near"]').forEach((e) => { e.hidden = true; });
}

// ---- live service: one hub socket, opened once the first screen is up and the browser is idle
let liveWanted = false;
let liveUid;
function startLive() {
  if (REVIEW || liveWanted) return;
  liveWanted = true;
  const connect = () => { if (liveWanted) hub.connect(); };
  if (window.requestIdleCallback) window.requestIdleCallback(connect, { timeout: 4000 });
  else setTimeout(connect, 1500);
}
function stopLive() {
  liveWanted = false;
  hub.disconnect();
  closeToast();
}

function showPill(name, n) {
  document.querySelectorAll(`[data-${name}]`).forEach((pill) => {
    pill.hidden = n === 0;
    pill.querySelector(`[data-${name}-n]`).textContent = n;
  });
}

function showLive() {
  // Without the live service the two pages have nothing to show, so their links go away.
  const off = hub.state.status === 'unavailable';
  if (off || hub.state.me) document.querySelectorAll('[data-route="chat"], [data-route="games"]').forEach((link) => { link.hidden = off; });
  showPill('unread', hub.unread());
  showPill('invites', hub.state.invites.length);
  const me = hub.state.status === 'unavailable' ? null : hub.state.me;
  document.querySelectorAll('[data-coins]').forEach((badge) => {
    badge.hidden = !me;
    badge.textContent = me ? `${me.coins ?? 0} coins` : '';
  });
}

let toast = null;
function closeToast() {
  toast?.remove();
  toast = null;
}
// Called from the tap itself, or the browser refuses full screen.
function joinInvite() {
  enterFullscreen();
  closeToast();
}
function showInvite({ table }) {
  const hash = `#/games/${encodeURIComponent(table.id)}`;
  if (location.hash === hash) return;
  closeToast();
  const who = table.from ? playerName(table.from) : 'Someone';
  toast = el('div', { class: 'toast', role: 'status' },
    el('span', { text: `${who} invited you to a game.` }),
    el('a', { class: 'btn btn-primary', href: hash, onclick: joinInvite }, 'Join'),
    el('button', { type: 'button', class: 'btn btn-quiet', onclick: closeToast }, 'Dismiss'));
  document.body.append(toast);
}

// A voice invite: to the common room, or to a game's voice room.
function joinVoiceInvite(table) {
  closeToast();
  if (!table) {
    joinLounge();
    return;
  }
  sessionStorage.setItem('smriti.voiceJoin', table.id);
  location.hash = '#/games/' + table.id;
  window.dispatchEvent(new CustomEvent('smriti:voice-join', { detail: table.id }));
}
function showVoiceInvite({ from, table }) {
  closeToast();
  const who = from ? playerName(from) : 'Someone';
  toast = el('div', { class: 'toast', role: 'status' },
    el('span', { text: `${who} invited you to ${table ? 'game voice' : 'voice'}.` }),
    el('button', { type: 'button', class: 'btn btn-primary', onclick: () => joinVoiceInvite(table) }, 'Join'),
    el('button', { type: 'button', class: 'btn btn-quiet', onclick: closeToast }, 'Dismiss'));
  document.body.append(toast);
}

function initLive() {
  if (REVIEW) hub.disable();
  hub.on('voice.invite', showVoiceInvite);
  for (const type of ['status', 'hello', 'chat', 'chat.del', 'coins', 'tables', 'invite', 'invite.clear', 'unread']) hub.on(type, showLive);
  hub.on('invite', showInvite);
}

// Game sounds are lowered while somebody talks in the voice room. The sound code is fetched only then.
let ducked = false;
function initLounge() {
  mountLoungeBar();
  mountMusicDock();
  lounge.onChange(() => {
    const talking = lounge.joined && lounge.voice.speaking.size > 0;
    if (talking === ducked) return;
    ducked = talking;
    import('./games/fx.js').then((fx) => fx.duck?.(ducked)).catch(() => {});
  });
}

function showGate(acc) {
  const back = () => { access = null; route(); };
  const out = el('button', { type: 'button', class: 'btn', onclick: () => signOut() }, 'Sign out');
  if (acc.state === 'signed-out') {
    current?.inst?.unmount?.();
    current = null;
    renderLanding(view, { onSignIn: signIn });
    document.title = `${SITE} – private photo archive for a school batch`;
    $('#topbar-title').textContent = SITE;
    setNav('');
  } else if (acc.state === 'pending') {
    renderScreen('Waiting for approval',
      el('p', { class: 'muted', text: 'Your account is registered. An admin still needs to approve it before you can see the gallery. Check again later.' }),
      el('div', { class: 'rv-actions' }, el('button', { type: 'button', class: 'btn btn-primary', onclick: back }, 'Check again'), out));
  } else if (acc.state === 'blocked') {
    renderScreen('Access is blocked',
      el('p', { class: 'muted', text: 'This account cannot see the gallery. Ask an admin if you think this is a mistake.' }),
      el('div', { class: 'rv-actions' }, out));
  } else if (acc.state === 'invalid') {
    renderScreen('This account cannot sign in',
      el('p', { class: 'muted', text: 'Only rkmv<registration number>@gmail.com accounts on the class roster, and invited emails, can sign in. Sign out and use the right account.' }),
      el('div', { class: 'rv-actions' }, out));
  } else {
    renderScreen('Could not check your access',
      el('p', { class: 'muted', text: 'The sign-in check failed. Check your connection and try again.' }),
      el('div', { class: 'rv-actions' }, el('button', { type: 'button', class: 'btn btn-primary', onclick: back }, 'Try again'), out));
  }
}

// Shown while the first access check is in flight (page load, or right after sign-in), so the old screen never lingers.
function showChecking() {
  document.body.classList.remove('is-landing');
  current?.inst?.unmount?.();
  current = null;
  view.replaceChildren(el('div', { class: 'checking', role: 'status' }, el('span', { class: 'spinner', 'aria-hidden': 'true' }), el('p', { text: 'Checking your access…' })));
  setNav('');
}

// #/help is public: it needs no sign-in and loads no gallery data, so it is handled before any access check.
// '#view' is the skip link, which must not leave the page and wipe it.
const onHelp = () => parse().parts[0] === 'help' || (current?.name === 'help' && location.hash === '#view');
async function showHelp() {
  closeMenu();
  if (lightbox.isOpen()) lightbox.close();
  fromBase = false;
  stopLive();
  document.body.classList.add('is-landing', 'is-help');
  if (current?.name === 'help') return; // a later sign-in event must not wipe what was typed
  current?.inst?.unmount?.();
  current = null;
  let mod;
  try { mod = await import('./views/help.js'); } catch {
    if (onHelp()) renderScreen('Could not load help',
      el('p', { text: 'Check the internet and reload this page.' }),
      el('p', {}, el('a', { class: 'btn btn-primary', href: 'tel:112' }, 'Call 112')));
    return;
  }
  if (onHelp() && current?.name !== 'help') mountView('help', mod);
}

async function route() {
  if (onHelp()) { await showHelp(); return; }
  document.body.classList.remove('is-help');
  if (current?.name === 'help') { current.inst.unmount(); current = null; }
  if (!access && !REVIEW) showChecking();
  const acc = await checkAccess();
  if (onHelp()) return; // the address changed while waiting
  setRoles(acc);
  document.body.classList.toggle('is-landing', acc.state === 'signed-out'); // landing hides the nav: nothing to open yet
  if (acc.state !== 'ok') { stopLive(); showGate(acc); return; }
  try { await load(); } catch (e) { if (!onHelp()) showError(e); return; }
  if (onHelp()) return;
  const { parts, query } = parse();
  Object.assign(ctx, { parts, query });
  // Plain #/ is the Home feed; #/all and any filtered #/?... open the dated grid.
  let name = parts[0] || ([...query.keys()].some((k) => k !== 'seed') ? 'gallery' : 'discover');
  if (name === 'all') name = 'gallery';
  closeMenu();

  if (name === 'photo') {
    if (!current) { mountView('discover'); current.hash = '#/'; }
    else if (!lightbox.isOpen()) fromBase = true;
    lightbox.open(parts[1], ctx);
    startLive();
    return;
  }
  const wasOpen = lightbox.isOpen();
  if (wasOpen) lightbox.close();
  fromBase = false;
  const key = name in views || name in lazyViews ? name : 'discover';
  if (key === 'admin' && !acc.admin) { renderScreen('Admins only', el('p', { class: 'muted', text: 'Only admins can open this page.' })); return; }
  if (current && current.name === key && current.hash === location.hash) {
    // Back from the lightbox to the same base view: nothing to remount.
    document.title = `${current.inst.title || key} - ${SITE}`;
    setNav(key);
    current.inst.resume?.();
    return;
  }
  if (current && current.name === key && key === 'gallery' && current.inst.update) {
    current.hash = location.hash;
    current.inst.update(query);
    document.title = `Gallery - ${SITE}`;
    return;
  }
  let mod;
  try { mod = views[key] || await lazyViews[key](); } catch (e) { showError(e); return; }
  if (onHelp()) return;
  mountView(key, mod);
  startLive();
}

// ---- open-question count
function showCount() {
  const n = store.questions.length;
  document.querySelectorAll('[data-count]').forEach((c) => {
    c.hidden = n === 0;
    c.querySelector('[data-count-n]').textContent = n;
  });
}

// ---- theme
const THEMES = ['system', 'light', 'dark'];
function applyTheme(t) {
  const root = document.documentElement;
  if (t === 'light' || t === 'dark') root.dataset.theme = t; else delete root.dataset.theme;
  document.querySelectorAll('[data-theme-label]').forEach((s) => { s.textContent = t.charAt(0).toUpperCase() + t.slice(1); });
  window.dispatchEvent(new Event('themechange'));
}
let theme = THEMES.includes(ls.get('rkmv.theme')) ? ls.get('rkmv.theme') : 'system';

// ---- mobile menu
const menu = $('#menu'), menuBtn = $('#menu-btn');
function openMenu() { menu.hidden = false; menuBtn.setAttribute('aria-expanded', 'true'); menu.querySelector('a')?.focus(); }
function closeMenu() { if (menu.hidden) return; menu.hidden = true; menuBtn.setAttribute('aria-expanded', 'false'); }

function init() {
  $('#menu-nav').replaceChildren(...[...$('#nav').children].map((c) => c.cloneNode(true)));
  $('#menu-foot').replaceChildren(...[...$('#side-foot').children].map((c) => c.cloneNode(true)));
  // Sticky month titles sit under the real header, whatever height it has at this width.
  const side = $('.side');
  if (side) new ResizeObserver(() => document.documentElement.style.setProperty('--header-h', side.offsetHeight + 'px')).observe(side);
  menuBtn.addEventListener('click', () => (menu.hidden ? openMenu() : closeMenu()));
  $('#menu-close').addEventListener('click', () => { closeMenu(); menuBtn.focus(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { closeMenu(); menuBtn.focus(); } });
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-sign-out]')) { signOut(); return; }
    if (!e.target.closest('[data-theme-toggle]')) return;
    theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
    ls.set('rkmv.theme', theme);
    applyTheme(theme);
  });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => window.dispatchEvent(new Event('themechange')));
  applyTheme(theme);
  onChange(showCount);
  initLive();
  initLounge();
  window.addEventListener('hashchange', route);
  if (DEMO) document.body.prepend(el('p', { class: 'muted small', role: 'note', style: { margin: '0', padding: '.5rem 1rem', textAlign: 'center', background: 'var(--surface-2, #eee)' } }, 'Demo with fabricated data. Faces are AI-generated (SFHQ, CC0) and nobody is real. Answers are not saved. ',
    el('a', { href: 'https://github.com/codewithpom/smriti', rel: 'noopener' }, 'Source code')));
  if (REVIEW) { route().then(showCount); return; }
  if (onHelp()) route(); // do not wait for Firebase
  // Fires once on load and again on every sign-in or sign-out.
  onUser((user) => {
    if (user?.uid !== liveUid) stopLive(); // the socket belongs to one account
    liveUid = user?.uid;
    access = null;
    route().then(showCount);
  });
}
init();
