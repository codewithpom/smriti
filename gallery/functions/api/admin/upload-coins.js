// POST /api/admin/upload-coins: pays the upload reward for every approved upload that has not been paid yet.
// Safe to run again: the Hub pays each (uploader, photo) once. No daily limit applies to this catch-up.
import { requireAdmin, errorResponse, jsonResponse } from '../../_shared/auth.js';
import { storage, getJson } from '../../_shared/store.js';
import { firestoreDb } from '../../_shared/firestore.js';
import { ownersOf, uploaderProfile } from '../../_shared/uploads.js';
import { awardMany } from '../../_shared/live.js';

export async function onRequestPost({ request, env }) {
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!env.HUB) return errorResponse(501, 'not_configured');
  let owners;
  try {
    const store = storage(env);
    const catalog = await getJson(store, 'state/catalog.json');
    if (!Array.isArray(catalog)) return errorResponse(503, 'storage_unavailable');
    owners = await ownersOf(store, catalog);
  } catch {
    return errorResponse(503, 'storage_unavailable');
  }
  const byUid = new Map();
  for (const [photo, uid] of owners) byUid.set(uid, [...(byUid.get(uid) ?? []), `upload:${photo}`]);
  const people = [];
  for (const [uid, keys] of byUid) {
    let profile = null;
    try { profile = await uploaderProfile(firestoreDb(env), uid); } catch { /* still paid; the name follows later */ }
    const paid = await awardMany(env, uid, keys, 'upload', { backfill: true, ...profile });
    people.push({ pid: profile?.pid ?? '', photos: keys.length, coins: paid });
  }
  return jsonResponse({ ok: true, people });
}
