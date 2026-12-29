import { getApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  collection, deleteDoc, doc, getDoc, getDocs, getFirestore, limit, orderBy, query, serverTimestamp, setDoc, startAfter, writeBatch,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import { getToken } from './auth.js';

const db = getFirestore(getApp());

export async function listUsers() {
  const snapshot = await getDocs(collection(db, 'users'));
  return snapshot.docs.map((item) => ({ uid: item.id, ...item.data() }));
}

// Admin only: one roster doc per registration number lets that student register. 400 writes per batch (limit is 500).
export async function seedRoster(people) {
  const students = people.filter((p) => p.kind === 'student' && p.reg_no && !p.hidden);
  for (let i = 0; i < students.length; i += 400) {
    const batch = writeBatch(db);
    students.slice(i, i + 400).forEach((p) => batch.set(doc(db, 'roster', String(p.reg_no)), { pid: p.id, name: p.name }));
    await batch.commit();
  }
  return students.length;
}

// Admin only: let more people in. Takes pasted text (commas, spaces or lines). rkmv<digits>@gmail.com goes on the
// roster (pid is S<regno>, as the pipeline uses; merge keeps names already imported); any other address is an invited guest.
export async function addRoster(text) {
  const found = String(text).toLowerCase().split(/[\s,;]+/).filter(Boolean);
  const regnos = new Set(), guests = new Set();
  let skipped = 0;
  for (const value of found) {
    const regno = /^rkmv(\d+)@gmail\.com$/.exec(value)?.[1];
    if (regno) regnos.add(regno);
    else if (/^[^@/]+@[^@/]+\.[^@/]+$/.test(value)) guests.add(value);
    else skipped++;
  }
  const writes = [
    ...[...regnos].map((r) => [doc(db, 'roster', r), { pid: `S${r}` }]),
    ...[...guests].map((email) => [doc(db, 'guests', email), { addedAt: serverTimestamp() }]),
  ];
  for (let i = 0; i < writes.length; i += 400) {
    const batch = writeBatch(db);
    writes.slice(i, i + 400).forEach(([ref, data]) => batch.set(ref, data, { merge: true }));
    await batch.commit();
  }
  return { added: regnos.size + guests.size, skipped };
}

export async function approveUsers(uids) {
  for (let i = 0; i < uids.length; i += 400) {
    const batch = writeBatch(db);
    uids.slice(i, i + 400).forEach((uid) => batch.update(doc(db, 'users', uid), { status: 'approved' }));
    await batch.commit();
  }
}

export function setUserStatus(uid, status) {
  if (!['approved', 'blocked'].includes(status)) throw new Error('Invalid user status.');
  return setDoc(doc(db, 'users', uid), { status }, { merge: true });
}

// Admin only: a full scan can consume the Firestore Spark budget of 50,000 reads/day.
export async function listAllVotes() {
  const votes = [];
  let cursor;
  while (true) {
    const page = await getDocs(query(collection(db, 'votes'), orderBy('__name__'), ...(cursor ? [startAfter(cursor)] : []), limit(500)));
    votes.push(...page.docs.map((item) => item.data()));
    if (page.size < 500) return votes;
    cursor = page.docs.at(-1);
  }
}

// 'admin' holds new students as pending; a missing doc means 'auto'.
export async function getApprovalMode() {
  const snapshot = await getDoc(doc(db, 'meta', 'config'));
  return snapshot.exists() && snapshot.data().approval === 'admin' ? 'admin' : 'auto';
}

export function setApprovalMode(mode) {
  if (!['auto', 'admin'].includes(mode)) throw new Error('Invalid approval mode.');
  return setDoc(doc(db, 'meta', 'config'), { approval: mode });
}

export async function getProgress() {
  const snapshot = await getDoc(doc(db, 'meta', 'progress'));
  return snapshot.exists() ? snapshot.data() : { settled: {}, disputed: [] };
}

export async function listOverrides() {
  const snapshot = await getDocs(collection(db, 'overrides'));
  return Object.fromEntries(snapshot.docs.map((item) => [item.id, item.data().answer]));
}

export async function listExtraPeople() {
  const snapshot = await getDocs(collection(db, 'people_extra'));
  return snapshot.docs.map((item) => ({ ...item.data(), id: item.id }));
}

export async function listExtraStaff() {
  const snapshot = await getDocs(collection(db, 'staff_extra'));
  return snapshot.docs.map((item) => ({ ...item.data(), id: item.id }));
}

export function setExtraStaffStatus(id, status) {
  return setDoc(doc(db, 'staff_extra', id), { status }, { merge: true });
}

export function deleteExtraStaff(id) {
  return deleteDoc(doc(db, 'staff_extra', id));
}

export function approveExtraPerson(pid) {
  return setDoc(doc(db, 'people_extra', pid), { status: 'approved' }, { merge: true });
}

export function updateExtraPerson(pid, name) {
  if (typeof name !== 'string' || name.length > 60) throw new Error('Names must be at most 60 characters.');
  return setDoc(doc(db, 'people_extra', pid), { name }, { merge: true });
}

export function deleteExtraPerson(pid) {
  return deleteDoc(doc(db, 'people_extra', pid));
}

// Admin only: Near You admin calls (POST /api/admin/near). Throws with .status (0 when unreachable) and .code.
export async function nearAdmin(body) {
  const token = await getToken();
  if (!token) throw Object.assign(new Error('Please sign in again.'), { status: 401 });
  let response;
  try {
    response = await fetch('/api/admin/near', { method: 'POST', cache: 'no-store', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw Object.assign(new Error('Could not reach Near You.'), { status: 0 });
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) throw Object.assign(new Error(data.error || `Request failed (${response.status}).`), { status: response.status, code: data.error });
  return data;
}
