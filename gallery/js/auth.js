// Google sign-in, student identity, approval status and admin check. Firebase modular SDK from pinned gstatic URLs.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth, onAuthStateChanged, signInWithPopup, signOut as fbSignOut, GoogleAuthProvider,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import { firebaseConfig } from './firebase-config.js';
import { API } from './config.js';
import { clearSavedData } from './datacache.js';

const app = initializeApp(firebaseConfig); // other modules reach the same app via getApp()
const auth = getAuth(app);
// Firestore is only needed for a first sign-in (creating users/{uid}); it loads on demand so it stays off the startup path.
let fsLoad;
const fs = () => (fsLoad ||= import('https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js').then((m) => ({ ...m, db: m.getFirestore(app) })));
const STUDENT = /^rkmv(\d+)@gmail\.com$/;

export function onUser(cb) {
  return onAuthStateChanged(auth, cb); // returns the unsubscribe function
}

export function signIn() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  return signInWithPopup(auth, provider);
}

export async function signOut() {
  // The next person on this device must not find the gallery data. A failed wipe must not keep anyone signed in.
  try { await clearSavedData(); } catch { /* sign out anyway */ }
  return fbSignOut(auth);
}

export function currentUid() {
  return auth.currentUser?.uid ?? null;
}

// Fresh Firebase ID token for the signed-in user, or null. Sent as the Bearer token on /api/* calls.
export async function getToken() {
  const u = auth.currentUser;
  return u ? u.getIdToken() : null;
}

// {uid, status, ...} from users/{uid}, creating it on first sign-in (roster membership is the gate).
// New users start 'pending' while meta/config says approval is 'admin', otherwise 'approved'.
// Returns null when the account is neither a verified student on the roster nor an invited guest.
// Not cached: the sign-in gate re-reads it on "Check again", so an approval shows up without a reload.
export async function currentProfile() {
  const u = auth.currentUser;
  if (!u || !u.emailVerified || !u.email) return null;
  const { db, doc, getDoc, setDoc, serverTimestamp } = await fs();
  const ref = doc(db, 'users', u.uid);
  const snap = await getDoc(ref);
  if (snap.exists()) return { uid: u.uid, ...snap.data() };
  const email = u.email.toLowerCase();
  const regno = STUDENT.exec(email)?.[1] ?? '';
  const entry = await getDoc(regno ? doc(db, 'roster', regno) : doc(db, 'guests', email));
  if (!entry.exists()) return null;
  let status = 'approved';
  try {
    const config = await getDoc(doc(db, 'meta', 'config'));
    if (config.exists() && config.data().approval === 'admin') status = 'pending';
  } catch { /* unreadable config counts as automatic approval */ }
  const profile = { email: u.email, regno, pid: regno ? entry.data().pid : '', status, createdAt: serverTimestamp() };
  await setDoc(ref, profile);
  return { uid: u.uid, ...profile };
}

// Asks the Function (GET /api/me) for {admin, status, exists, regno}: the server has already verified the token and read
// users/{uid} over REST, so this one call can settle access. null on any failure.
export async function fetchMe() {
  const token = await getToken();
  if (!token) return null;
  try {
    const r = await fetch(`${API}/me`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) }); // a cold or hung Function must not hold the sign-in screen
    const j = await r.json().catch(() => ({}));
    return r.ok && j.ok === true ? j : null;
  } catch {
    return null;
  }
}

// Whether the signed-in user is an admin. Any failure means not admin.
export async function isAdmin() {
  return (await fetchMe())?.admin === true;
}
