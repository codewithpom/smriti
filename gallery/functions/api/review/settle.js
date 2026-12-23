// Settles review questions. A student calls it after voting ({qid}); the admin dashboard calls it to decide a question
// ({qid, answer}), approve an added person ({pid}) or run the one-off full pass ({all: true}).
import { requireApproved, requireAdmin, errorResponse, jsonResponse } from '../../_shared/auth.js';
import { firestoreDb } from '../../_shared/firestore.js';
import { storage, getJson, putJson } from '../../_shared/store.js';
import { requestScan } from '../../_shared/github.js';
import { award } from '../../_shared/live.js';
import { settleQuestion, overrideQuestion, settlePerson, settleAll } from '../../_shared/settle.js';

const MAX_BYTES = 1024;
const QID = /^(f[A-Za-z0-9:_.-]{1,40}|c[0-9]{1,6}|s[A-Za-z0-9_.-]{1,40})$/;
const ANSWER = /^[A-Za-z0-9_.:-]{1,64}$/;
const PID = /^(S[0-9]{4,6}|STAFF_N_[a-z0-9_]{1,40})$/;
const QUESTIONS_TTL_MS = 5 * 60 * 1000;
// People and answers already update live. The scan only refreshes photo counts, so corrections can share a run,
// and the daily run picks up anything left.
const SCAN_GAP_MS = 3 * 60 * 60 * 1000;
let questionsCache;
let questionsExpiry = 0;

const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);

async function loadQuestions(env) {
  if (questionsCache && Date.now() < questionsExpiry) return questionsCache;
  const questions = await getJson(storage(env), 'data/questions.json');
  if (!Array.isArray(questions)) throw new Error('questions_unavailable'); // never cache a failed read
  questionsCache = questions;
  questionsExpiry = Date.now() + QUESTIONS_TTL_MS;
  return questions;
}

// One file per settle call, so two calls at once cannot overwrite each other.
async function queue(env, corrections) {
  const key = `review/corrections/${String(Date.now()).padStart(13, '0')}-${crypto.randomUUID()}.json`;
  await putJson(storage(env), key, corrections);
  try { await requestScan(env, {}, { minGapMs: SCAN_GAP_MS }); } catch { /* the file is saved; the next scan picks it up */ }
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const text = await request.text();
  let body = null;
  try { body = text.length <= MAX_BYTES ? JSON.parse(text) : null; } catch { /* rejected after the sign-in check */ }
  const shape = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body).sort().join() : '';
  const auth = shape === 'qid' ? await requireApproved(request, env) : await requireAdmin(request, env);
  if (auth.response) return auth.response;

  const valid = (shape === 'qid' && matches(body.qid, QID))
    || (shape === 'answer,qid' && matches(body.qid, QID) && matches(body.answer, ANSWER))
    || (shape === 'pid' && matches(body.pid, PID))
    || (shape === 'all' && body.all === true);
  if (!valid) return errorResponse(400, 'invalid_request');

  try {
    const deps = {
      db: firestoreDb(env),
      loadQuestions: () => loadQuestions(env),
      queue: (corrections) => queue(env, corrections),
    };
    const { email, uid } = auth.user;
    let result;
    if (shape === 'qid') {
      result = await settleQuestion(deps, { qid: body.qid, uid });
      // Paid once per question, and only when the vote is really stored: undoing and answering again earns nothing.
      if (result.voted) {
        const paying = award(env, uid, `review:${body.qid}`, 'review');
        if (typeof context.waitUntil === 'function') context.waitUntil(paying);
        else await paying;
      }
    } else if (shape === 'answer,qid') result = await overrideQuestion(deps, { qid: body.qid, answer: body.answer, email });
    else if (shape === 'pid') result = await settlePerson(deps, { pid: body.pid, email });
    else result = await settleAll(deps);
    return jsonResponse({ ok: true, ...result });
  } catch (error) {
    if (error.message === 'not_found') return errorResponse(404, 'not_found');
    if (['firestore_not_configured', 'firestore_unavailable'].includes(error.message)) return errorResponse(503, error.message);
    return errorResponse(503, 'settle_failed');
  }
}

export function resetQuestionsCache() { questionsCache = undefined; questionsExpiry = 0; }
