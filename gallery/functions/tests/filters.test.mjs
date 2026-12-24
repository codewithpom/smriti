import test from 'node:test';
import assert from 'node:assert/strict';
import { empty, makePredicate } from '../../js/filters.js';

const store = { peopleById: new Map([['S1', { name: 'Asha Example' }]]) };
const photo = (id, extra) => ({ id, scene: 'classroom', date: null, people: [], activity: [], objects: [], mood: [], text: [], ...extra });
const search = (q, photos) => photos.filter(makePredicate({ ...empty(), q }, store)).map((p) => p.id);

test('search finds words that are only in the description', () => {
  const photos = [
    photo('f1', { alt: 'Two boys laughing under an umbrella in the rain' }),
    photo('f2', { alt: 'A teacher writing on the board' }),
  ];
  assert.deepEqual(search('umbrella rain', photos), ['f1']);
});

test('one search can mix a name and a description word', () => {
  const photos = [
    photo('f3', { alt: 'Singing on a stage', people: ['S1'] }),
    photo('f4', { alt: 'Singing on a stage' }),
  ];
  assert.deepEqual(search('asha stage', photos), ['f3']);
});

test('a photo with no description is still searchable and never matches "undefined"', () => {
  const photos = [photo('f5', { objects: ['lamp'] })];
  assert.deepEqual(search('lamp', photos), ['f5']);
  assert.deepEqual(search('undefined', photos), []);
});
