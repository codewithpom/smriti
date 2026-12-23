// Closes review questions on the server as soon as the votes (or an admin) decide them, so nobody has to run the
// tally by hand. Same vote rule as js/views/admin.js. Everything outside is injected: {db, loadQuestions, queue}.
const STUDENT = /^S[0-9]{4,6}$/;
const STAFF = /^STAFF_N_[a-z0-9_]{1,40}$/;

const usableVotes = (votes) => votes.filter((vote) => vote.answer !== 'skip');
const overrideAnswer = (override) => (override?.answer && override.answer !== 'skip' ? override.answer : null);
const faceKeys = (q) => (q.type === 'cluster' ? q.faces : [`${q.photo}:${q.i}`]);

// voters is a Map of uid to the approved profile. q may be null, which assumes every self-claim counts double: an upper
// bound that says whether the question file is worth loading.
function count(q, votes, voters) {
  const weights = new Map();
  for (const vote of votes) {
    const voter = voters.get(vote.uid);
    if (!voter) continue;
    const claim = voter.pid === vote.answer && (!q || (q.type !== 'scene' && (q.cands || []).includes(voter.pid)));
    weights.set(vote.answer, (weights.get(vote.answer) || 0) + (claim ? 2 : 1));
  }
  const ranked = [...weights].sort((a, b) => b[1] - a[1]);
  const [answer, top = 0] = ranked[0] || [];
  const second = ranked[1]?.[1] || 0;
  const total = ranked.reduce((sum, [, weight]) => sum + weight, 0);
  return { answer, top, total, settled: top >= 3 && top >= 2 * second };
}

// Queues the corrections first and marks progress last, so anything that fails can simply be retried.
// decisions: [{q, answer, explicit}] (explicit = an admin chose it). approve: ids an admin approved directly.
async function apply(deps, decisions, { approve = [], disputed = [], extraSets = [] } = {}) {
  const { db } = deps;
  const ids = [...new Set([...approve, ...decisions.map((d) => d.answer)])];
  const paths = ids.flatMap((id) => {
    if (STUDENT.test(id)) return [`people_extra/${id}`];
    if (STAFF.test(id)) return [`staff_extra/${id}`];
    return [];
  });
  const docs = paths.length ? await db.getMany(paths) : {};
  const chosen = new Set([...approve, ...decisions.filter((d) => d.explicit).map((d) => d.answer)]);

  const faces = {};
  const scenes = {};
  for (const { q, answer } of decisions) {
    // A staff name the admin hid must not come back through old votes.
    if (docs[`staff_extra/${answer}`]?.status === 'hidden' && !chosen.has(answer)) continue;
    if (q.type === 'scene') scenes[q.photo] = answer;
    else for (const key of faceKeys(q)) faces[key] = answer;
  }

  const students = [];
  const staff = [];
  const statuses = new Map();
  const people = [];
  const used = new Set(Object.values(faces));
  for (const id of ids) {
    const student = docs[`people_extra/${id}`];
    const member = docs[`staff_extra/${id}`];
    if (student) {
      students.push({ reg_no: student.reg_no, name: student.name, batch: student.batch });
      people.push(id);
      if (student.status !== 'approved') statuses.set(`people_extra/${id}`, 'approved');
    }
    if (member && (chosen.has(id) || (member.status !== 'hidden' && used.has(id)))) {
      staff.push({ id, name: member.name });
      people.push(id); // Marked like students, or every visit to New people would settle them again.
      if (member.status !== 'confirmed') statuses.set(`staff_extra/${id}`, 'confirmed');
    }
  }

  // A staff name added on a question that then settled on someone else was a wrong guess.
  for (const { q } of decisions) {
    if (q.type === 'scene') continue;
    for (const member of await db.query('staff_extra', 'qid', q.id)) {
      if (member.status === 'live' && !used.has(member.id) && !chosen.has(member.id)) statuses.set(`staff_extra/${member.id}`, 'hidden');
    }
  }

  if (decisions.length || students.length || staff.length) {
    await deps.queue({
      faces,
      scenes,
      skipped: [],
      history: [],
      ...(students.length && { students }),
      ...(staff.length && { staff }),
    });
  }
  for (const [path, status] of statuses) await db.merge(path, [[['status'], status]]);

  const settled = decisions.map((d) => d.q.id);
  const sets = [
    ...settled.map((id) => [['settled', id], true]),
    ...people.map((id) => [['people', id], true]),
    ...extraSets,
    [['updatedAt'], new Date()],
  ];
  await db.merge('meta/progress', sets, { union: { disputed }, remove: { disputed: settled } });
  return settled;
}

