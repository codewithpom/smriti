// Route-driven overlay (#/photo/<id>) rendered above whichever view is mounted underneath.
import { el, label, imgUrl, cssUrl, avatar, postJSON, SAVE_FAIL, icon, ICON } from '../util.js';
import { API, DEMO } from '../config.js';
import { getToken } from '../auth.js';
import { link } from '../filters.js';
import { loadDiary } from '../store.js';
import { entryFor } from '../diary.js';

let root = null, ui = null, ctx = null, cur = null, order = [], pos = 0, ro = null, prevFocus = null;
let showFaces = false, infoOpen = false, idleTimer = null;
let selFace = null; // person id of the face picked by tap, search or locate
let bodyOverflow = '', shellInert = false;

export const isOpen = () => !!root;

export function open(id, c) {
  ctx = c;
  const initialOpen = !root;
  if (initialOpen) build();
  show(id);
  if (initialOpen && root) ui.close.focus({ preventScroll: true });
}

export function close() {
  if (!root) return;
  document.removeEventListener('keydown', onKey);
  clearTimeout(idleTimer);
  ro.disconnect();
  root.remove();
  root = ui = cur = null;
  document.body.style.overflow = bodyOverflow;
  const shell = document.querySelector('.shell');
  if (shell) shell.inert = shellInert;
  if (prevFocus?.isConnected) prevFocus.focus?.({ preventScroll: true });
  prevFocus = null;
  infoOpen = false;
  gestures.clear();
  selFace = null;
}

function control(name, drawing, action, extra = {}) {
  return el('button', { type: 'button', class: 'btn lb-control', 'aria-label': name,
    title: name, onclick: action, ...extra }, icon(drawing));
}

