// Who uploaded what, read on the server so nobody has to open the site first.
import { getJson, listAll } from './store.js';

const UID = /^[A-Za-z0-9_-]{1,128}$/;

// photo id -> uploader uid, for approved catalog entries. The catalog's own `uploader` wins; the per-user status
// files the scan writes fill in entries that lost it.
export async function ownersOf(store, catalog) {
  const live = new Map(catalog.filter((entry) => entry?.id && !entry.pending).map((entry) => [entry.id, entry]));
  const owners = new Map();
  for (const { key } of await listAll(store, 'status/uploads/')) {
    const uid = key.match(/^status\/uploads\/([^/]+)\.json$/)?.[1];
    if (!uid || !UID.test(uid)) continue;
    const status = await getJson(store, key, {});
    for (const item of Array.isArray(status.items) ? status.items : []) {
      if (item?.state === 'live' && live.has(item.photo)) owners.set(item.photo, uid);
    }
  }
  for (const [id, entry] of live) {
    if (typeof entry.uploader === 'string' && UID.test(entry.uploader)) owners.set(id, entry.uploader);
  }
  return owners;
}

// {pid, label} from the user's profile, read with the service account (the rules hide other profiles from students).
// null when there is no profile. Throws when Firestore cannot be read.
export async function uploaderProfile(db, uid) {
  const profile = await db.get(`users/${uid}`);
  if (!profile) return null;
  const regno = /^\d{1,20}$/.test(profile.regno ?? '') ? profile.regno : '';
  const pid = regno ? `S${regno}` : '';
  const label = pid ? '' : String(profile.email ?? '').split('@')[0].replace(/[^\w.+-]/g, '').slice(0, 64);
  return pid || label ? { pid, label } : null;
}
