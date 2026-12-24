// How the gallery screen uses the search engine: filters, order and tag list. Fabricated data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { empty, fromQuery, toQuery, isActive, makePredicate, KEYS } from '../../js/filters.js';
import { groupsFor } from '../../js/grid.js';
import { commonTags } from '../../js/tags.js';

const store = { peopleById: new Map() };
const photo = (id, extra) => ({ id, scene: 'classroom', date: null, people: [], activity: [], objects: [], mood: [], text: [], ...extra });

test('photos can be filtered by event and the filter survives a shared link', () => {
  assert.ok(KEYS.includes('event'));
  const state = { ...empty(), event: ['e1'] };
  assert.ok(isActive(state));
  assert.deepEqual(fromQuery(new URLSearchParams(toQuery(state))).event, ['e1']);
  const photos = [photo('g1', { event: { id: 'e1', name: 'Holi' } }), photo('g2', { event: { id: 'e2', name: 'Puja' } }), photo('g3')];
  assert.deepEqual(photos.filter(makePredicate(state, store)).map((p) => p.id), ['g1']);
});

test('the filters can be applied without the words, because the engine handles those', () => {
  const photos = [photo('g4', { alt: 'volleyball' }), photo('g5', { scene: 'library' })];
  const state = { ...empty(), q: 'voleyball', scene: ['classroom'] };
  assert.deepEqual(photos.filter(makePredicate(state, store, { words: false })).map((p) => p.id), ['g4']);
});

test('search results stay in best-first order as one group, browsing stays by month', () => {
  const entry = (id, y, m) => ({ photo: { id }, date: y ? new Date(y, m, 1) : null });
  const entries = [entry('a', 2024, 1), entry('b', 2025, 3), entry('c'), entry('d', 2024, 1)];
  assert.deepEqual(groupsFor(entries, { ordered: true }).map((g) => g.map((e) => e.photo.id)), [['a', 'b', 'c', 'd']]);
  assert.equal(groupsFor(entries).length, 3);
});

test('hundreds of one-off tags do not flood the filter list', () => {
  const counts = new Map([['stage', 40], ['trophy', 12], ...Array.from({ length: 300 }, (_, i) => [`rare ${i}`, 1])]);
  assert.deepEqual(commonTags(counts), [{ t: 'stage', n: 40 }, { t: 'trophy', n: 12 }]);
  const few = new Map([['lamp', 1], ['bench', 1]]);
  assert.equal(commonTags(few).length, 2); // a small archive keeps everything
});
