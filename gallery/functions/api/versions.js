// GET /api/versions: the current version of each data file, so a browser downloads only what changed.
import { requireApproved, errorResponse, jsonResponse } from '../_shared/auth.js';
import { dataVersions } from '../_shared/datafiles.js';

export async function onRequestGet({ request, env }) {
  const auth = await requireApproved(request, env);
  if (auth.response) return auth.response;
  const versions = dataVersions(env);
  if (!versions.size) return errorResponse(404, 'not_available');
  return jsonResponse({ ok: true, files: Object.fromEntries(versions) }, 200, { 'cache-control': 'private, no-store' });
}
