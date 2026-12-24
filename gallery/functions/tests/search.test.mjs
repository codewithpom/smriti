// The search engine behind the gallery box (js/search.js). Pure code, fabricated data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, search, suggest } from '../../js/search.js';

const people = [
  { id: 'S1', name: 'Asha Example' }, { id: 'S2', name: 'Bikram Sampleson' }, { id: 'S3', name: 'Soumyadeep Testwala' },
];
const base = { scene: 'classroom', date: null, people: [], activity: [], objects: [], mood: [], text: [], alt: '' };
const photos = [
  { ...base, id: 'volley', scene: 'stage-auditorium-hall', alt: 'A student receives a trophy on stage', event: { id: 'e1', name: 'Inter-House Volleyball Tournament' }, text: ['PRIZE DISTRIBUTION'], date: '2025-01-10', people: ['S1'] },
  { ...base, id: 'teachers', alt: 'Students give flowers to a man in a classroom', event: { id: 'e2', name: "Teachers' Day" }, date: '2025-09-05', people: ['S2'] },
  { ...base, id: 'puja', scene: 'prayer-temple', alt: 'Boys sit before a decorated idol', event: { id: 'e3', name: 'Saraswati Puja' }, people: ['S1', 'S2'] },
  { ...base, id: 'holi', scene: 'playground-sports', alt: 'Boys covered in coloured powder on the grass', event: { id: 'e4', name: 'Holi' } },
  { ...base, id: 'stairs', scene: 'corridor-stairs', alt: 'A red staircase with white floral patterns', objects: ['stairs'] },
  { ...base, id: 'food', scene: 'dining-hall', alt: 'Students eat at long tables', objects: ['plates'], people: ['S3'] },
  { ...base, id: 'football', scene: 'playground-sports', alt: 'Boys play football in the rain', activity: ['playing football'] },
];
const index = buildIndex(photos, { peopleById: new Map(people.map((p) => [p.id, p])) });
const ids = (q, o) => search(index, q, o).results.map((r) => r.photo.id);
const top = (q, o) => ids(q, o)[0];

test('exact words, names, events, places, years and printed text all work', () => {
  assert.equal(top('trophy'), 'volley');
  assert.equal(top('volleyball'), 'volley');
  assert.equal(top('prize distribution'), 'volley');
  assert.equal(top('dining hall'), 'food');
  assert.deepEqual(new Set(ids('asha')), new Set(['volley', 'puja']));
  assert.deepEqual(new Set(ids('2025')), new Set(['volley', 'teachers']));
  assert.equal(top('september 2025'), 'teachers');
});

for (const [typed, want] of [['voleyball', 'volley'], ['vollyball', 'volley'], ['techers day', 'teachers'], ['teachers day', 'teachers'],
  ['tropy', 'volley'], ['fotball', 'football'], ['dinning hall', 'food'], ['staircse', 'stairs'], ['soumyadip', 'food'],
  ['saraswoti pooja', 'puja'], ['swaraswati puja', 'puja'], ['hollee', 'holi'], ['recieves', 'volley'], ['ootball', 'football']]) {
  test(`typo or other spelling: ${typed}`, () => assert.equal(top(typed), want));
}

test('half-typed words match', () => {
  assert.equal(top('volley'), 'volley');
  assert.equal(top('foot'), 'football');
  assert.equal(top('sara'), 'puja');
});

test('a short whole word is not read as the start of another one', () => {
  const two = buildIndex([
    { ...base, id: 'fair', alt: 'Men on an auditorium stage', event: { id: 'e9', name: 'Bigyan Fair' } },
    { ...base, id: 'crowd', alt: 'A large audience in an auditorium', people: ['S1'] },
  ], { peopleById: new Map(people.map((x) => [x.id, x])) });
  const find = (q) => search(two, q).results.map((r) => r.photo.id);
  assert.deepEqual(find('big auditorium'), ['crowd']);
  assert.equal(find('bigy')[0], 'fair');
  assert.equal(find('fair big')[0], 'fair'); // the last word may still be half-typed
  assert.deepEqual(find('ash auditorium'), ['crowd']); // names are still completed
});

test('all words must fit, so a second word narrows the result', () => {
  assert.deepEqual(ids('asha puja'), ['puja']);
  assert.deepEqual(ids('asha holi'), []);
});