function build() {
  prevFocus = document.activeElement;
  bodyOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  ui = {};
  ui.frame = el('div', { class: 'lb-frame' });
  ui.prev = control('Previous photo', ICON.left, () => step(-1), { class: 'btn lb-control lb-arrow lb-prev' });
  ui.next = control('Next photo', ICON.right, () => step(1), { class: 'btn lb-control lb-arrow lb-next' });
  ui.pill = el('a', { class: 'lb-pill', hidden: true });
  ui.stage = el('div', { class: 'lb-stage', onpointerdown: gDown, onpointermove: gMove, onpointerup: gUp,
    onpointercancel: gCancel }, ui.frame, ui.pill, ui.prev, ui.next);
  ui.stage.addEventListener('wheel', onWheel, { passive: false });
  ui.title = el('h1', { class: 'lb-title', tabindex: '-1' });
  ui.pos = el('span', { class: 'lb-position', role: 'status', 'aria-live': 'polite' });
  ui.close = control('Close photo', ICON.left, () => ctx.closeLightbox());
  ui.facesBtn = control('Show face outlines (F)', 'M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4', toggleFaces,
    { 'aria-pressed': 'false', 'aria-keyshortcuts': 'F' });
  ui.infoBtn = control('Photo information (I)', 'M8 7v5M8 4v.2M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1', () => toggleInfo(),
    { 'aria-expanded': 'false', 'aria-controls': 'lb-info', 'aria-keyshortcuts': 'I' });
  ui.zoomOut = control('Zoom out (-)', 'M3.5 8h9', () => zoomBy(1 / 1.6), { class: 'btn lb-control lb-zoom-btn', 'aria-keyshortcuts': '-' });
  ui.zoomIn = control('Zoom in (+)', 'M3.5 8h9M8 3.5v9', () => zoomBy(1.6), { class: 'btn lb-control lb-zoom-btn', 'aria-keyshortcuts': '+' });
  ui.zoomReset = control('Reset zoom (0)', 'M2.5 8a5.5 5.5 0 1 0 1.8-4.1M2.5 2.5v3h3', () => resetView(true), { class: 'btn lb-control', hidden: true, 'aria-keyshortcuts': '0' });
  ui.bar = el('header', { class: 'lb-toolbar' }, ui.close, ui.title, ui.pos, ui.zoomOut, ui.zoomIn, ui.zoomReset, ui.facesBtn, ui.infoBtn);
  ui.date = el('p');
  ui.by = el('p');
  ui.download = el('button', { type: 'button', class: 'btn', onclick: downloadOriginal, hidden: true }, 'Download original');
  ui.downloadStatus = el('p', { class: 'muted small', role: 'status' });
  ui.origin = el('div', { class: 'lb-origin' }, ui.by, ui.download, ui.downloadStatus);
  ui.scene = el('p');
  ui.event = el('p');
  ui.report = el('p', { class: 'muted small', hidden: true });
  ui.place = el('p');
  ui.alt = el('p', { class: 'lb-description' });
  ui.people = el('ul', { class: 'plain lb-people' });
  ui.unknown = el('p', { class: 'lb-unknown' });
  ui.tags = el('div', { class: 'chips' });
  ui.sel = el('select', { class: 'input', 'aria-label': 'Place' });
  ui.status = el('p', { class: 'muted small', role: 'status' });
  const fix = el('details', { class: 'lb-fix' },
    el('summary', { text: 'Where was this taken? Not right?' }),
    el('div', { class: 'lb-fix-body' }, ui.sel, el('button', { type: 'button', class: 'btn', onclick: saveScene }, 'Save'), ui.status));
  ui.find = el('input', { type: 'search', class: 'input lb-find', placeholder: 'Find someone in this photo', 'aria-label': 'Find a person in this photo',
    autocomplete: 'off', oninput: runFind, onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); ui.findList.querySelector('button')?.click(); } } });
  ui.findList = el('ul', { class: 'plain lb-find-list' });
  ui.findMsg = el('p', { class: 'muted small', role: 'status' });
  ui.peopleWrap = el('section', {}, el('h2', { text: 'People' }), ui.find, ui.findList, ui.findMsg, ui.people, ui.unknown);
  ui.tagsWrap = el('section', {}, el('h2', { text: 'Tags' }), ui.tags);
  ui.panel = el('aside', { class: 'lb-panel', id: 'lb-info', 'aria-label': 'Photo information', 'aria-hidden': 'true', inert: true },
    el('div', { class: 'lb-head' }, el('h2', { text: 'Info' }),
      control('Close photo information', ICON.close, () => toggleInfo(false))),
    ui.date, ui.origin, ui.event, ui.report, ui.scene, ui.place, ui.alt, ui.peopleWrap, ui.tagsWrap, fix);
  root = el('div', { class: 'lb gp-lightbox', role: 'dialog', 'aria-modal': 'true',
    'aria-label': 'Photo viewer', tabindex: '-1', onpointermove: activity, onpointerdown: activity,
    onfocusin: activity, onfocusout: activity }, ui.bar, ui.stage, ui.panel);
  document.body.append(root);
  const shell = document.querySelector('.shell');
  if (shell) { shellInert = shell.inert; shell.inert = true; }
  document.addEventListener('keydown', onKey);
  ro = new ResizeObserver(fit);
  ro.observe(ui.stage);
  activity();
}

