import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settleQuestion, overrideQuestion, settlePerson, settleAll } from '../_shared/settle.js';

const QUESTIONS = [
  { id: 'c1', type: 'cluster', faces: ['p1:0', 'p2:1'], cands: ['S1001', 'S1002'] },
  { id: 'fp3:0', type: 'face', photo: 'p3', i: 0, cands: ['S1001'] },
  { id: 'sp4', type: 'scene', photo: 'p4' },
];
let docs, queued, loads;
const vote = (qid, uid, answer) => docs.set(`votes/${qid}__${uid}`, { qid, uid, answer });
const user = (uid, pid = '', status = 'approved') => docs.set(`users/${uid}`, { pid, status });
const progress = () => docs.get('meta/progress') ?? {};

// In-memory stand-in for _shared/firestore.js
const db = {
  async get(path) { return docs.has(path) ? structuredClone(docs.get(path)) : null; },
  async getMany(paths) { return Object.fromEntries(paths.map((p) => [p, docs.has(p) ? structuredClone(docs.get(p)) : null])); },
  async query(collection, field, value) {
    return [...docs].filter(([k, v]) => k.startsWith(collection + '/') && v[field] === value).map(([k, v]) => ({ id: k.split('/')[1], ...structuredClone(v) }));
  },
  async list(collection) {
    return [...docs].filter(([k]) => k.startsWith(collection + '/')).map(([k, v]) => ({ id: k.split('/')[1], ...structuredClone(v) }));
  },
  async merge(path, sets, { union = {}, remove = {} } = {}) {
    const next = structuredClone(docs.get(path) ?? {});
    for (const [segments, value] of sets) {
      let node = next;
      for (const s of segments.slice(0, -1)) node = node[s] ??= {};
      node[segments.at(-1)] = value;
    }
    for (const [k, v] of Object.entries(union)) next[k] = [...new Set([...(next[k] ?? []), ...v])];
    for (const [k, v] of Object.entries(remove)) next[k] = (next[k] ?? []).filter((x) => !v.includes(x));
    docs.set(path, next);
  },
};
const deps = { db, loadQuestions: async () => { loads++; return structuredClone(QUESTIONS); }, queue: async (c) => { queued.push(structuredClone(c)); } };

beforeEach(() => { docs = new Map(); queued = []; loads = 0; for (const u of ['a', 'b', 'c', 'd', 'e']) user(u); });

test('one vote does not settle and does not load the question file', async () => {
  vote('c1', 'a', 'S1001');
  assert.deepEqual(await settleQuestion(deps, { qid: 'c1', uid: 'a' }), { voted: true, settled: false });
  assert.equal(loads, 0);
  assert.equal(queued.length, 0);
});

test('three matching votes settle a cluster for everyone and queue every face', async () => {
  for (const u of ['a', 'b', 'c']) vote('c1', u, 'S1002');
  assert.deepEqual(await settleQuestion(deps, { qid: 'c1', uid: 'c' }), { voted: true, settled: true });
  assert.equal(progress().settled.c1, true);
  assert.deepEqual(queued[0].faces, { 'p1:0': 'S1002', 'p2:1': 'S1002' });
  assert.deepEqual(queued[0].scenes, {});
});

test('a self-claim counts twice, only when the voter is a candidate', async () => {
  user('a', 'S1001'); user('b', 'S1009');
  vote('fp3:0', 'a', 'S1001'); vote('fp3:0', 'c', 'S1001');
  assert.equal((await settleQuestion(deps, { qid: 'fp3:0', uid: 'c' })).settled, true);
  vote('c1', 'b', 'S1009'); vote('c1', 'c', 'S1009');
  assert.equal((await settleQuestion(deps, { qid: 'c1', uid: 'c' })).settled, false);
});

test('blocked voters, skips and voters with no profile never count', async () => {
  user('b', '', 'blocked'); docs.delete('users/c');
  for (const u of ['a', 'b', 'c']) vote('sp4', u, 'chapel');
  vote('sp4', 'd', 'skip');
  assert.equal((await settleQuestion(deps, { qid: 'sp4', uid: 'a' })).settled, false);
  assert.deepEqual(await settleQuestion(deps, { qid: 'sp4', uid: 'd' }), { voted: false, settled: false }); // a skip is not an answer
  assert.deepEqual(await settleQuestion(deps, { qid: 'sp4', uid: 'e' }), { voted: false, settled: false });
});

test('a split vote is marked disputed, not settled', async () => {
  for (const [u, x] of [['a', 'chapel'], ['b', 'chapel'], ['c', 'chapel'], ['d', 'field'], ['e', 'field']]) vote('sp4', u, x);
  assert.equal((await settleQuestion(deps, { qid: 'sp4', uid: 'a' })).settled, false);
  assert.deepEqual(progress().disputed, ['sp4']);
  assert.equal(queued.length, 0);
});

test('an already settled question is not queued again', async () => {
  docs.set('meta/progress', { settled: { c1: true } });
  for (const u of ['a', 'b', 'c']) vote('c1', u, 'S1002');
  assert.equal((await settleQuestion(deps, { qid: 'c1', uid: 'a' })).settled, true);
  assert.equal(queued.length, 0);
});