test('an exact match always ranks above a corrected one', () => {
  const two = buildIndex([{ ...base, id: 'near', alt: 'a goat stands' }, { ...base, id: 'exact', alt: 'a boat floats' }], { peopleById: new Map() });
  assert.equal(search(two, 'boat').results[0].photo.id, 'exact');
  assert.deepEqual(search(two, 'boat').results.map((r) => r.photo.id), ['exact']);
});

test('short words and numbers are never "corrected"', () => {
  const two = buildIndex([{ ...base, id: 'a', alt: 'the cat sits', date: '2024-02-02' }], { peopleById: new Map() });
  assert.deepEqual(search(two, 'car').results, []);
  assert.deepEqual(search(two, '2025').results, []);
});

test('a correction is reported, an exact search is not', () => {
  assert.match(search(index, 'voleyball').corrected, /volleyball/i);
  assert.equal(search(index, 'volleyball').corrected, null);
  assert.equal(search(index, 'volley').corrected, null);
});

test('each result says why it matched, best reason first', () => {
  const r = search(index, 'saraswati').results[0];
  assert.deepEqual(r.why[0], { type: 'event', text: 'Saraswati Puja' });
  assert.equal(search(index, 'asha').results[0].why[0].type, 'person');
});

test('meaning scores add photos that words miss but never outrank exact matches', () => {
  const meaning = new Map([['holi', 0.9], ['stairs', 0.05], ['volley', 0.1]]);
  assert.ok(ids('festival of colours', { meaning }).includes('holi'));
  assert.ok(!ids('festival of colours', { meaning }).includes('stairs'));
  assert.equal(top('trophy', { meaning }), 'volley');
  assert.equal(search(index, 'spring celebration', { meaning }).results[0].why[0].type, 'meaning');
});

test('a person search is not padded with look-alike meanings', () => {
  assert.deepEqual(new Set(ids('asha', { meaning: new Map([['holi', 0.9]]) })), new Set(['volley', 'puja']));
});

test('suggestions cover people, events and places, tolerate typos and have counts', () => {
  assert.deepEqual(suggest(index, 'ash')[0], { type: 'person', id: 'S1', text: 'Asha Example', count: 2 });
  assert.equal(suggest(index, 'voley')[0].text, 'Inter-House Volleyball Tournament');
  assert.ok(suggest(index, 'dining').some((s) => s.type === 'place' && s.id === 'dining-hall'));
  assert.ok(suggest(index, 'a', 3).length <= 3);
  assert.deepEqual(suggest(index, ''), []);
});

test('another spelling or word for the same thing is found even when the typed one also exists', () => {
  const two = buildIndex([
    { ...base, id: 'printed', text: ['POOJA'] }, { ...base, id: 'event', event: { id: 'e', name: 'Saraswati Puja' } },
    { ...base, id: 'prize', alt: 'a prize is given' }, { ...base, id: 'award', alt: 'an award is given' },
  ], { peopleById: new Map() });
  assert.deepEqual(new Set(search(two, 'pooja').results.map((r) => r.photo.id)), new Set(['printed', 'event']));
  assert.deepEqual(search(two, 'prize').results.map((r) => r.photo.id), ['prize', 'award']);
  assert.equal(search(two, 'pooja').corrected, null);
});

test('a longer word still shows when the short one exists too, but below it', () => {
  const two = buildIndex([{ ...base, id: 'long', alt: 'boys at the playground' }, { ...base, id: 'short', alt: 'a school play' }], { peopleById: new Map() });
  assert.deepEqual(search(two, 'play').results.map((r) => r.photo.id), ['short', 'long']);
});

test('a word that only resembles a name does not switch off meaning', () => {
  const two = buildIndex([{ ...base, id: 'named', people: ['S9'] }, { ...base, id: 'other', alt: 'boys on a hill' }], { peopleById: new Map([['S9', { id: 'S9', name: 'Trikit Example' }]]) });
  assert.ok(search(two, 'trekit', { meaning: new Map([['other', 0.9]]) }).results.some((r) => r.photo.id === 'other'));
});

test('odd input is safe', () => {
  for (const q of ['', '   ', '((', '.*', '"', 'constructor', '__proto__', 'x'.repeat(5000), '🙂']) assert.ok(Array.isArray(search(index, q).results));
  assert.deepEqual(search(index, '__proto__').results, []);
  assert.equal(search(index, '').results.length, photos.length);
});