export async function settleQuestion(deps, { qid, uid }) {
  const { db } = deps;
  const votes = usableVotes(await db.query('votes', 'qid', qid));
  const voted = votes.some((vote) => vote.uid === uid);
  const result = (settled) => ({ voted, settled });
  if (votes.length < 2) return result(false);

  const users = await db.getMany([...new Set(votes.map((vote) => `users/${vote.uid}`))]);
  const voters = new Map(votes
    .filter((vote) => users[`users/${vote.uid}`]?.status === 'approved')
    .map((vote) => [vote.uid, users[`users/${vote.uid}`]]));
  const progress = await db.get('meta/progress');
  if (progress?.settled?.[qid]) return result(true);
  const override = overrideAnswer(await db.get(`overrides/${qid}`));
  const bound = count(null, votes, voters);
  if (!override && bound.top < 3 && bound.total < 5) return result(false);

  const q = (await deps.loadQuestions()).find((question) => question.id === qid);
  if (!q) return result(false);
  const tallied = count(q, votes, voters);
  if (override || tallied.settled) {
    await apply(deps, [{ q, answer: override ?? tallied.answer, explicit: !!override }]);
    return result(true);
  }
  if (tallied.total >= 5 && !progress?.disputed?.includes(qid)) {
    await db.merge('meta/progress', [[['updatedAt'], new Date()]], { union: { disputed: [qid] } });
  }
  return result(false);
}

export async function overrideQuestion(deps, { qid, answer, email }) {
  const q = (await deps.loadQuestions()).find((question) => question.id === qid);
  if (!q) throw new Error('not_found');
  await deps.db.merge(`overrides/${qid}`, [
    [['qid'], qid],
    [['answer'], answer],
    [['adminEmail'], email],
    [['ts'], new Date()],
  ]);
  if (!overrideAnswer({ answer })) return { settled: false };
  await apply(deps, [{ q, answer, explicit: true }]);
  return { settled: true };
}

export async function settlePerson(deps, { pid }) {
  const { db } = deps;
  const path = STAFF.test(pid) ? `staff_extra/${pid}` : `people_extra/${pid}`;
  const person = await db.get(path);
  if (!person) throw new Error('not_found');

  // Whoever added this person already said which questions show them; the approval vouches for those answers.
  const mine = person.addedBy ? (await db.query('votes', 'answer', pid)).filter((vote) => vote.uid === person.addedBy) : [];
  let decisions = [];
  if (mine.length) {
    const progress = await db.get('meta/progress');
    const open = mine.filter((vote) => !progress?.settled?.[vote.qid]);
    const overrides = await db.getMany(open.map((vote) => `overrides/${vote.qid}`));
    const questions = open.length ? await deps.loadQuestions() : [];
    decisions = open
      .filter((vote) => [null, pid].includes(overrideAnswer(overrides[`overrides/${vote.qid}`])))
      .map((vote) => ({ q: questions.find((question) => question.id === vote.qid), answer: pid }))
      .filter((decision) => decision.q && decision.q.type !== 'scene');
  }
  return { settled: await apply(deps, decisions, { approve: [pid] }) };
}

// One pass over everything, for votes cast before settling was automatic. It reads whole collections: admin only.
export async function settleAll(deps) {
  const { db } = deps;
  const [votes, users, overrides, students, staff, progress, questions] = await Promise.all([
    db.list('votes'),
    db.list('users'),
    db.list('overrides'),
    db.list('people_extra'),
    db.list('staff_extra'),
    db.get('meta/progress'),
    deps.loadQuestions(),
  ]);
  const voters = new Map(users.filter((user) => user.status === 'approved').map((user) => [user.id, user]));
  const answers = new Map(overrides.map((override) => [override.id, overrideAnswer(override)]));
  const approved = [
    ...students.filter((person) => person.status === 'approved'),
    ...staff.filter((person) => person.status === 'confirmed'),
  ];
  const addedBy = new Map(approved.map((person) => [person.id, person.addedBy]));
  const byQuestion = new Map();
  for (const vote of usableVotes(votes)) {
    if (!byQuestion.has(vote.qid)) byQuestion.set(vote.qid, []);
    byQuestion.get(vote.qid).push(vote);
  }

  const decisions = [];
  const disputed = [];
  for (const q of questions) {
    if (progress?.settled?.[q.id]) continue;
    const cast = byQuestion.get(q.id) ?? [];
    const override = answers.get(q.id);
    const vouched = q.type === 'scene' ? null : cast.find((vote) => addedBy.get(vote.answer) === vote.uid);
    const tallied = count(q, cast, voters);
    if (override) decisions.push({ q, answer: override, explicit: true });
    else if (vouched) decisions.push({ q, answer: vouched.answer });
    else if (tallied.settled) decisions.push({ q, answer: tallied.answer });
    else if (tallied.total >= 5) disputed.push(q.id);
  }
  const settled = await apply(deps, decisions, {
    approve: approved.map((person) => person.id),
    disputed,
    extraSets: [[['fullTally'], true]],
  });
  return { settled };
}
