// What makes a table feel like a phone app: full screen, a screen that stays awake and bottom sheets.
import { el } from '../util.js';

const SWIPE_CLOSE_PX = 60;

// ---- full screen (the whole document, so toasts and sheets stay visible)

const page = document.documentElement;
const request = page.requestFullscreen || page.webkitRequestFullscreen;
const exit = document.exitFullscreen || document.webkitExitFullscreen;
const fullscreenNode = () => document.fullscreenElement || document.webkitFullscreenElement || null;

export const canFullscreen = !!request && !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);

// A browser that says no is ignored: the game works the same in a window.
function quietly(call) {
  try {
    call()?.catch(() => {});
  } catch { /* refused */ }
}

// Call from inside a tap, or the browser refuses.
export function enterFullscreen() {
  if (canFullscreen && !fullscreenNode()) quietly(() => request.call(page, { navigationUI: 'hide' }));
}

export function leaveFullscreen() {
  if (fullscreenNode()) quietly(() => exit.call(document));
}

export function toggleFullscreen() {
  if (fullscreenNode()) leaveFullscreen();
  else enterFullscreen();
}

// Calls fn(true or false) now and on every change.
export function onFullscreen(fn) {
  const changed = () => fn(!!fullscreenNode());
  const events = ['fullscreenchange', 'webkitfullscreenchange'];
  for (const type of events) document.addEventListener(type, changed);
  changed();
  return () => {
    for (const type of events) document.removeEventListener(type, changed);
  };
}

// ---- wake lock

let awakeWanted = false;
let lock = null;
let asking = false;

async function acquire() {
  if (!awakeWanted || lock || asking || document.hidden || !navigator.wakeLock) return;
  asking = true;
  try {
    const granted = await navigator.wakeLock.request('screen');
    if (awakeWanted) {
      lock = granted;
      granted.addEventListener('release', () => {
        if (lock === granted) lock = null;
      });
    } else {
      await granted.release();
    }
  } catch {
    // Low battery and power saving refuse it.
  } finally {
    asking = false;
  }
}

export function keepAwake(wanted) {
  awakeWanted = !!wanted;
  if (awakeWanted) {
    acquire();
  } else if (lock) {
    lock.release().catch(() => {});
    lock = null;
  }
}

// The browser drops the lock when the page is hidden.
document.addEventListener('visibilitychange', acquire);

// ---- bottom sheets

const openSheets = new Set();
let sheetCount = 0;

export function openSheet({ title, content, onClose }) {
  const opener = document.activeElement;
  sheetCount += 1;
  const titleId = `gm-sheet-title-${sheetCount}`;
  const closeButton = el('button', { type: 'button', class: 'lb-icon', 'aria-label': 'Close' }, '✕');
  const head = el('div', { class: 'gm-sheet-head' },
    el('span', { class: 'gm-sheet-handle', 'aria-hidden': 'true' }),
    el('h2', { id: titleId, text: title }),
    closeButton);
  const node = el('dialog', { class: 'games lb gm-sheet', 'aria-labelledby': titleId, 'aria-modal': 'true' },
    el('div', { class: 'gm-sheet-panel' }, head, el('div', { class: 'gm-sheet-body' }, content)));

  function close() {
    if (!openSheets.has(sheet)) return;
    openSheets.delete(sheet);
    node.close();
    node.remove();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    onClose?.();
  }
  const sheet = { close, node };

  closeButton.addEventListener('click', close);
  // Escape
  node.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  // A tap on the backdrop lands on the dialog itself; everything inside is covered by the panel.
  node.addEventListener('click', (event) => {
    if (event.target === node) close();
  });

  let from = null;
  const drag = (event) => Math.max(0, event.clientY - from);
  head.addEventListener('pointerdown', (event) => {
    if (closeButton.contains(event.target)) return;
    from = event.clientY;
    head.setPointerCapture(event.pointerId);
  });
  head.addEventListener('pointermove', (event) => {
    if (from !== null) node.style.transform = `translateY(${drag(event)}px)`;
  });
  const drop = (event) => {
    if (from === null) return;
    const far = event.type === 'pointerup' && drag(event) > SWIPE_CLOSE_PX;
    from = null;
    node.style.transform = '';
    if (far) close();
  };
  head.addEventListener('pointerup', drop);
  head.addEventListener('pointercancel', drop);

  document.body.append(node);
  openSheets.add(sheet);
  node.showModal();
  return sheet;
}

export function closeSheets() {
  for (const sheet of [...openSheets].reverse()) sheet.close();
}