test('an admin answer settles a dispute and queues it', async () => {
  docs.set('meta/progress', { settled: { x: true }, disputed: ['sp4', 'c9'] });
  await overrideQuestion(deps, { qid: 'sp4', answer: 'chapel', email: 'admin@example.com' });
  assert.deepEqual(progress().settled, { x: true, sp4: true });
  assert.deepEqual(progress().disputed, ['c9']);
  assert.equal(docs.get('overrides/sp4').answer, 'chapel');
  assert.equal(docs.get('overrides/sp4').adminEmail, 'admin@example.com');
  assert.deepEqual(queued[0].scenes, { p4: 'chapel' });
});

test('approving a student closes the questions the adder answered with them, for everyone', async () => {
  docs.set('people_extra/S1050', { reg_no: '1050', name: 'New Person', batch: 'MB28', addedBy: 'a', status: 'pending' });
  vote('c1', 'a', 'S1050'); vote('fp3:0', 'b', 'S1050');
  const r = await settlePerson(deps, { pid: 'S1050', email: 'admin@example.com' });
  assert.deepEqual(r.settled, ['c1']);
  assert.equal(progress().settled.c1, true);
  assert.equal(progress().settled['fp3:0'], undefined);
  assert.equal(progress().people.S1050, true);
  assert.equal(docs.get('people_extra/S1050').status, 'approved');
  assert.deepEqual(queued[0].students, [{ reg_no: '1050', name: 'New Person', batch: 'MB28' }]);
  assert.deepEqual(queued[0].faces, { 'p1:0': 'S1050', 'p2:1': 'S1050' });
});

test('approving someone never overturns a question already settled another way', async () => {
  docs.set('people_extra/S1050', { reg_no: '1050', name: '', batch: 'MB28', addedBy: 'a', status: 'approved' });
  docs.set('meta/progress', { settled: { c1: true } });
  vote('c1', 'a', 'S1050');
  const r = await settlePerson(deps, { pid: 'S1050', email: 'x@example.com' });
  assert.deepEqual(r.settled, []);
  assert.deepEqual(queued[0].faces, {});
  assert.equal(queued[0].students.length, 1); // the pipeline still learns about the student
});

test('approving staff confirms them and sends them along; an unknown person is an error', async () => {
  docs.set('staff_extra/STAFF_N_new', { name: 'New Staff', qid: 'c1', addedBy: 'a', status: 'live' });
  vote('c1', 'a', 'STAFF_N_new');
  await settlePerson(deps, { pid: 'STAFF_N_new', email: 'x@example.com' });
  assert.equal(docs.get('staff_extra/STAFF_N_new').status, 'confirmed');
  assert.equal(progress().people?.STAFF_N_new, true, 'marked, so the admin page does not settle them again');
  assert.deepEqual(queued[0].staff, [{ id: 'STAFF_N_new', name: 'New Staff' }]);
  await assert.rejects(settlePerson(deps, { pid: 'S9999', email: 'x@example.com' }), /not_found/);
});

test('votes alone confirm a new student or staff member', async () => {
  docs.set('people_extra/S1050', { reg_no: '1050', name: 'N', batch: 'MB28', addedBy: 'a', status: 'live', qid: 'c1' });
  for (const u of ['a', 'b', 'c']) vote('c1', u, 'S1050');
  await settleQuestion(deps, { qid: 'c1', uid: 'c' });
  assert.equal(docs.get('people_extra/S1050').status, 'approved');
  assert.equal(queued[0].students[0].reg_no, '1050');
});

test('a new staff name is hidden when its own question settles on someone else', async () => {
  docs.set('staff_extra/STAFF_N_wrong', { name: 'Wrong', qid: 'c1', addedBy: 'a', status: 'live' });
  vote('c1', 'a', 'STAFF_N_wrong');
  for (const u of ['b', 'c', 'd']) vote('c1', u, 'S1001');
  await settleQuestion(deps, { qid: 'c1', uid: 'd' });
  assert.equal(docs.get('staff_extra/STAFF_N_wrong').status, 'hidden');
});

test('the full pass settles old votes in one file, keeps admin answers and records that it ran', async () => {
  for (const u of ['a', 'b', 'c']) { vote('c1', u, 'S1002'); vote('sp4', u, 'field'); }
  docs.set('overrides/sp4', { qid: 'sp4', answer: 'chapel' });
  const r = await settleAll(deps);
  assert.deepEqual(r.settled.sort(), ['c1', 'sp4']);
  assert.equal(queued.length, 1);
  assert.deepEqual(queued[0].scenes, { p4: 'chapel' });
  assert.equal(progress().fullTally, true);
});

test('the full pass marks approved students and confirmed staff as handled', async () => {
  docs.set('people_extra/S1050', { reg_no: '1050', name: 'New', batch: 'MB27', addedBy: 'a', status: 'approved' });
  docs.set('staff_extra/STAFF_N_old', { name: 'Old Staff', addedBy: 'a', status: 'confirmed' });
  await settleAll(deps);
  assert.deepEqual(progress().people, { S1050: true, STAFF_N_old: true });
});
