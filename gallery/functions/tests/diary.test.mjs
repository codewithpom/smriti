// School diary: search, the Home cards and the link from a photo's event. Fabricated entries.
import test from 'node:test';
import assert from 'node:assert/strict';
import { findEntries, aroundToday, entryFor, dayRange } from '../../js/diary.js';
import { dataVersions } from '../_shared/datafiles.js';

const row = (id, date, title, extra) => ({ id, date, end: null, title, text: '', ...extra });
const ids = (rows) => rows.map((r) => r.id);

test('diary search needs every word and understands years and months, newest first', () => {
  const rows = [row('a', '2024-02-10', 'Football final'), row('b', '2025-09-18', 'Football final', { event: 'e1' }), row('c', '2025-09-01', 'Drama', { text: 'Staged in the hall.' })];
  assert.deepEqual(ids(findEntries(rows)), ['b', 'c', 'a']);
  assert.deepEqual(ids(findEntries(rows, { q: 'FOOTBALL 2024' })), ['a']);
  assert.deepEqual(ids(findEntries(rows, { q: 'september' })), ['b', 'c']);
  assert.deepEqual(ids(findEntries(rows, { q: 'hall' })), ['c']);
  assert.deepEqual(ids(findEntries(rows, { q: 'football drama' })), []);
  assert.deepEqual(ids(findEntries(rows, { photosOnly: true })), ['b']);
});

test('around today looks at earlier years only and crosses new year', () => {
  const rows = [row('now', '2026-12-31', 'x'), row('far', '2024-12-20', 'x'), row('jan', '2025-01-02', 'x'), row('same', '2023-12-31', 'x'), row('newer', '2025-12-31', 'x')];
  assert.deepEqual(ids(aroundToday(rows, new Date(2026, 11, 31))), ['newer', 'same', 'jan']);
});

test('a range of days is written without repeating the month or year', () => {
  const format = (iso) => { const [y, m, d] = iso.split('-'); return `${Number(d)} M${Number(m)} ${y}`; };
  assert.equal(dayRange(row('a', '2025-02-06', 'x', { end: '2025-02-07' }), format), '6 to 7 M2 2025');
  assert.equal(dayRange(row('a', '2025-01-30', 'x', { end: '2025-02-07' }), format), '30 M1 to 7 M2 2025');
  assert.equal(dayRange(row('a', '2025-12-30', 'x', { end: '2026-01-02' }), format), '30 M12 2025 to 2 M1 2026');
  assert.equal(dayRange(row('a', '2025-02-06', 'x'), format), '6 M2 2025');
});

test('a photo event finds its entry, and none is not a match', () => {
  const rows = [row('a', '2024-02-10', 'x'), row('b', '2025-09-18', 'y', { event: 'e1' })];
  assert.equal(entryFor(rows, 'e1').id, 'b');
  assert.equal(entryFor(rows, undefined), null);
  assert.equal(entryFor(rows, 'e2'), null);
});

test('the diary file has a published version like the other data files', () => {
  assert.equal(dataVersions({ WEB_FILES: 'photos:0123456789abcdef,diary:fedcba9876543210' }).get('diary'), 'fedcba9876543210');
});