function activity() {
  if (!root) return;
  root.classList.remove('lb-idle');
  clearTimeout(idleTimer);
  if (!matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  idleTimer = setTimeout(() => {
    const active = document.activeElement;
    if (root && !(root.contains(active) && active?.closest?.('button,a,select,input,summary')))
      root.classList.add('lb-idle');
  }, 3000);
}

function toggleInfo(value = !infoOpen) {
  infoOpen = value;
  if (!value && ui.panel.contains(document.activeElement)) ui.infoBtn.focus();
  ui.panel.inert = !value;
  ui.panel.setAttribute('aria-hidden', String(!value));
  ui.infoBtn.setAttribute('aria-expanded', String(value));
  root.classList.toggle('lb-info-open', value);
  if (value) loadOrigin();
  activity();
}

// ---- zoom and pan: pinch, drag, double-tap, wheel and keys. All of it moves .lb-frame, so the face boxes follow the photo.
const view = { s: 1, x: 0, y: 0 };
const MAX_ZOOM = 6;
const gestures = new Map(); // pointerId -> {x, y}
let pinch = null, tap = null, lastTap = null, swipe = null, panning = false;
const coarse = () => matchMedia('(pointer: coarse)').matches;

function clampView() {
  if (!ui) return;
  const stage = ui.stage.getBoundingClientRect();
  const fw = ui.frame.offsetWidth * view.s, fh = ui.frame.offsetHeight * view.s;
  const mx = Math.max(0, (fw - stage.width) / 2), my = Math.max(0, (fh - stage.height) / 2);
  view.x = Math.max(-mx, Math.min(mx, view.x));
  view.y = Math.max(-my, Math.min(my, view.y));
  if (view.s <= 1) { view.s = 1; view.x = 0; view.y = 0; }
}
function applyView(animate = false) {
  if (!ui) return;
  clampView();
  ui.frame.classList.toggle('lb-anim', animate);
  ui.frame.style.transform = view.s === 1 ? '' : `translate(${view.x}px, ${view.y}px) scale(${view.s})`;
  ui.frame.style.setProperty('--zoom', view.s);
  root.classList.toggle('lb-zoomed', view.s > 1);
  ui.zoomReset.hidden = view.s <= 1;
  ui.zoomIn.disabled = view.s >= MAX_ZOOM;
  ui.zoomOut.disabled = view.s <= 1;
}
// Zoom to `next` keeping the point (cx, cy), given in client coordinates, where it is on screen.
function zoomAt(next, cx, cy, animate) {
  next = Math.max(1, Math.min(MAX_ZOOM, next));
  const r = ui.stage.getBoundingClientRect();
  const dx = cx - (r.left + r.width / 2), dy = cy - (r.top + r.height / 2);
  const k = next / view.s;
  view.x = dx - k * (dx - view.x);
  view.y = dy - k * (dy - view.y);
  view.s = next;
  applyView(animate);
}
function zoomBy(factor) {
  const r = ui.stage.getBoundingClientRect();
  zoomAt(view.s * factor, r.left + r.width / 2, r.top + r.height / 2, true);
}
function resetView(animate = false) { view.s = 1; view.x = 0; view.y = 0; if (ui) applyView(animate); }

function onWheel(e) {
  e.preventDefault();
  zoomAt(view.s * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0025)), e.clientX, e.clientY, false);
}