test('typing feels instant on a full archive', () => {
  const many = Array.from({ length: 3000 }, (_, i) => ({ ...photos[i % photos.length], id: `x${i}`, alt: `${photos[i % photos.length].alt} number${i} word${i % 700}` }));
  const big = buildIndex(many, { peopleById: new Map(people.map((p) => [p.id, p])) });
  search(big, 'warm');
  const start = performance.now();
  for (const q of ['voleyball', 'techers day', 'asha puja', 'fotball rain']) search(big, q);
  assert.ok((performance.now() - start) / 4 < 60);
});

test('a class number is not read as a day of the month', () => {
  const index = buildIndex([
    { ...base, id: 'day5', alt: 'Boys in a classroom', date: '2025-03-05' },
    { ...base, id: 'banner', alt: 'Boys in a classroom', date: '2025-03-05', text: ['CLASS 5'] },
  ], { peopleById: new Map() });
  const found = (q) => search(index, q).results.map((r) => r.photo.id).sort();
  assert.deepEqual(found('class 5'), ['banner']);
  assert.deepEqual(found('5 march'), ['banner', 'day5']);
  assert.deepEqual(found('classroom 2025 5'), ['banner', 'day5']);
});

test('meaning adds only photos that stand out from the archive', () => {
  const many = Array.from({ length: 100 }, (_, i) => ({ ...base, id: `m${i}`, alt: 'boys in white shirts' }));
  const all = buildIndex(many, { peopleById: new Map() });
  const flat = new Map(many.map((p, i) => [p.id, 0.62 + (i % 9) / 100]));   // what an unrelated search looks like
  assert.deepEqual(search(all, 'elephant', { meaning: flat }).results, []);
  const peaked = new Map([...flat, ['m7', 0.82], ['m8', 0.79], ['m9', 0.7]]);
  assert.deepEqual(search(all, 'swimming', { meaning: peaked }).results.map((r) => r.photo.id), ['m7', 'm8']);
});

test('among photos with the same words the closer meaning comes first', () => {
  const two = buildIndex([{ ...base, id: 'far', alt: 'boys on a stage near trophies' }, { ...base, id: 'near', alt: 'boys on a stage near trophies' }], { peopleById: new Map() });
  assert.deepEqual(search(two, 'stage trophies', { meaning: new Map([['far', 0.6], ['near', 0.75]]) }).results.map((r) => r.photo.id), ['near', 'far']);
});

test('when no photo has every word, those with the telling ones are shown', () => {
  const some = buildIndex([
    ...Array.from({ length: 30 }, (_, i) => ({ ...base, id: `c${i}`, alt: 'boys in a classroom' })),
    { ...base, id: 'police', alt: 'three boys in police costumes' },
  ], { peopleById: new Map() });
  assert.deepEqual(search(some, 'police costume classroom').results.map((r) => r.photo.id), ['police']);
  assert.deepEqual(search(some, 'unicorn classroom').results, []);
});

test('monks are found although descriptions only say what they wear', () => {
  const some = buildIndex([{ ...base, id: 'monk', alt: 'A man in orange robes gives a trophy' }, { ...base, id: 'fruit', alt: 'orange fruit on a table' }], { peopleById: new Map() });
  for (const q of ['monk', 'monks', 'munks trophy', 'maharaj']) assert.deepEqual(search(some, q).results.map((r) => r.photo.id), ['monk'], q);
});

test('the wording asked about completes and corrects words but leaves known ones alone', () => {
  const some = buildIndex([{ ...base, id: 'a', alt: 'boys in costumes on a red staircase' }], { peopleById: new Map() });
  assert.equal(search(some, 'police costum').wording, 'police costumes');
  assert.equal(search(some, 'red stairase').wording, 'red staircase');
  assert.equal(search(some, 'boys').wording, 'boys');
});

test('a real word is not corrected into another that starts differently', () => {
  const some = buildIndex([{ ...base, id: 'a', alt: 'a sunny day' }, { ...base, id: 'b', text: ['RAMA'] }], { peopleById: new Map() });
  for (const q of ['funny', 'drama']) assert.deepEqual(search(some, q), { results: [], corrected: null, wording: q });
  assert.deepEqual(search(some, 'usnny').results.map((r) => r.photo.id), ['a']);
});
