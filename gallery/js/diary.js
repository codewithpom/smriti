// School diary logic without a DOM, so Node can test it. Rows come from pipeline/diary.py:
// {id, date, end, title, text, report, url, event}
const DAY = 86400000;
const fold = (s) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const time = (iso) => Date.UTC(...iso.split('-').map((n, i) => Number(n) - (i === 1 ? 1 : 0)));

// Newest first. Every word typed must appear, and a year or a month name counts as a word.
export function findEntries(rows, { q = '', photosOnly = false } = {}) {
  const words = fold(q).split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  return rows.filter((r) => {
    if (photosOnly && !r.event) return false;
    if (!words.length) return true;
    const month = new Date(time(r.date)).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' });
    const hay = fold(`${r.title} ${r.text} ${r.date.slice(0, 4)} ${month}`);
    return words.every((w) => hay.includes(w));
  }).sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
}

// Entries within `span` days of today's day and month in earlier years, closest day first, then newest.
export function aroundToday(rows, today = new Date(), span = 3) {
  const now = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const off = (r) => {
    const [, m, d] = r.date.split('-').map(Number);
    return Math.min(...[-1, 0, 1].map((y) => Math.abs(Date.UTC(today.getFullYear() + y, m - 1, d) - now))) / DAY;
  };
  return rows.filter((r) => time(r.date) < now - 180 * DAY && off(r) <= span)
    .sort((a, b) => off(a) - off(b) || b.date.localeCompare(a.date));
}

// "6 to 7 Feb 2025": the first day leaves out what it shares with the last.
export function dayRange(r, format) {
  if (!r.end) return format(r.date);
  const [from, to] = [format(r.date).split(' '), format(r.end).split(' ')];
  while (from.length > 1 && from.at(-1) === to[from.length - 1]) from.pop();
  return `${from.join(' ')} to ${to.join(' ')}`;
}

export const entryFor = (rows, eventId) => (eventId && rows.find((r) => r.event === eventId)) || null;