function gDown(e) {
  if (e.target.closest('.lb-arrow,.lb-pill')) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  gestures.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (gestures.size === 1) {
    tap = { x: e.clientX, y: e.clientY, t: Date.now(), moved: false };
    swipe = { x: e.clientX, y: e.clientY };
  } else {
    tap = null; swipe = null;
    if (gestures.size === 2) {
      const [a, b] = [...gestures.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
    }
  }
}
function gMove(e) {
  const g = gestures.get(e.pointerId);
  if (!g) return;
  const dx = e.clientX - g.x, dy = e.clientY - g.y;
  g.x = e.clientX; g.y = e.clientY;
  if (tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 8) tap.moved = true;
  if (gestures.size === 2 && pinch) {
    const [a, b] = [...gestures.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    if (!ui.stage.hasPointerCapture(e.pointerId)) for (const id of gestures.keys()) ui.stage.setPointerCapture(id);
    zoomAt(view.s * (d / pinch.d), (a.x + b.x) / 2, (a.y + b.y) / 2, false);
    pinch.d = d;
    view.x += dx / 2; view.y += dy / 2; // follow the midpoint while pinching
    applyView();
  } else if (gestures.size === 1 && view.s > 1 && tap?.moved) {
    if (!ui.stage.hasPointerCapture(e.pointerId)) ui.stage.setPointerCapture(e.pointerId);
    panning = true;
    view.x += dx; view.y += dy;
    applyView();
  }
}
function gUp(e) {
  const had = gestures.delete(e.pointerId);
  if (!had) return;
  if (gestures.size < 2) pinch = null;
  if (gestures.size) { tap = null; swipe = null; return; }
  const wasPanning = panning;
  panning = false;
  const t = tap, sw = swipe;
  tap = null; swipe = null;
  if (wasPanning) return;
  if (t && !t.moved && Date.now() - t.t < 350) {
    if (lastTap && Date.now() - lastTap.t < 320 && Math.hypot(lastTap.x - e.clientX, lastTap.y - e.clientY) < 32) {
      lastTap = null;
      if (!e.target.closest('.lb-arrow')) zoomAt(view.s > 1 ? 1 : 2.5, e.clientX, e.clientY, true);
    } else {
      lastTap = { x: e.clientX, y: e.clientY, t: Date.now() };
      if (!e.target.closest('.face') && selFace) selectFace(null); // tap on empty photo clears the selection
    }
    return;
  }
  // Swipes only change photo at 1x, so a pan never skips ahead.
  if (!sw || view.s > 1 || e.pointerType === 'mouse') return;
  const dx = e.clientX - sw.x, dy = e.clientY - sw.y;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
  else if (dy > 50 && dy > Math.abs(dx) * 1.5) ctx.closeLightbox();
}
function gCancel(e) {
  gestures.delete(e.pointerId);
  if (gestures.size < 2) pinch = null;
  if (!gestures.size) { tap = null; swipe = null; panning = false; }
}

// Date-only values are local calendar dates, never invented midnight timestamps.
function photoDate(value) {
  if (typeof value !== 'string') return 'No date';
  const parts = /^(\d{4})-(\d{2})-(\d{2})(?:$|T| )/.exec(value);
  if (!parts) return 'No date';
  const [, y, m, d] = parts.map(Number);
  const calendar = new Date(0);
  calendar.setFullYear(y, m - 1, d);
  if (calendar.getFullYear() !== y || calendar.getMonth() !== m - 1 || calendar.getDate() !== d) return 'No date';
  const hasTime = /[T ](?:[01]\d|2[0-3]):[0-5]\d/.test(value);
  if (value.length !== 10 && !hasTime) return 'No date';
  const date = hasTime ? new Date(value) : calendar;
  if (!Number.isFinite(date.getTime())) return 'No date';
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
    + (hasTime ? ' at ' + date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '');
}

// Admins also see the people hidden from members, whose faces the photo list leaves unnamed (store.readOthers).
const who = (id) => ctx.store.peopleById.get(id) || ctx.store.others.get(id);
function facesOf(p) {
  const mine = ctx.store.hiddenFaces.get(p.id);
  return mine ? p.faces.map((f) => (mine.has(f.i) ? { ...f, person: mine.get(f.i), status: 'high' } : f)) : p.faces;
}

function peopleInfo(p) {
  const entries = new Map();
  let unknown = 0;
  for (const face of facesOf(p)) {
    const named = face.status === 'high' || face.status === 'confirmed';
    const maybe = face.status === 'candidate';
    const person = (named || maybe) && who(face.person);
    if (!person) { unknown++; continue; }
    const prior = entries.get(person.id);
    if (!prior || named) entries.set(person.id, { person, maybe: !named });
  }
  const chips = [...entries.values()].map(({ person, maybe }) => {
    const image = avatar(person, 'avatar-sm');
    image.setAttribute('width', '32'); image.setAttribute('height', '32');
    const name = personName(person);
    const here = faceFor(person.id);
    return el('li', { class: 'lb-person-row' },
      el('a', { class: 'lb-person', href: '#/person/' + encodeURIComponent(person.id) },
        image, el('span', { text: (maybe ? 'Maybe: ' : '') + name })),
      here && el('button', { type: 'button', class: 'btn lb-locate', 'aria-label': `Show ${name} in the photo`, title: 'Show in photo',
        onclick: () => locate(person.id) }, icon('M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5')));
  });
  ui.people.replaceChildren(...chips);
  unknown += Math.max(0, (Number(p.n_faces) || 0) - p.faces.length);
  ui.unknown.textContent = unknown ? `${unknown} unrecognised face${unknown === 1 ? '' : 's'}` : '';
  ui.unknown.hidden = !unknown;
  ui.peopleWrap.hidden = !chips.length && !unknown;
}

function fit() {
  if (!cur || !ui) return;
  const a = (cur.w / cur.h) || (cur.tw / cur.th) || 1;
  const r = ui.stage.getBoundingClientRect();
  let w = r.width, h = w / a;
  if (h > r.height) { h = r.height; w = h * a; }
  ui.frame.style.width = w + 'px';
  ui.frame.style.height = h + 'px';
  applyView();
}

function personName(person) {
  return (person.name || (person.reg_no ? 'Reg ' + person.reg_no : person.id)) + (person.hidden ? ' (hidden from members)' : '');
}

// The face box for a person in the open photo (named faces first, then candidates), or null.
function faceFor(personId) {
  if (!cur) return null;
  const mine = facesOf(cur).filter((f) => f.bbox && f.person === personId && ['confirmed', 'high', 'candidate'].includes(f.status));
  return mine.find((f) => f.status !== 'candidate') || mine[0] || null;
}

function facesLayer(p) {
  const layer = el('div', { class: 'faces', hidden: !showFaces });
  for (const f of facesOf(p)) {
    if (!f.bbox) continue;
    const [x, y, w, h] = f.bbox;
    const named = f.status === 'confirmed' || f.status === 'high';
    if (!named && f.status !== 'candidate') continue;
    const style = { left: x * 100 + '%', top: y * 100 + '%', width: w * 100 + '%', height: h * 100 + '%' };
    const person = named && f.person ? who(f.person) : null;
    if (person) {
      const label = el('span', { class: 'face-label' + (y + h > 0.88 ? ' above' : '') + (x + w > 0.7 ? ' right' : ''), text: personName(person) });
      const box = el('a', { class: 'face', href: '#/person/' + encodeURIComponent(person.id), style, 'data-pid': person.id }, label);
      // Touch: the first tap names the face, a second tap on the same face opens the person.
      box.addEventListener('click', (e) => {
        if (!coarse() || selFace === person.id) return;
        e.preventDefault();
        selectFace(person.id);
      });
      layer.append(box);
    } else if (!named) {
      layer.append(el('div', { class: 'face face-cand', style, 'aria-hidden': 'true' }));
    }
  }
  return layer;
}

// One face is "selected" at a time: it is highlighted, the rest dim, and its name shows in a pill that cannot collide with other labels.
function selectFace(personId) {
  selFace = personId;
  const person = personId && who(personId);
  ui.faces.classList.toggle('has-sel', !!person);
  ui.faces.querySelectorAll('.face').forEach((n) => n.classList.toggle('is-sel', !!person && n.dataset.pid === personId));
  ui.pill.hidden = !person;
  if (person) {
    ui.pill.textContent = personName(person);
    ui.pill.href = '#/person/' + encodeURIComponent(person.id);
  }
}

// Show a person's face: outlines on, face selected, and zoomed to fill about a third of the visible photo area.
function locate(personId) {
  const face = faceFor(personId);
  if (!face || !ui) return false;
  if (!showFaces) toggleFaces();
  selectFace(personId);
  if (infoOpen && matchMedia('(max-width: 900px)').matches) toggleInfo(false); // the sheet would cover the face
  const [x, y, w, h] = face.bbox;
  const stage = ui.stage.getBoundingClientRect();
  const fw = ui.frame.offsetWidth, fh = ui.frame.offsetHeight;
  const next = Math.max(1.6, Math.min(5, (0.35 * Math.min(stage.width, stage.height)) / Math.max(w * fw, h * fh)));
  view.s = next;
  view.x = -(x + w / 2 - 0.5) * fw * next;
  view.y = -(y + h / 2 - 0.5) * fh * next;
  applyView(true);
  return true;
}

// "Find someone in this photo": searches only the people detected here, and says so when a real person is not.
function runFind() {
  const q = ui.find.value.trim().toLowerCase();
  ui.findList.replaceChildren();
  ui.findMsg.textContent = '';
  if (!q || !cur) return;
  const here = new Map();
  for (const f of facesOf(cur)) {
    const person = f.bbox && f.person && ['confirmed', 'high', 'candidate'].includes(f.status) && who(f.person);
    if (person) here.set(person.id, person);
  }
  const hit = (person) => personName(person).toLowerCase().includes(q) || String(person.reg_no || '').includes(q);
  const found = [...here.values()].filter(hit).sort((a, b) => personName(a).localeCompare(personName(b)));
  ui.findList.replaceChildren(...found.map((person) => {
    const image = avatar(person, 'avatar-sm');
    image.setAttribute('width', '32'); image.setAttribute('height', '32');
    return el('li', {}, el('button', { type: 'button', class: 'btn lb-find-hit', onclick: () => locate(person.id) }, image, el('span', { text: personName(person) })));
  }));
  if (found.length) { ui.findMsg.textContent = ''; return; }
  const elsewhere = [...ctx.store.people, ...ctx.store.others.values()].find(hit);
  ui.findMsg.textContent = elsewhere
    ? `${personName(elsewhere)} is not recognised in this photo.`
    : 'No one by that name in this photo.';
}

function show(id) {
  const store = ctx.store;
  const p = store.byId.get(id);
  if (!p) { location.replace(ctx.base()); return; }
  order = store.list;
  pos = order.findIndex((x) => x.id === id);
  if (pos < 0) { order = store.photos; pos = order.indexOf(p); }
  cur = p;
  document.title = `${label(p.scene) || 'Photo'} photo - RKMV Gallery`;

  ui.faces = facesLayer(p);
  ui.frame.style.backgroundColor = p.color;
  ui.frame.style.backgroundImage = cssUrl(p.thumb);
  const image = el('img', { src: imgUrl(p.web), alt: p.alt || '', loading: 'eager', decoding: 'async',
    width: p.w || p.tw || 1, height: p.h || p.th || 1 });
  image.addEventListener('load', () => image.classList.add('lb-loaded'), { once: true });
  if (image.complete) image.classList.add('lb-loaded');
  resetView();
  selFace = null;
  ui.pill.hidden = true;
  ui.frame.replaceChildren(image, ui.faces);
  fit();

  ui.pos.textContent = `${pos + 1} of ${order.length}`;
  const date = photoDate(p.date);
  ui.title.textContent = date;
  ui.date.replaceChildren(p.date && date !== 'No date' ? el('a', { href: link({ date: [p.date] }), text: date })
    : p.shared ? `Date not known. Shared ${photoDate(p.shared)}.` : 'No date');
  ui.scene.replaceChildren(p.scene ? el('a', { href: link({ scene: [p.scene] }), text: label(p.scene) }) : '');
  ui.scene.hidden = !p.scene;
  ui.event.replaceChildren(...(p.event?.name ? ['Event: ', el('a', { href: link({ event: [p.event.id] }), text: p.event.name })] : []));
  ui.event.hidden = !p.event?.name;
  showReport(p);
  ui.place.textContent = typeof p.place === 'string' ? p.place : '';
  ui.place.hidden = !ui.place.textContent;
  ui.originFor = null;
  ui.by.hidden = ui.download.hidden = true;
  ui.download.disabled = false;
  ui.downloadStatus.textContent = '';
  if (infoOpen) loadOrigin();
  ui.alt.textContent = p.alt || '';
  ui.alt.hidden = !p.alt;
  ui.facesBtn.setAttribute('aria-pressed', String(showFaces));
  ui.find.value = '';
  peopleInfo(p);
  runFind();

  const tags = [...new Set([...p.activity, ...p.objects, ...p.mood])];
  ui.tags.replaceChildren(...tags.map((t) => el('a', { class: 'chip', href: link({ tag: [t] }), text: label(t) })));
  ui.tagsWrap.hidden = tags.length === 0;

  ui.sel.replaceChildren(...store.sceneIds.map((s) => el('option', { value: s, text: label(s), selected: s === p.scene })));
  ui.status.textContent = '';

  ui.prev.disabled = pos <= 0;
  ui.next.disabled = pos >= order.length - 1;
  for (const j of [pos - 1, pos + 1]) if (order[j]) new Image().src = imgUrl(order[j].web);

  // Keep keyboard navigation in place unless its control became disabled or was replaced.
  if (!root.contains(document.activeElement) || document.activeElement.disabled) ui.title.focus({ preventScroll: true });
  activity();
}

// ---- who added the photo, and its original. Signed in only: like store.js, the review server and the demo send nothing.
const signedIn = async () => (location.hostname === '127.0.0.1' || DEMO ? null : getToken());

async function photoRequest(p, query = '') {
  const token = await signedIn();
  if (!token) return null;
  const r = await fetch(`${API}/photo/${encodeURIComponent(p.id)}${query}`, {
    cache: 'no-store', headers: { authorization: `Bearer ${token}` },
  });
  if (!r.ok) throw new Error(`photo: ${r.status}`);
  return r;
}

// Asked for only while the info panel is open, once per shown photo.
// What the school's report says about this photo's event.
function showReport(p) {
  const { report } = ui;
  report.hidden = true;
  report.dataset.photo = p.id;
  if (p.event?.id) loadDiary().then((rows) => {
    const text = entryFor(rows, p.event.id)?.text;
    if (!text || report.dataset.photo !== p.id) return; // another photo was opened meanwhile
    report.textContent = `From the school's report: ${text}`;
    report.hidden = false;
  });
}

async function loadOrigin() {
  const p = cur, mine = ui;
  if (!p || mine.originFor === p) return;
  mine.originFor = p;
  const stale = () => ui !== mine || cur !== p || mine.originFor !== p;
  try {
    const r = await photoRequest(p);
    const info = r && await r.json();
    if (stale() || !info?.ok) return;
    const person = info.uploader?.pid && ctx.store.peopleById.get(info.uploader.pid);
    const name = person ? personName(person) : info.uploader?.label;
    mine.by.textContent = info.source === 'facebook' ? 'From Facebook' : name ? `Uploaded by ${name}` : '';
    mine.by.hidden = !mine.by.textContent;
    mine.download.hidden = info.original !== true;
  } catch {
    if (!stale()) mine.originFor = null; // opening the panel again retries
  }
}

async function downloadOriginal() {
  const p = cur, mine = ui;
  const stale = () => ui !== mine || cur !== p;
  mine.download.disabled = true;
  mine.downloadStatus.textContent = 'Getting the picture…';
  try {
    const r = await photoRequest(p, '?download=1');
    if (!r) throw new Error('signed_out');
    const blob = await r.blob();
    if (stale()) return;
    const ext = { 'image/png': 'png', 'image/webp': 'webp' }[blob.type] || 'jpg';
    const day = /^\d{4}-\d{2}-\d{2}/.exec(p.date || '')?.[0];
    const url = URL.createObjectURL(blob);
    const a = el('a', { href: url, download: `rkmv-photo-${day ? day + '-' : ''}${p.id}.${ext}`, hidden: true });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    mine.downloadStatus.textContent = '';
  } catch {
    if (!stale()) mine.downloadStatus.textContent = 'The download did not work. Try again.';
  }
  if (!stale()) mine.download.disabled = false;
}

function step(d) {
  const n = order[pos + d];
  if (n) ctx.go('#/photo/' + encodeURIComponent(n.id), true);
}

function toggleFaces() {
  showFaces = !showFaces;
  ui.faces.hidden = !showFaces;
  ui.facesBtn.setAttribute('aria-pressed', String(showFaces));
  if (!showFaces) selectFace(null);
}

async function saveScene() {
  const p = cur;
  ui.status.textContent = 'Saving...';
  const r = await postJSON('/answer', { qid: 's' + p.id, type: 'scene', scene: ui.sel.value });
  if (cur !== p || !ui) return;
  ui.status.textContent = r.ok ? 'Saved. It will show after the next update.' : SAVE_FAIL;
}

function onKey(e) {
  activity();
  if (e.key === 'Escape') { e.preventDefault(); if (selFace) selectFace(null); else if (infoOpen) toggleInfo(false); else ctx.closeLightbox(); return; }
  if (e.key === 'Tab') { trap(e); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.closest && e.target.closest('select,input,textarea')) return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
  else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomBy(1.4); }
  else if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomBy(1 / 1.4); }
  else if (e.key === '0') { e.preventDefault(); resetView(true); }
  else if (!e.repeat && (e.key === 'f' || e.key === 'F')) { e.preventDefault(); toggleFaces(); }
  else if (!e.repeat && (e.key === 'i' || e.key === 'I')) { e.preventDefault(); toggleInfo(); }
}

function trap(e) {
  const f = [...root.querySelectorAll('a[href],button:not([disabled]),select,input,summary,[tabindex]:not([tabindex="-1"])')]
    .filter((n) => n.offsetParent !== null && !n.closest('[inert],[hidden]'));
  if (!f.length) return;
  const first = f[0], last = f[f.length - 1];
  const a = document.activeElement;
  if (!f.includes(a)) { e.preventDefault(); first.focus(); }
  else if (e.shiftKey && a === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && a === last) { e.preventDefault(); first.focus(); }
}
