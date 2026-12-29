// Public: for someone signed out on a borrowed phone. The Near object does all the checking; nothing
// here may call Google, Firestore or photo storage.
import { errorResponse } from '../../_shared/auth.js';
import { callNear, guard, pick, readBody } from '../../_shared/near.js';

const STEPS = { login: ['who', 'password'], near: ['token', 'lat', 'lon'], end: ['token'] };

export function onRequestPost({ request, env }) {
  return guard(async () => {
    const { body, response } = await readBody(request);
    if (response) return response;
    const { step } = body;
    if (typeof step !== 'string' || !Object.hasOwn(STEPS, step)) return errorResponse(400, 'bad_request');
    const sent = pick(body, STEPS[step]);
    if (step === 'login') sent.ip = request.headers.get('cf-connecting-ip') ?? '';
    return callNear(env, `/${step}`, sent);
  });
}
