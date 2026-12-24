// School diary: what the school's own reports say happened, with our photos where we have them.
import { el, imgUrl, plural, fmtDate, debounce } from '../util.js';
import { link } from '../filters.js';
import { loadDiary } from '../store.js';
import { findEntries, dayRange } from '../diary.js';


export function mount(root, ctx) {
  const { store } = ctx;
  let rows = [], q = ctx.query.get('q') || '', photosOnly = false;
  const byEvent = new Map();
  for (const p of store.photos) if (p.event?.id) byEvent.set(p.event.id, [...(byEvent.get(p.event.id) || []), p]);

  const search = el('input', { type: 'search', class: 'input', placeholder: 'Search, like football 2025', 'aria-label': 'Search the school diary' });
  search.value = q;
  const only = el('button', { type: 'button', class: 'chip', 'aria-pressed': 'false', onclick: () => { photosOnly = !photosOnly; render(); } }, 'With our photos');
  const count = el('p', { class: 'muted small num', role: 'status' }, 'Loading…');
  const list = el('div', { class: 'diary' });

  function entry(r) {
    const photos = byEvent.get(r.event) || [];
    return el('li', { class: 'diary-row' },
      el('span', { class: 'diary-date num', text: dayRange(r, fmtDate) }),
      el('div', {},
        el('h3', { text: r.title }),
        r.text && el('p', { text: r.text }),
        photos.length > 0 && el('a', { class: 'diary-photos', href: link({ event: [r.event] }), 'aria-label': `See ${plural(photos.length, 'photo')} of ${r.title}` },
          el('span', { class: 'tl-strip', 'aria-hidden': 'true' }, photos.slice(0, 6).map((p) =>
            el('img', { src: imgUrl(p.thumb), alt: '', width: p.tw, height: p.th, loading: 'lazy', decoding: 'async', style: { backgroundColor: p.color } }))),
          el('span', { class: 'small', text: `See ${plural(photos.length, 'photo')}` })),
        /^https:\/\//.test(r.url || '') && el('a', { class: 'diary-src small', href: r.url, target: '_blank', rel: 'noopener noreferrer', text: `School report, ${r.report}` })));
  }

  function render() {
    only.setAttribute('aria-pressed', String(photosOnly));
    const found = findEntries(rows, { q, photosOnly });
    count.textContent = plural(found.length, 'event');
    const years = new Map();
    for (const r of found) {
      const year = r.date.slice(0, 4);
      years.set(year, [...(years.get(year) || []), r]);
    }
    const searching = Boolean(q.trim()) || photosOnly;
    list.replaceChildren(...(found.length ? [...years].map(([year, items], n) =>
      el('details', { class: 'diary-year', open: searching || n === 0 },
        el('summary', {}, el('h2', { text: year }), el('span', { class: 'muted small num', text: plural(items.length, 'event') })),
        el('ul', { class: 'plain' }, items.map(entry)))) :
      [el('p', { class: 'empty', text: rows.length ? 'Nothing in the diary matches that.' : 'The diary is empty for now.' })]));
  }

  search.addEventListener('input', debounce(() => { q = search.value; render(); }, 120));
  root.append(
    el('div', { class: 'page-head' }, el('div', {}, el('h1', { text: 'School diary' }), el('p', { text: "What happened and when, taken from the school's own activity reports." }))),
    el('div', { class: 'people-tools' }, search, only), count, list);
  loadDiary().then((got) => { rows = got; render(); });
  return { title: 'School diary' };
}
