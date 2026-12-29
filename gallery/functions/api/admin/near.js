// Admin: replace the Near You member list, or block and unblock one member.
import { requireAdmin, errorResponse } from '../../_shared/auth.js';
import { callNear, guard, pick, readBody } from '../../_shared/near.js';

const ACTIONS = { roster: ['people'], block: ['regno', 'blocked'] };
const ADMIN_LIMIT = 1024 * 1024;

export function onRequestPost({ request, env }) {
  return guard(async () => {
    const auth = await requireAdmin(request, env);
    if (auth.response) return auth.response;
    const { body, response } = await readBody(request, ADMIN_LIMIT);
    if (response) return response;
    const { action } = body;
    if (typeof action !== 'string' || !Object.hasOwn(ACTIONS, action)) return errorResponse(400, 'bad_request');
    return callNear(env, `/${action}`, pick(body, ACTIONS[action]));
  });
}
