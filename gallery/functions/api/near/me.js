// A student's own Near You entry. Who they are comes only from the verified token.
import { requireApproved, errorResponse } from '../../_shared/auth.js';
import { callNear, guard, pick, readBody } from '../../_shared/near.js';

const PROFILE = ['phone', 'parentPhone', 'parentOk', 'instagram', 'places', 'trusted', 'password'];

function asMember({ request, env }, work) {
  return guard(async () => {
    const auth = await requireApproved(request, env);
    if (auth.response) return auth.response;
    const { regno, email } = auth.user;
    return regno ? work({ regno, email }) : errorResponse(403, 'not_member');
  });
}

export const onRequestGet = (context) => asMember(context, ({ regno }) => callNear(context.env, '/me', { regno }));

export const onRequestPut = (context) => asMember(context, async ({ regno, email }) => {
  const { body, response } = await readBody(context.request);
  return response ?? callNear(context.env, '/save', { regno, email, profile: pick(body, PROFILE) });
});

export const onRequestDelete = (context) => asMember(context, ({ regno }) => callNear(context.env, '/forget', { regno }));
