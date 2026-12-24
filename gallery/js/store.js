// Shared data store: fetches the JSON once, builds lookups, notifies listeners (open-question count).
import { getToken, currentUid, currentProfile, isAdmin, onUser } from './auth.js';
import { loadData, clearSavedData } from './datacache.js';
import { loadMyVotes, loadProgress, watchProgress } from './votes.js';
import { API, DEMO } from './config.js';
import { staffKey } from './util.js';
import { commonTags } from './tags.js';

export const store = {
  photos: [], people: [], graph: { nodes: [], edges: [] }, questions: [],
  byId: new Map(), peopleById: new Map(),
  others: new Map(), hiddenFaces: new Map(), // admins only: see readOthers
  scenes: [], sceneIds: [], tags: [], dates: new Map(),
  list: [], // current filtered list, set by the view under the lightbox
};

const subs = new Set();
export const onChange = (fn) => { subs.add(fn); return () => subs.delete(fn); };
export const emit = () => subs.forEach((f) => f());

export const REVIEW = location.hostname === '127.0.0.1' || DEMO; // local review server and public demo: static data/ files, no sign-in

// Signed in: GET /api/data/<name> with the bearer token. Review server: data/<name>.json.
async function get(name, required) {
  try {
    const token = REVIEW ? null : await getToken();
    if (!token && !REVIEW) throw new Error('Sign in to load the gallery.');
    const r = await fetch(token ? `${API}/data/${name}` : `data/${name}.json`, {
      cache: 'no-cache', headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    if (!r.ok) throw new Error(`${name}: ${r.status}`);
    return await r.json();
  } catch (e) {
    if (required) throw e;
    return null;
  }
}

// data/others.json, the people hidden from members: {people, faces: {photo: [{i, person}]}}. Kept apart from
// store.people, so search, review, games and lists show them only where a view asks for them.
export function readOthers(file) {
  const others = new Map((file?.people || []).map((p) => [p.id, { ...p, kind: 'student', hidden: true, avatar: null, photoIds: new Set() }]));
  const hiddenFaces = new Map();
  for (const [photo, rows] of Object.entries(file?.faces || {})) {
    hiddenFaces.set(photo, new Map(rows.map((r) => [r.i, r.person])));
    for (const r of rows) others.get(r.person)?.photoIds.add(photo);
  }
  return { others, hiddenFaces };
}

// Members never ask for the file. The review server runs on the admin's own computer.
async function getOthers() {
  const admin = REVIEW ? !DEMO : await isAdmin().catch(() => false);
  return readOthers(admin ? await get('others', false) : null);
}

function index() {
  const s = store;
  for (const p of s.photos) {
    p.people ||= []; p.activity ||= []; p.objects ||= []; p.mood ||= []; p.text ||= []; p.faces ||= [];
  }
  s.byId = new Map(s.photos.map((p) => [p.id, p]));
  s.peopleById = new Map(s.people.map((p) => [p.id, p]));
  s.questions.sort((a, b) => (b.priority || 0) - (a.priority || 0));

  const sc = new Map(), tg = new Map(), dt = new Map();
  for (const p of s.photos) {
    if (p.scene) {
      const e = sc.get(p.scene) || { id: p.scene, count: 0, first: p };
      e.count++; sc.set(p.scene, e);
    }
    for (const t of new Set([...p.activity, ...p.objects, ...p.mood])) tg.set(t, (tg.get(t) || 0) + 1);
    const d = p.date || 'none';
    dt.set(d, (dt.get(d) || 0) + 1);
  }
  s.scenes = [...sc.values()].sort((a, b) => b.count - a.count);
  const fromQs = s.questions.filter((q) => q.type === 'scene').flatMap((q) => q.all || []);
  s.sceneIds = [...new Set([...s.scenes.map((e) => e.id), ...fromQs])].sort();
  s.tags = commonTags(tg);
  s.dates = dt;
  s.list = s.photos;
}

let settled = {}; // questions others have closed, from meta/progress
export const isSettled = (qid) => settled[qid] === true;

// Adds the people added from Review to the loaded data. Pure: returns new arrays and leaves its inputs alone.
// `known` holds the ids seen in earlier calls, so a person who is deleted or hidden is removed again.
export function mergeExtra({ people, questions, known = new Set() }, { students = [], staff = [], settled: closed = {} } = {}) {
  const pipeline = people.filter((p) => !p.extra);
  const ids = new Set(pipeline.map((p) => p.id));
  const names = new Set(pipeline.filter((p) => p.kind === 'staff').map((p) => staffKey(p.name)));
  const wanted = new Map();
  for (const p of students) {
    if (ids.has(p.id)) continue;
    wanted.set(p.id, { id: p.id, kind: 'student', name: p.name || 'Reg ' + p.reg_no, reg_no: p.reg_no, batch: p.batch, section: null, photos: 0, avatar: null, extra: true,
      check: p.status === 'live' ? p.qid || null : null });
  }
  for (const p of staff) {
    if (p.status === 'hidden' || ids.has(p.id) || names.has(staffKey(p.name))) continue;
    wanted.set(p.id, { id: p.id, kind: 'staff', name: p.name, role: '', photos: 0, avatar: null, extra: true,
      check: p.status === 'live' ? p.qid || null : null });
  }
  const seen = new Set([...students, ...staff].map((p) => p.id));
  const result = [];
  const present = new Set();
  const removed = new Set();
  let changed = false;
  for (const p of people) {
    const next = p.extra ? wanted.get(p.id) : null;
    if (next) {
      const same = ['name', 'reg_no', 'batch', 'check'].every((k) => (p[k] ?? null) === (next[k] ?? null));
      present.add(p.id);
      result.push(same ? p : next);
      if (!same) changed = true;
    } else if (!p.extra || (!seen.has(p.id) && !known.has(p.id))) {
      result.push(p);
    } else {
      removed.add(p.id);
      changed = true;
    }
  }
  for (const [id, p] of wanted) {
    if (present.has(id)) continue;
    result.push(p);
    changed = true;
  }
  const open = questions.filter((q) => !closed[q.id]).map((q) =>
    (q.cands?.some((id) => removed.has(id)) ? { ...q, cands: q.cands.filter((id) => !removed.has(id)) } : q));
  if (open.length !== questions.length) changed = true;
  // A new unconfirmed name is put first on the question it came from, so others are asked "Is this <name>?".
  const top = Math.max(1, ...open.map((q) => q.priority || 0));
  let boosted = false;
  for (const p of wanted.values()) {
    const i = p.check ? open.findIndex((q) => q.id === p.check) : -1;
    if (i < 0 || open[i].cands?.includes(p.id)) continue;
    open[i] = { ...open[i], cands: [p.id, ...(open[i].cands || [])], priority: top + 1 };
    boosted = true;
  }
  if (boosted) {
    open.sort((a, b) => (b.priority || 0) - (a.priority || 0));
    changed = true;
  }
  return { people: result, questions: open, ids: new Set([...known, ...seen]), changed };
}

// Live listeners on the added people and on progress: one set per signed-in user.
let live = null; // {stops, snaps, known}

function stopLive() {
  live?.stops.forEach((stop) => stop());
  live = null;
  settled = {};
}

// Merges the latest snapshots into the store. Returns true when something changed.
function applyLive() {
  if (!live) return false;
  const union = (name) => [...new Map([...(live.snaps[`${name}:shared`] || []), ...(live.snaps[`${name}:own`] || [])].map((p) => [p.id, p])).values()];
  const next = mergeExtra({ people: store.people, questions: store.questions, known: live.known },
    { students: union('people_extra'), staff: union('staff_extra'), settled });
  live.known = next.ids;
  if (!next.changed) return false;
  store.people = next.people;
  store.questions = next.questions;
  store.peopleById = new Map(next.people.map((p) => [p.id, p]));
  return true;
}

// Called after a load has finished, so it never delays the first paint. The first snapshot costs the same reads as
// a one-time query; later ones only bill changed documents.
async function startLive() {
  if (REVIEW || live) return;
  const session = live = { stops: [], snaps: {}, known: new Set() };
  const changed = () => { if (applyLive()) emit(); };
  try {
    // An admin may have no student profile; the rules let them read the same documents.
    if ((await currentProfile())?.status !== 'approved' && !(await isAdmin())) return;
    const { getApp } = await import('https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js');
    const { getAuth } = await import('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js');
    const { collection, getFirestore, onSnapshot, query, where } = await import('https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js');
    if (live !== session) return; // signed out while loading
    const db = getFirestore(getApp());
    const uid = getAuth(getApp()).currentUser.uid;
    const listen = (key, q, onError = () => {}) => {
      session.stops.push(onSnapshot(q, (snap) => {
        if (live !== session) return;
        session.snaps[key] = snap.docs.map((item) => ({ ...item.data(), id: item.id }));
        changed();
      }, onError));
    };
    // Rules are not filters: a student must query by status or by their own addedBy, never read a whole collection.
    const shared = (name, statuses) => query(collection(db, name), where('status', 'in', statuses));
    listen('people_extra:shared', shared('people_extra', ['live', 'approved']), (error) => {
      // Rules not deployed yet: 'live' is refused, so ask for the approved ones only.
      if (error.code === 'permission-denied' && live === session) listen('people_extra:shared', shared('people_extra', ['approved']));
    });
    listen('staff_extra:shared', shared('staff_extra', ['live', 'confirmed']));
    for (const name of ['people_extra', 'staff_extra']) listen(`${name}:own`, query(collection(db, name), where('addedBy', '==', uid)));
    session.stops.push(watchProgress((progress) => {
      if (live !== session) return;
      settled = progress.settled || {};
      changed();
    }));
  } catch { /* the gallery works without added people */ }
}

// New listeners and settled questions for each signed-in user.
onUser((user) => {
  stopLive();
  // The static files of the demo and review server do not depend on who is signed in; reloading would reset the list.
  if (!REVIEW) { loading = null; vectors = null; diary = null; Object.assign(store, readOthers(null)); }
  if (!user) clearSavedData(); // also covers a session that ended without the Sign out button
});

// Photo vectors for search by meaning, asked for on the first search only. null when there is no file.
let vectors = null;
export const loadVectors = () => (vectors ||= get('vectors', false).then((file) => {
  if (!file) vectors = null; // one failed request must not switch it off until a reload
  return file;
}));

// The school diary (pipeline/diary.py), asked for when a page needs it. [] when there is none.
let diary = null;
export const loadDiary = () => (diary ||= get('diary', false).then((file) => {
  if (!file) diary = null;
  return Array.isArray(file?.entries) ? file.entries : [];
}));

let loading = null;
const DATA = ['photos', 'people', 'graph', 'questions'];

// Reuses copies saved on this device and downloads only what changed. null means: use get() instead.
async function getSaved() {
  if (REVIEW) return null;
  try {
    const token = await getToken();
    const uid = currentUid();
    return token && uid ? await loadData({ names: DATA, uid, token, api: API }) : null;
  } catch {
    return null;
  }
}

async function doLoad() {
  const others = getOthers(); // alongside the other files, so it adds no wait for them
  const ready = await getSaved();
  const [photos, people, graph, questions] = ready ? DATA.map((name) => ready[name]) : await Promise.all([
    get('photos', true), get('people', true), get('graph', false), get('questions', false),
  ]);
  let open = (questions || []).filter((q) => !q.held); // single faces wait for the face groups (pipeline/build.py)
  if (!REVIEW && await getToken()) {
    // Hide questions this student already answered or that are settled (own votes + one progress read).
    const [mine, progress] = await Promise.all([
      loadMyVotes().catch(() => ({})), loadProgress().catch(() => ({})),
    ]);
    settled = (progress && progress.settled) || {};
    open = open.filter((q) => !mine[q.id] && !settled[q.id]);
  }
  Object.assign(store, { photos, people, graph: graph || { nodes: [], edges: [] }, questions: open }, await others);
  index();
  applyLive(); // a forced reload keeps the people the listeners already have
  emit();
  return store;
}

export function load(force = false) {
  if (!loading || force) {
    if (force) vectors = diary = null;
    loading = doLoad().then((s) => {
      startLive();
      return s;
    }).catch((e) => { loading = null; throw e; });
  }
  return loading;
}
