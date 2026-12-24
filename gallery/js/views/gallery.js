import { el, label, plural, debounce, fmtDate } from '../util.js';
import { fromQuery, hashFor, isActive, makePredicate, empty, KEYS } from '../filters.js';
import { renderGrid } from '../grid.js';
import { peopleStrip } from '../people-strip.js';
import { buildIndex, search, suggest } from '../search.js';
import { createMeaning, decodeVectors, scores } from '../meaning.js';
import { createSearchBox } from '../search-box.js';
import { loadVectors, REVIEW } from '../store.js';
import { getToken } from '../auth.js';
import { API } from '../config.js';

const TAGS_SHOWN = 12;
const EVENTS_SHOWN = 8;
const RENDER_MS = 90; // short enough to feel immediate, long enough not to redraw the grid between two quick keys
const MEANING_MS = 300;

const meaning = createMeaning({ api: API, getToken });
let indexed = null; // {photos, people, index}: built once per loaded data set
let decodedFor = null; // {file, decoded}

function searchIndex(store) {
  if (indexed?.photos !== store.photos || indexed.people !== store.peopleById) {
    indexed = { photos: store.photos, people: store.peopleById, index: buildIndex(store.photos, { peopleById: store.peopleById }) };
  }
  return indexed.index;
}

// Map(photo id -> similarity), or null whenever search by meaning cannot help.
async function meaningScores(words) {
  if (REVIEW || (words.match(/\p{L}/gu) || []).length < 3) return null;
  try {
    const file = await loadVectors();
    if (decodedFor?.file !== file) decodedFor = { file, decoded: decodeVectors(file) };
    if (!decodedFor.decoded) return null;
    const vector = await meaning.lookup(words);
    return vector && scores(decodedFor.decoded, vector);
  } catch {
    return null; // the word results stay
  }
}

function reasonFor(why) {
  if (!why) return '';
  if (why.type === 'person') return why.text;
  if (why.type === 'event') return `Event: ${why.text}`;
  if (why.type === 'place') return `Place: ${label(why.text)}`;
  if (why.type === 'date') return why.text;
  if (why.type === 'tag') return `Tag: ${label(why.text)}`;
  if (why.type === 'text') return `Text: ${why.text}`;
  return why.type === 'meaning' ? 'Looks related' : 'In the description';
}

function eventsIn(photos) {
  const events = new Map();
  for (const p of photos) {
    if (!p.event?.id || !p.event.name) continue;
    const e = events.get(p.event.id) || { id: p.event.id, name: p.event.name, n: 0 };
    e.n++;
    events.set(e.id, e);
  }
  return events;
}

