// The search field with suggestions: an ARIA combobox with a listbox popup.
import { el } from './util.js';

const TYPES = { person: 'Person', event: 'Event', place: 'Place' };
const LIMIT = 6;

// The suggestion text with the typed letters wrapped in <mark>. Built from text nodes only.
function highlight(text, query) {
  const typed = query.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [];
  const parts = [];
  let at = 0;
  for (const { 0: word, index } of text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
    const lower = word.toLowerCase();
    let length = 0;
    for (const t of typed) {
      let shared = 0;
      while (shared < t.length && t[shared] === lower[shared]) shared += 1;
      // A misspelt word still marks the part that agrees, once it is long enough to mean something.
      if (shared === t.length || shared >= 3) length = Math.max(length, shared);
    }
    if (!length) continue;
    parts.push(text.slice(at, index), el('mark', { text: word.slice(0, length) }));
    at = index + length;
  }
  parts.push(text.slice(at));
  return parts;
}

export function createSearchBox({ value, suggest, onInput, onPick }) {
  let items = [], active = -1;
  const input = el('input', {
    type: 'search', class: 'input', placeholder: 'Search the archive', 'aria-label': 'Search photos',
    role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': 'search-options',
    autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search', value,
  });
  // Keeping the pointer from moving focus stops the list closing before the click lands.
  const list = el('ul', { class: 'plain search-list', id: 'search-options', role: 'listbox', 'aria-label': 'Suggestions', hidden: true,
    onpointerdown: (e) => e.preventDefault(), onmousedown: (e) => e.preventDefault() });

  function setActive(i) {
    active = i;
    [...list.children].forEach((option, n) => option.setAttribute('aria-selected', String(n === i)));
    if (i < 0) { input.removeAttribute('aria-activedescendant'); return; }
    input.setAttribute('aria-activedescendant', list.children[i].id);
    list.children[i].scrollIntoView({ block: 'nearest' });
  }
  function close() {
    setActive(-1);
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
  }
  function open() {
    items = input.value.trim() ? suggest(input.value, LIMIT) : [];
    if (!items.length) { close(); return; }
    list.replaceChildren(...items.map((s, i) => el('li', {
      class: 'search-option', role: 'option', id: `search-option-${i}`, 'aria-selected': 'false', onclick: () => pick(i),
    },
    el('span', { class: 'search-type', text: TYPES[s.type] || s.type }),
    el('span', { class: 'search-text' }, highlight(s.text, input.value)),
    el('span', { class: 'search-count muted num' }, s.count, el('span', { class: 'sr-only', text: s.count === 1 ? ' photo' : ' photos' })))));
    active = -1;
    input.removeAttribute('aria-activedescendant');
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }
  function pick(i) {
    const chosen = items[i];
    close();
    input.value = '';
    onPick(chosen);
  }

  input.addEventListener('input', () => { open(); onInput(input.value); });
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    const shown = !list.hidden;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const down = e.key === 'ArrowDown';
      if (!shown) open();
      if (list.hidden) return;
      const last = items.length - 1;
      setActive(down ? (active >= last ? 0 : active + 1) : (active <= 0 ? last : active - 1));
    } else if ((e.key === 'Home' || e.key === 'End') && shown && active >= 0) {
      e.preventDefault();
      setActive(e.key === 'Home' ? 0 : items.length - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (shown && active >= 0) { pick(active); return; }
      close();
      // Puts the phone keyboard away so the results can be seen.
      if (matchMedia('(pointer: coarse)').matches) input.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (shown) close();
      else if (input.value) { input.value = ''; onInput(''); }
    }
  });

  return { node: el('div', { class: 'search' }, input, list), input, close };
}