export function mount(root, ctx) {
  const { store } = ctx;
  let state = fromQuery(ctx.query);
  let grid = null, showAllTags = false, showAllEvents = false, filtersOpen = false;
  let found = null; // {words, scores} from search by meaning
  let asked = 0; // only the answer to the latest question is used
  let shown = ''; // what the grid holds, so a refinement that changes nothing does not redraw it
  const toggles = []; // {b, group, value}

  const count = el('p', { class: 'muted num', 'aria-live': 'polite' });
  const host = el('div');
  const note = el('p', { class: 'search-note', 'aria-live': 'polite', hidden: true });
  let waiting = false; // something changed under an open photo; shown when it closes
  const photoOpen = () => location.hash.startsWith('#/photo/');
  const onWords = debounce(() => {
    if (photoOpen()) { waiting = true; return; }
    commit(true);
  }, RENDER_MS);
  const onPause = debounce(async () => {
    const words = state.q.trim();
    const mine = ++asked;
    if (!words || state.exact || found?.words === words) return;
    // Misspelt and half-typed words carry little meaning, so the wording search worked out is asked about.
    const map = await meaningScores(search(searchIndex(store), words).wording || words);
    if (!map || mine !== asked || words !== state.q.trim()) return; // a late answer
    found = { words, scores: map };
    // The order must not change under an open photo.
    if (photoOpen()) waiting = true; else results();
  }, MEANING_MS);
  function cancelSearch() { onWords.cancel(); onPause.cancel(); asked++; }
  const box = createSearchBox({
    value: state.q,
    suggest: (q, limit) => suggest(searchIndex(store), q, limit),
    onInput: (q) => { asked++; state.q = q; state.exact = false; onWords(); onPause(); },
    onPick: ({ type, id }) => {
      cancelSearch();
      const key = type === 'place' ? 'scene' : type;
      if (!state[key].includes(id)) state[key].push(id);
      state.q = '';
      state.exact = false;
      commit();
    },
  });
  const clearBtn = el('button', { type: 'button', class: 'btn btn-quiet', onclick: clearAll }, 'Clear all');
  const badge = el('span', { class: 'pill', hidden: true });
  const groups = el('div', { class: 'fgroups', id: 'fgroups' });
  const toggleBtn = el('button', {
    type: 'button', class: 'btn filters-toggle', 'aria-expanded': 'false', 'aria-controls': 'fgroups',
    onclick: () => { filtersOpen = !filtersOpen; groups.classList.toggle('open', filtersOpen); toggleBtn.setAttribute('aria-expanded', String(filtersOpen)); },
  }, 'Filters', badge);

  function toggle(group, value) {
    const a = state[group], i = a.indexOf(value);
    if (i < 0) a.push(value); else a.splice(i, 1);
    commit();
  }
  function chip(group, value, text, n) {
    const b = el('button', { type: 'button', class: 'chip', 'aria-pressed': 'false', onclick: () => toggle(group, value) },
      text, n != null && el('span', { class: 'chip-n muted num', text: n }));
    toggles.push({ b, group, value });
    return b;
  }
  const group = (name, ...kids) => el('div', { class: 'fgroup', role: 'group', 'aria-label': name }, el('span', { class: 'fgroup-label', text: name }), ...kids);

  // Scene
  groups.append(group('Scene', store.scenes.map((s) => chip('scene', s.id, label(s.id), s.count))));

  // People: combobox via datalist, selected people shown as removable chips
  const named = store.people.filter((p) => p.photos > 0).sort((a, b) => a.name.localeCompare(b.name));
  const nameToId = new Map();
  const opts = named.map((p) => {
    const v = nameToId.has(p.name) ? `${p.name} (${p.id})` : p.name;
    nameToId.set(v, p.id);
    return el('option', { value: v, label: plural(p.photos, 'photo') });
  });
  const sel = el('span', { class: 'chips' });
  const addPerson = () => {
    const id = nameToId.get(search2.value.trim());
    if (!id) return;
    if (!state.person.includes(id)) state.person.push(id);
    search2.value = '';
    commit();
  };
  const search2 = el('input', { class: 'input', list: 'people-options', placeholder: 'Add a person', 'aria-label': 'Add a person', autocomplete: 'off', onchange: addPerson, oninput: addPerson });
  const allBox = el('input', { type: 'checkbox', onchange: () => { state.all = allBox.checked; commit(); } });
  const allLabel = el('label', { class: 'check' }, allBox, 'Only photos with all of them');
  groups.append(group('People', sel, search2, el('datalist', { id: 'people-options' }, opts), allLabel));

  // Event
  const events = eventsIn(store.photos);
  const eventBtns = [...events.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)).map((e) => chip('event', e.id, e.name, e.n));
  const moreEvents = el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => { showAllEvents = !showAllEvents; sync(); } });
  const eventGroup = group('Event', eventBtns, eventBtns.length > EVENTS_SHOWN && moreEvents);
  if (events.size) groups.append(eventGroup);

  // Tags
  const tagBtns = store.tags.map((t) => chip('tag', t.t, label(t.t), t.n));
  const more = el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => { showAllTags = !showAllTags; sync(); } });
  const tagGroup = group('Tags', tagBtns, store.tags.length > TAGS_SHOWN && more);
  groups.append(tagGroup);

  // A filter from a link (a rare tag, say) may have no chip yet; without one it could not be seen or removed.
  function ensureChips(key, host, text) {
    for (const value of state[key]) {
      if (!toggles.some((t) => t.group === key && t.value === value)) host.insertBefore(chip(key, value, text(value)), host.querySelector(':scope > .btn'));
    }
    if (state[key].length && !host.isConnected) groups.append(host);
  }
  const collapse = (buttons, all, limit) => buttons.forEach((b, i) => { b.hidden = !all && i >= limit && b.getAttribute('aria-pressed') !== 'true'; });

  // Year / day
  const years = new Map(), days = [];
  for (const [d, n] of store.dates) {
    if (d === 'none') continue;
    days.push([d, n]);
    years.set(d.slice(0, 4), (years.get(d.slice(0, 4)) || 0) + n);
  }
  days.sort((a, b) => a[0].localeCompare(b[0]));
  const dateSel = el('select', { class: 'input', 'aria-label': 'Year or day', onchange: () => { state.date = dateSel.value ? [dateSel.value] : []; commit(); } },
    el('option', { value: '', text: 'Any date' }),
    el('optgroup', { label: 'Year' }, [...years].sort().map(([y, n]) => el('option', { value: y, text: `${y} (${n})` }))),
    el('optgroup', { label: 'Day' }, days.map(([d, n]) => el('option', { value: d, text: `${fmtDate(d)} (${n})` }))),
    store.dates.has('none') && el('option', { value: 'none', text: `No date (${store.dates.get('none')})` }));
  groups.append(group('Year or day', dateSel));

  const strip = store.people.filter((p) => p.photos > 0).length >= 3 ? peopleStrip(store) : null;
  const toolbar = el('div', { class: 'toolbar' }, el('div', { class: 'toolbar-top' }, box.node, toggleBtn, clearBtn), groups);

  function sync() {
    ensureChips('event', eventGroup, (id) => events.get(id)?.name || 'Unknown event');
    ensureChips('tag', tagGroup, label);
    for (const { b, group: g, value } of toggles) b.setAttribute('aria-pressed', String(state[g].includes(value)));
    collapse(eventBtns, showAllEvents, EVENTS_SHOWN);
    moreEvents.textContent = showAllEvents ? 'Fewer' : 'More';
    collapse(tagBtns, showAllTags, TAGS_SHOWN);
    more.textContent = showAllTags ? 'Fewer' : 'More';
    sel.replaceChildren(...state.person.map((id) => {
      const p = store.peopleById.get(id);
      const name = p ? p.name : id;
      return el('button', { type: 'button', class: 'chip', 'aria-pressed': 'true', 'aria-label': `Remove ${name}`, onclick: () => { toggle('person', id); search2.focus(); } }, name, ' ×');
    }));
    allLabel.hidden = state.person.length < 2;
    allBox.checked = state.all;
    dateSel.value = state.date[0] || '';
    const n = KEYS.reduce((s, k) => s + state[k].length, 0);
    badge.hidden = n === 0;
    badge.textContent = n;
    clearBtn.hidden = !isActive(state);
    // While searching, the results come first: the people strip goes and the filters fold behind their button.
    const searching = !!state.q.trim();
    toolbar.classList.toggle('searching', searching);
    if (strip) strip.hidden = searching;
  }

  function matches() {
    const words = state.q.trim();
    if (!words || state.exact) return { words, photos: store.photos.filter(makePredicate(state, store)), corrected: null };
    const allowed = new Set(store.photos.filter(makePredicate(state, store, { words: false })));
    const answer = search(searchIndex(store), words, { meaning: found?.words === words ? found.scores : undefined });
    const hits = answer.results.filter((r) => allowed.has(r.photo));
    return {
      words, photos: hits.map((r) => r.photo), ordered: true,
      reasons: new Map(hits.map((r) => [r.photo.id, reasonFor(r.why[0])])),
      corrected: hits.length ? answer.corrected : null,
    };
  }

  function showNote(words, corrected) {
    note.hidden = !corrected;
    const key = corrected ? `${corrected}\n${words}` : '';
    if (note.dataset.key === key) return; // not announced again
    note.dataset.key = key;
    note.replaceChildren(...(corrected ? [
      'Showing results for ', el('strong', { text: corrected }), '. ',
      el('button', { type: 'button', class: 'search-exact', onclick: () => { cancelSearch(); state.exact = true; commit(); box.input.focus(); } },
        'Search instead for ', el('em', { text: words })),
    ] : []));
  }

  function emptyState(words) {
    const filtered = KEYS.some((k) => state[k].length);
    // With words typed, the filters are only to blame if the words find something without them.
    const blocked = filtered && (!words || (state.exact
      ? store.photos.some(makePredicate({ ...empty(), q: words }, store))
      : search(searchIndex(store), words).results.length > 0));
    const jump = (patch) => () => { cancelSearch(); state = { ...empty(), ...patch }; box.input.value = state.q; commit(); box.input.focus(); };
    const places = store.scenes.slice(0, 3).map((s) => el('button', { type: 'button', class: 'chip', onclick: jump({ scene: [s.id] }) }, label(s.id)));
    const top = [...events.values()].sort((a, b) => b.n - a.n).slice(0, 3)
      .map((e) => el('button', { type: 'button', class: 'chip', onclick: jump({ event: [e.id] }) }, e.name));
    return el('div', { class: 'empty search-empty' },
      el('p', { text: words ? `Nothing matched “${words}”${blocked ? ' with these filters' : ''}.` : 'No photos match these filters.' }),
      blocked && el('button', { type: 'button', class: 'btn', onclick: jump({ q: state.q, exact: state.exact }) }, 'Remove filters'),
      (top.length || places.length) > 0 && el('p', { class: 'muted small', text: 'Or look at' }),
      el('div', { class: 'chips' }, top, places));
  }

  function results() {
    const { words, photos, ordered = false, reasons, corrected } = matches();
    const total = plural(store.photos.length, 'photo');
    const text = words ? `${plural(photos.length, 'result')} in ${total}`
      : isActive(state) ? `${photos.length} of ${total}` : plural(photos.length, 'photo');
    if (count.textContent !== text) count.textContent = text;
    showNote(words, corrected);
    const key = JSON.stringify([words, ordered, photos.map((p) => [p.id, reasons?.get(p.id)])]);
    if (grid && key === shown) { ctx.setList(grid.photos); return; }
    shown = key;
    // A redraw must not throw away keyboard focus on a result.
    const focused = host.contains(document.activeElement) ? document.activeElement.getAttribute('href') : null;
    grid?.destroy();
    grid = null;
    if (!photos.length) {
      ctx.setList(photos);
      host.replaceChildren(emptyState(words));
      return;
    }
    const g = el('div');
    host.replaceChildren(g);
    grid = renderGrid(g, photos, { ordered, reasons });
    ctx.setList(grid.photos);
    if (focused) [...g.querySelectorAll('a')].find((a) => a.getAttribute('href') === focused)?.focus({ preventScroll: true });
  }

  function commit(replace = false) { ctx.setHash(hashFor(state), replace); sync(); results(); }
  function clearAll() { cancelSearch(); state = empty(); box.input.value = ''; box.close(); commit(); box.input.focus(); }

  root.append(
    el('div', { class: 'page-head' }, el('div', {}, el('h1', { text: 'Gallery' }), count)),
    ...(strip ? [strip] : []),
    toolbar,
    note,
    host);
  sync();
  results();
  onPause();

  return {
    title: 'Gallery',
    update(q) {
      cancelSearch();
      box.close();
      state = fromQuery(q);
      box.input.value = state.q;
      sync();
      results();
      onPause();
    },
    resume() { if (waiting) { waiting = false; commit(true); } },
    unmount() { cancelSearch(); grid?.destroy(); },
  };
}
