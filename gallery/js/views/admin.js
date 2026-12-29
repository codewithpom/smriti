import { el, imgUrl } from '../util.js';
import { getToken, isAdmin, currentProfile } from '../auth.js';
import { getProgress, listAllVotes, listOverrides, listUsers, setUserStatus, seedRoster, addRoster, approveUsers, listExtraPeople, updateExtraPerson, deleteExtraPerson, approveExtraPerson, getApprovalMode, setApprovalMode, listExtraStaff, setExtraStaffStatus, deleteExtraStaff, nearAdmin } from '../admin-data.js';
import { load as loadStore } from '../store.js';
import { NEAR_BATCH } from '../config.js';
import { nearRoster } from '../near-roster.js';
import { settle } from '../votes.js';

const TABS = ['Users', 'Disputes', 'Uploads', 'Ingest', 'Stats', 'New people', 'Export'];
// Crowd answers become the corrections file, and staff added from Review are checked against them.
// A new name is confirmed when an answer settles on it, and hidden when its own question settles on something else.
export function buildCorrections(questions, result, overrides, staff) {
  const faces = { ...result.faces }, scenes = { ...result.scenes };
  for (const q of questions) {
    const answer = overrides[q.id];
    if (!answer || answer === 'skip') continue;
    if (q.type === 'scene') scenes[q.photo] = answer;
    else for (const key of q.type === 'cluster' ? q.faces : [`${q.photo}:${q.i}`]) faces[key] = answer;
  }
  const answerFor = (q) => (q.type === 'scene' ? scenes[q.photo] : faces[q.type === 'cluster' ? q.faces[0] : `${q.photo}:${q.i}`]);
  const changes = {};
  for (const s of staff) {
    if (s.status !== 'live') continue;
    const source = questions.find((q) => q.id === s.qid);
    if (Object.values(faces).includes(s.id)) changes[s.id] = 'confirmed';
    else if (source && answerFor(source)) changes[s.id] = 'hidden';
  }
  const hidden = new Set(staff.filter((s) => (changes[s.id] || s.status) === 'hidden').map((s) => s.id));
  for (const [key, value] of Object.entries(faces)) if (hidden.has(value)) delete faces[key];
  const used = new Set(Object.values(faces));
  return { corrections: { faces, scenes, skipped: [], history: [], staff: staff.filter((s) => used.has(s.id)).map(({ id, name }) => ({ id, name })) }, changes };
}

const api = async (path, options = {}) => {
  const token = await getToken();
  if (!token) throw new Error('Please sign in again.');
  const response = await fetch(`/api/admin/${path}`, { ...options, headers: { authorization: `Bearer ${token}`, ...(options.body ? { 'content-type': 'application/json' } : {}), ...options.headers } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
};

export function tally(questions, votes, users) {
  const approved = new Map(users.filter((u) => u.status === 'approved').map((u) => [u.uid, u]));
  const settled = {}, disputed = [], faces = {}, scenes = {};
  for (const q of questions) {
    const weights = new Map();
    for (const vote of votes.filter((v) => v.qid === q.id && v.answer !== 'skip' && approved.has(v.uid))) {
      const voter = approved.get(vote.uid);
      const weight = (q.type === 'face' || q.type === 'cluster') && voter.pid === vote.answer && (q.cands || []).includes(voter.pid) ? 2 : 1;
      weights.set(vote.answer, (weights.get(vote.answer) || 0) + weight);
    }
    const ranked = [...weights].sort((a, b) => b[1] - a[1]);
    const [answer, top = 0] = ranked[0] || [];
    const second = ranked[1]?.[1] || 0;
    if (top >= 3 && top >= 2 * second) {
      settled[q.id] = true;
      if (q.type === 'scene') scenes[q.photo] = answer;
      else if (answer !== 'none') for (const key of q.type === 'cluster' ? q.faces : [`${q.photo}:${q.i}`]) faces[key] = answer;
      else for (const key of q.type === 'cluster' ? q.faces : [`${q.photo}:${q.i}`]) faces[key] = 'none';
    } else if ([...weights.values()].reduce((a, n) => a + n, 0) >= 5) disputed.push(q.id);
  }
  return { faces, scenes, skipped: [], history: [], settled, disputed };
}

export function mount(root, ctx) {
  let tab = 'Users';
  let settling = false, settledAll = false;
  const catchUpLine = el('p', { class: 'muted small', role: 'status', 'aria-live': 'polite' });
  const uploadObjectUrls = new Set();
  const status = el('p', { class: 'admin-status muted', role: 'status', 'aria-live': 'polite' });
  const body = el('section', { class: 'admin-panel', id: 'admin-panel', role: 'tabpanel' });
  const nav = el('div', { class: 'admin-tabs', role: 'tablist', 'aria-label': 'Administration' });
  const buttons = TABS.map((name) => el('button', { type: 'button', role: 'tab', class: 'chip', 'aria-selected': 'false', 'aria-controls': 'admin-panel', onclick: () => { tab = name; render(); } }, name));
  nav.addEventListener('keydown', (e) => {
    const i = buttons.indexOf(document.activeElement), d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (i < 0 || !d) return;
    e.preventDefault(); buttons[(i + d + buttons.length) % buttons.length].focus();
  });
  nav.append(...buttons);
  root.append(el('div', { class: 'page-head' }, el('div', {}, el('h1', { text: 'Administration' }), el('p', { text: 'Manage review activity and export corrections.' }))), nav, status, body);

  const button = (text, action, cls = 'btn') => el('button', { type: 'button', class: cls, onclick: action }, text);
  const relative = (value) => {
    const minutes = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60000));
    if (!Number.isFinite(minutes)) return 'recently';
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
    return `${Math.floor(minutes / 1440)}d ago`;
  };
  const scanLine = (scan) => {
    if (scan?.holdReason === 'storage_migration') return 'Scans are paused for storage migration; uploads remain queued.';
    if (scan?.state === 'queued') return 'Processing will start shortly';
    if (scan?.state === 'running') return `Processing: ${scan.stage || 'working'} (step ${scan.step || 1} of ${scan.steps || 1})`;
    if (scan?.state === 'done') return `Last processed ${relative(scan.finishedAt || scan.updatedAt || scan.createdAt)}`;
    if (scan?.state === 'failed') return 'Processing failed, an admin has been notified';
    return 'No processing run is active.';
  };
  const adminMine = async () => {
    const token = await getToken();
    const response = await fetch('/api/uploads/mine', { headers: { authorization: `Bearer ${token}` } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not load processing status.');
    return data;
  };
  async function render() {
    for (const url of uploadObjectUrls) URL.revokeObjectURL(url);
    uploadObjectUrls.clear();
    buttons.forEach((b, i) => { b.setAttribute('aria-selected', String(TABS[i] === tab)); b.tabIndex = TABS[i] === tab ? 0 : -1; });
    body.replaceChildren(); status.textContent = 'Loading…';
    try {
      if (!(await isAdmin())) throw new Error('Administrator access is required.');
      await currentProfile();
      if (tab === 'Uploads') await uploads();
      else if (tab === 'Ingest') await ingest();
      else if (tab === 'Users') await users();
      else if (tab === 'Disputes') await disputes();
      else if (tab === 'New people') await newPeople();
      else if (tab === 'Stats') await stats();
      else await exportPanel();
      status.textContent = '';
    } catch (error) { status.textContent = error.message || 'Could not load administration data.'; }
  }
  async function users() {
    const list = await listUsers();
    const pending = list.filter((u) => u.status === 'pending');
    const mode = await getApprovalMode();
    const toggle = button(mode === 'admin' ? 'Approval: admin approves new students' : 'Approval: automatic (roster is the gate)', async () => {
      const next = mode === 'admin' ? 'auto' : 'admin';
      try {
        await setApprovalMode(next);
        await render();
        status.textContent = next === 'admin' ? 'New students will wait for your approval.' : 'New students are approved automatically.'; // after render, which clears status
      } catch (e) { status.textContent = e.message; }
    }, 'btn btn-quiet');
    let armed = false;
    const approveAll = button(`Approve all pending (${pending.length})`, async () => {
      if (!pending.length) return;
      if (!armed) { armed = true; approveAll.textContent = `Click again to approve ${pending.length} users`; return; }
      try {
        await approveUsers(pending.map((u) => u.uid));
        const failed = await syncNear(pending, false);
        status.textContent = `${pending.length} users approved.`; await render(); applyNear(failed, `${pending.length} users approved`);
      }
      catch (e) { status.textContent = e.message; }
    });
    const nearBtn = button(`Update ${NEAR_BATCH} list`, async () => {
      nearBtn.disabled = true;
      try {
        await loadStore();
        const people = nearRoster(ctx.store.people, ctx.store.graph.edges, NEAR_BATCH);
        const result = await nearAdmin({ action: 'roster', people });
        status.textContent = `Near You list updated: ${result.people ?? people.length} people in ${NEAR_BATCH}.`;
      } catch (e) {
        status.textContent = e.status === 501 ? 'Near You is switched off, so nothing was changed.' : `Near You list was not updated. ${e.message} Try again.`;
      } finally { nearBtn.disabled = false; }
    }, 'btn btn-quiet');
    const seed = button('Import roster from gallery data', async () => {
      try {
        const token = await getToken();
        const r = await fetch('/api/data/people', { headers: { authorization: `Bearer ${token}` } });
        if (!r.ok) throw new Error(`Could not load the people list (${r.status}).`);
        status.textContent = `Roster imported: ${await seedRoster(await r.json())} students.`;
      } catch (e) { status.textContent = e.message; }
    }, 'btn btn-quiet');
    const emails = el('textarea', { class: 'input', rows: '3', 'aria-label': 'Emails to add', placeholder: 'rkmv1234@gmail.com, rkmv5678@gmail.com' });
    const addBtn = button('Add students', async () => {
      try {
        const { added, skipped } = await addRoster(emails.value);
        status.textContent = `${added} account${added === 1 ? '' : 's'} can now sign in.${skipped ? ` Skipped ${skipped} that are not email addresses.` : ''}`;
        if (added) emails.value = '';
      } catch (e) { status.textContent = e.message; }
    });
    body.append(el('h2', { text: 'Users' }), toggle, el('div', { class: 'rv-actions' }, seed, nearBtn, approveAll),
      el('label', { class: 'muted small', text: 'Add students or invited emails (one per line, or comma-separated)' }), emails, el('div', { class: 'rv-actions' }, addBtn), el('ul', { class: 'plain admin-list' }, list.map((u) => el('li', {},
      el('span', { class: 'admin-main' }, el('strong', { text: u.email || u.uid }), el('span', { class: 'muted small', text: `${u.pid || ''} · ${u.status}` })),
      u.status !== 'approved' && button('Approve', () => changeUser(u, 'approved')),
      u.status !== 'blocked' && button('Block', () => changeUser(u, 'blocked'), 'btn btn-quiet'),
      // Always there, so a failed Near You update can be repeated after a reload.
      u.status === 'blocked' && regnoOf(u) && button('Block in Near You again', async () => {
        const failed = await syncNear([u], true);
        status.textContent = 'Blocked in Near You.';
        applyNear(failed, 'Still blocked in the gallery');
      }, 'btn btn-quiet')))));
  }
  async function changeUser(user, statusValue) {
    // Numbers of others are closed first, and opened last.
    const blocking = statusValue === 'blocked';
    let failed = blocking ? await syncNear([user], true) : [];
    try { await setUserStatus(user.uid, statusValue); }
    catch (e) { status.textContent = e.message; applyNear(failed, e.message); return; }
    if (!blocking) failed = await syncNear([user], false);
    await render();
    status.textContent = 'User updated.';
    applyNear(failed);
  }
  // Registration number of a student account: the saved profile first, else the rkmv address. Guests have none.
  const regnoOf = (u) => u.regno || /^rkmv(\d+)@gmail\.com$/.exec(String(u.email || '').toLowerCase())?.[1] || '';
  // Mirrors block state into Near You. Returns {u, blocked} for each user it could not update.
  // A 501 means Near You is switched off, which is not a failure.
  async function syncNear(list, blocked) {
    const failed = [];
    for (const u of list) {
      const regno = regnoOf(u);
      if (!regno) continue;
      try { await nearAdmin({ action: 'block', regno, blocked }); }
      catch (e) { if (e.status !== 501) failed.push({ u, blocked }); }
    }
    return failed;
  }
  // Shows which users Near You missed, with a retry. `lead` is what the admin action did, e.g. "User updated".
  function applyNear(failed, lead = 'User updated') {
    if (!failed.length) return;
    const names = failed.map((f) => f.u.email || f.u.uid).join(', ');
    const retry = button('Try again', async () => {
      const still = [];
      for (const f of failed) still.push(...(await syncNear([f.u], f.blocked)));
      if (still.length) applyNear(still, lead);
      else status.textContent = 'Near You is updated.';
    });
    status.replaceChildren(`${lead}, but Near You was not updated for ${names}. `, retry);
  }
  async function disputes() {
    const [{ disputed = [] }, votes, overrides] = await Promise.all([getProgress(), listAllVotes(), listOverrides()]);
    const counts = new Map();
    for (const vote of votes) if (disputed.includes(vote.qid)) counts.set(vote.qid, (counts.get(vote.qid) || 0) + 1);
    body.append(el('h2', { text: 'Disputes' }));
    for (const qid of disputed) {
      const answer = el('input', { class: 'input', type: 'text', maxlength: '64', 'aria-label': `Chosen answer for ${qid}`, value: overrides[qid] || '' });
      body.append(el('article', { class: 'admin-row' }, el('strong', { text: qid }), el('span', { class: 'muted small', text: `${counts.get(qid) || 0} votes` }), answer,
        button('Set answer', () => setAnswer(qid, answer.value))));
    }
    if (!disputed.length) body.append(el('p', { class: 'muted', text: 'No disputed questions.' }));
  }
  async function setAnswer(qid, value) {
    if (!value) { status.textContent = 'Type an answer first.'; return; }
    const result = await settle({ qid, answer: value });
    if (!result.ok) { status.textContent = `Could not save the answer: ${result.data.error}`; return; }
    await render();
    status.textContent = 'Answer saved.';
  }
  // Approving goes through the server so open questions update too. The direct status write is the fallback.
  async function approveNew(id, fallback, done) {
    try {
      const result = await settle({ pid: id });
      if (!result.ok) await fallback();
      await render();
      status.textContent = result.ok ? done : `Approved, but open questions were not updated: ${result.data.error}`;
    } catch (e) { status.textContent = e.message; }
  }
  // Settles people approved earlier that the server has not handled yet, one at a time.
  async function catchUp(students) {
    if (settling) return;
    settling = true;
    try {
      const [progress, staff] = await Promise.all([getProgress(), listExtraStaff()]);
      const done = progress.people || {};
      const all = progress.fullTally !== true && !settledAll;
      // The full pass covers everyone approved so far, so nobody is settled twice.
      const waiting = all ? [] : [...students.filter((p) => p.status === 'approved'), ...staff.filter((s) => s.status === 'confirmed')].filter((p) => !done[p.id]);
      let failed = 0, error = '';
      for (const [i, person] of waiting.entries()) {
        catchUpLine.textContent = `Updating open questions: ${i + 1} of ${waiting.length}…`;
        const result = await settle({ pid: person.id });
        if (!result.ok) { failed++; error = result.data.error; }
      }
      if (all) {
        catchUpLine.textContent = 'Counting all votes…';
        const result = await settle({ all: true });
        if (result.ok) settledAll = true;
        else { failed++; error = result.data.error; }
      }
      if (failed) catchUpLine.textContent = `Some open questions were not updated: ${error}`;
      else catchUpLine.textContent = waiting.length || all ? 'Open questions are up to date.' : '';
    } catch (e) {
      catchUpLine.textContent = `Could not update open questions: ${e.message}`;
    } finally { settling = false; }
  }
  async function uploads() {
    const { items = [], queuedItems = [], queued = 0 } = await api('uploads');
    const users = await listUsers().catch(() => []);
    const userById = new Map(users.map(user => [user.uid, user]));
    body.append(el('h2', { text: 'Uploads' }));
    const groups = new Map();
    const ensureGroup = (uid) => {
      if (!groups.has(uid)) groups.set(uid, { items: [], queued: [] });
      return groups.get(uid);
    };
    for (const item of items) {
      const uid = item.uploader || item.uid || 'unknown';
      ensureGroup(uid).items.push(item);
    }
    for (const item of queuedItems) ensureGroup(item.uid || 'unknown').queued.push(item);
    for (const [uid, uploads] of groups) {
      const { items: reviewed, queued: raw } = uploads;
      const user = userById.get(uid);
      const label = user?.email || `Uploader ${uid.slice(0, 8)}`;
      const group = el('section', { class: 'admin-upload-group', 'aria-label': `${label} uploads` });
      const approveAll = uid === 'unknown' ? null : button(`Approve all ${reviewed.length + raw.length}`, () => approveUserUploads(uid), 'btn btn-primary');
      group.append(el('div', { class: 'admin-upload-heading' },
        el('div', {}, el('h3', { text: label }), el('span', { class: 'muted small', text: `${reviewed.length + raw.length} upload${reviewed.length + raw.length === 1 ? '' : 's'} · ${reviewed.length} processed, ${raw.length} queued` })),
        approveAll));
      for (const item of raw) {
        const preview = el('img', { class: 'admin-preview', alt: 'Queued upload preview', loading: 'lazy', decoding: 'async' });
        const loadPreview = button('Preview image', async () => {
          loadPreview.disabled = true;
          try {
            const token = await getToken();
            const response = await fetch(`/api/admin/upload-image?key=${encodeURIComponent(item.key)}`, { headers: { authorization: `Bearer ${token}` } });
            if (!response.ok) throw new Error(`Could not load image (${response.status}).`);
            const url = URL.createObjectURL(await response.blob());
            uploadObjectUrls.add(url);
            preview.src = url;
            loadPreview.textContent = 'Image loaded';
          } catch (error) { loadPreview.disabled = false; loadPreview.textContent = error.message; }
        });
        group.append(el('article', { class: 'admin-row' }, preview,
          el('span', { class: 'admin-main' }, el('strong', { text: `Queued ${relative(item.at)}` }), el('span', { class: 'muted small', text: 'Waiting for image processing' })),
          loadPreview));
      }
      for (const item of reviewed) {
        const faces = (item.faces || []).map((face) => {
          const person = ctx?.store?.people?.find((entry) => entry.id === (face.person || face.personId));
          return person?.name || 'Unknown person';
        });
        let armed = false;
        const reject = button('Reject', async () => {
          if (!armed) { armed = true; reject.textContent = 'Click again to reject'; return; }
          await moderate(item.photo, 'reject');
        }, 'btn btn-quiet');
        const full = imgUrl(item.web || item.thumb);
        group.append(el('article', { class: 'admin-row' },
          el('img', { class: 'admin-preview', src: imgUrl(item.thumb), alt: 'Upload thumbnail', loading: 'lazy', decoding: 'async' }),
          el('span', { class: 'admin-main' }, el('strong', { text: `Uploaded ${relative(item.at || item.createdAt || item.uploadedAt)}` }),
            el('span', { class: 'muted small', text: faces.length ? faces.join(', ') : 'No faces identified' }),
            item.dupOf && el('span', { class: 'pill', text: `Duplicate of ${item.dupOf}` }),
            el('details', { class: 'admin-upload-detail' }, el('summary', { text: 'View full image and details' }),
              el('img', { class: 'admin-upload-full', src: full, alt: `Full upload from ${label}`, loading: 'lazy', decoding: 'async' }),
              el('span', { class: 'muted small', text: `Photo ${item.photo} · ${faces.length} detected face${faces.length === 1 ? '' : 's'}` }))),
          button('Approve', () => moderate(item.photo, 'approve'), 'btn btn-primary'), reject));
      }
      body.append(group);
    }
    if (!items.length && !queuedItems.length && !queued) body.append(el('p', { class: 'muted', text: 'No uploads need review.' }));
  }
  async function approveUserUploads(uid) {
    try {
      const result = await api('uploads', { method: 'POST', body: JSON.stringify({ action: 'approve-user', uid }) });
      await render();
      status.textContent = `${result.approved} uploads approved. Queued images will be approved as the scan processes them.`;
    } catch (error) {
      status.textContent = error.message === 'no_uploads_to_approve' ? 'This user has no uploads waiting for review.' : error.message;
    }
  }
  async function moderate(photo, action) {
    try {
      await api('uploads', { method: 'POST', body: JSON.stringify({ photo, action }) });
      await render();
      status.textContent = action === 'approve' ? 'Approved. It will appear after the next processing run.' : 'Rejected.';
    } catch (e) { status.textContent = e.message; }
  }
  async function ingest() {
    const [cookies, run, mine, storage] = await Promise.all([api('fb-cookies').catch(() => ({})), api('scan').catch((e) => ({ error: e.message })), adminMine().catch(() => ({})), api('storage').catch(() => ({}))]);
    const processingLine = el('p', { class: 'muted', text: scanLine(mine.scan) });
    const refresh = button('Refresh', async () => { try { processingLine.textContent = scanLine((await adminMine()).scan); } catch (error) { status.textContent = error.message; } }, 'btn btn-quiet');
    const note = el('p', { class: 'muted small', text: 'Cookies are write-only: they are stored in the private bucket, used by the scan job, and never shown again. Use a throwaway account, not your own.' });
    const have = cookies.present ? `Saved (${cookies.bytes} bytes, ${cookies.updated ? new Date(cookies.updated).toLocaleString() : 'unknown date'}).` : 'No cookies saved.';
    const auto = 'Once cookies and the page address are saved, the page is checked automatically once a day. New photos wait for your approval under Uploads.';
    const noUrl = cookies.present && !cookies.hasUrl && 'The page address is missing, so nothing is checked. Add it below and save the cookies again.';
    const result = cookies.last;
    const when = result?.at ? new Date(result.at).toLocaleString() : '';
    const checked = result?.state === 'ok' ? `Last check ${when}: ${result.added} new photos.`
      : result?.state === 'failed' ? `Last check ${when} failed. The cookies have probably expired: paste fresh ones.` : '';
    const box = el('textarea', { class: 'input', rows: '5', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Facebook cookies', placeholder: 'Paste cookies.txt (Netscape) or the JSON export from a cookie extension' });
    const url = el('input', { class: 'input', type: 'url', autocomplete: 'off', 'aria-label': 'Facebook page photos URL', placeholder: 'https://www.facebook.com/<page>/photos' });
    const save = button('Save cookies', async () => {
      try {
        const res = await api('fb-cookies', { method: 'POST', body: JSON.stringify({ cookies: box.value, ...(url.value.trim() ? { pageUrl: url.value.trim() } : {}) }) });
        box.value = ''; await render(); status.textContent = `Saved ${res.count} Facebook cookies.`;
      } catch (e) { status.textContent = 'Could not save: check the cookies include the logged-in session (c_user and xs).'; }
    });
    let armed = false;
    const clear = button('Delete saved cookies', async () => {
      if (!armed) { armed = true; clear.textContent = 'Click again to delete'; return; }
      try { await api('fb-cookies', { method: 'DELETE' }); await render(); status.textContent = 'Cookies deleted.'; } catch (e) { status.textContent = e.message; }
    }, 'btn btn-quiet');
    const fetchFb = el('input', { type: 'checkbox', disabled: !cookies.present });
    const recluster = el('input', { type: 'checkbox' });
    const reembed = el('input', { type: 'checkbox' });
    const go = button('Run scan now', async () => {
      try {
        await api('scan', { method: 'POST', body: JSON.stringify({ fetchFacebook: fetchFb.checked, recluster: recluster.checked, reembed: reembed.checked }) });
        await render(); status.textContent = 'Scan started. It takes a while; refresh this tab to see progress.';
      } catch (e) { status.textContent = e.message === 'not_configured' ? 'Set GITHUB_DISPATCH_TOKEN and GITHUB_REPO first.'
        : e.message === 'scan_paused_for_storage_migration' ? 'Scans are paused while storage is being migrated. Uploads remain queued.' : e.message; }
    });
    const last = run.none ? 'No runs yet.' : run.error ? 'Run status unavailable.' : `Latest run: ${run.status}${run.conclusion ? ` (${run.conclusion})` : ''}${run.createdAt ? `, ${new Date(run.createdAt).toLocaleString()}` : ''}.`;
    const open = 'New faces that match nobody appear in Review as groups. Name a group once and every face in it is labelled.';
    body.append(el('h2', { text: 'Processing' }), processingLine, refresh, el('h2', { text: 'Facebook ingest' }), el('p', { class: 'muted small', text: auto }), note, el('p', { text: have }),
      noUrl && el('p', { text: noUrl }), checked && el('p', { class: 'muted', text: checked }), box,
      el('label', { class: 'muted small', text: 'Page photos URL (needed for the daily check, saved with the cookies)' }), url,
      el('div', { class: 'rv-actions' }, save, cookies.present && clear),
      el('h2', { text: 'Photo scan' }), el('p', { class: 'muted small', text: 'Runs on GitHub Actions: downloads new photos, finds faces, groups unknown faces into unnamed people, rebuilds the data.' }),
      el('label', { class: 'check' }, fetchFb, ' Fetch new Facebook photos first'),
      el('label', { class: 'check' }, recluster, ' Re-group unnamed faces from scratch'),
      el('label', { class: 'check' }, reembed, ' Re-run face recognition on every photo (needs R2 or Firebase Storage, slow)'),
      el('div', { class: 'rv-actions' }, go), el('p', { class: 'muted', text: last }),
      el('h2', { text: 'Unnamed people' }), el('p', { class: 'muted small', text: open }),
      el('a', { class: 'btn', href: '#/review' }, 'Name people in Review'));
    storagePanel(storage);
  }
  function storagePanel(data) {
    const backend = data.setting || data.binding || 'kv';
    const selected = el('input', { type: 'radio', name: 'storage', value: 'kv', checked: backend === 'kv' });
    const r2 = el('input', { type: 'radio', name: 'storage', value: 'r2', checked: backend === 'r2' });
    const firebaseReady = data.firebaseReady === true;
    const firebase = el('input', { type: 'radio', name: 'storage', value: 'firebase', checked: backend === 'firebase', disabled: !firebaseReady });
    const choices = el('fieldset', { class: 'storage-options' }, el('legend', { text: 'Storage' }),
      el('label', {}, selected, ' Workers KV: free, no card needed, 1 GB, about 1,000 writes a day, no original files kept'),
      el('label', {}, r2, ' R2: free up to 10 GB, needs a card on file, keeps original files'),
      el('label', {}, firebase, firebaseReady
        ? ' Firebase Storage: verified copy ready; selection changes the scanner target only'
        : ' Firebase Storage: available after a verified copy while scans are held'));
    const usage = data.usage || {};
    const note = el('p', { class: 'muted small', text: `${usage.keys ?? 0} keys \u00b7 ${(Number(usage.bytes || 0) / 1024 / 1024).toFixed(1)} MB` });
    const scanWarning = data.scanHeld
      ? el('p', { class: 'pill', text: data.setting && data.setting !== data.binding
        ? `Scans are paused. Scanner target is ${data.setting}; live uploads are accepted on ${data.binding} and queued.`
        : `Scans are paused for storage migration. Uploads are accepted on ${data.binding || 'the current store'} and queued.` })
      : data.setting && data.setting !== data.binding
        ? el('p', { class: 'pill', text: `Scanner targets ${data.setting}; live uploads still use ${data.binding}.` }) : null;
    const warnings = [scanWarning, data.uploadHeld
      ? el('p', { class: 'pill', text: 'New photo uploads are temporarily paused for the final storage sync.' }) : null].filter(Boolean);
    const next = el('div', { class: 'storage-next' });
    const switchButton = button('Switch storage', async () => {
      const target = choices.querySelector('input:checked')?.value;
      if (!target || target === backend) { status.textContent = 'Choose a different storage backend first.'; return; }
      try {
        await api('storage', { method: 'POST', body: JSON.stringify({ backend: target }) });
        if (target === 'firebase') {
          next.replaceChildren(el('p', { class: 'muted small', text: 'The verified migration is ready. This changes the scanner target, not the live upload route. Keep SCAN_HOLD enabled until the final delta and Pages cutover are complete.' }));
        } else {
          next.replaceChildren(el('p', { class: 'muted small', text: `The scanner target is now ${target.toUpperCase()}; the live upload route is still ${data.binding}. Complete the approved migration and cutover steps before changing the Pages binding.` }));
        }
        status.textContent = 'Scanner storage setting updated.';
      } catch (error) {
        status.textContent = error.message === 'not_configured' ? 'Set GITHUB_DISPATCH_TOKEN and GITHUB_REPO first.'
          : error.message === 'migration_not_ready' ? 'A verified Firebase copy is required before selecting this target.'
            : error.message === 'scan_hold_required' ? 'Pause scans before selecting Firebase.'
              : error.message === 'storage_not_configured' ? 'Configure the private Firebase bucket and service-account secret first.'
                : error.message;
      }
    }, 'btn btn-primary');
    switchButton.disabled = !data.configured;
    body.append(choices, note, ...warnings, switchButton, next);
  }
  async function stats() {
    const [list, votes] = await Promise.all([listUsers(), listAllVotes()]);
    const counts = new Map();
    votes.forEach((vote) => counts.set(vote.uid, (counts.get(vote.uid) || 0) + 1));
    body.append(el('h2', { text: 'Votes per student' }), el('ul', { class: 'plain admin-list' }, list.map((u) => el('li', {},
      el('span', { class: 'admin-main', text: u.email || u.uid }), el('span', { class: 'pill', text: String(counts.get(u.uid) || 0) })))))
  }
  async function newPeople() {
    const list = (await listExtraPeople()).sort((a, b) => a.reg_no.localeCompare(b.reg_no));
    body.append(el('h2', { text: 'New people' }), el('p', { class: 'muted small', text: 'New students are visible to everyone at once. Votes or an admin confirm them, and no download is needed. The download is only a manual backup.' }), catchUpLine);
    body.append(button('Download for the pipeline', () => {
      const data = list.filter((p) => p.status === 'approved').map(({ reg_no, name, batch }) => ({ reg_no, name, batch }));
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const link = el('a', { href: url, download: 'extra_people.json' });
      body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }));
    for (const p of list) {
      const name = el('input', { class: 'input', maxlength: '60', value: p.name, 'aria-label': `Name for ${p.reg_no}` });
      let armed = false;
      const remove = button('Delete', async () => {
        if (!armed) { armed = true; remove.textContent = 'Click again to delete'; return; }
        try { await deleteExtraPerson(p.id); await render(); }
        catch (e) { status.textContent = e.message; }
      }, 'btn btn-quiet');
      body.append(el('article', { class: 'admin-row' }, el('strong', { text: p.reg_no }), name,
        button('Save', async () => {
          try { await updateExtraPerson(p.id, name.value); p.name = name.value; status.textContent = 'Name saved.'; }
          catch (e) { status.textContent = e.message; }
        }), el('span', { class: 'muted', text: p.batch }), el('span', { class: 'pill', text: p.status || 'legacy' }),
        p.status !== 'approved' && button('Approve', () => approveNew(p.id, () => approveExtraPerson(p.id), 'Person approved.')), remove));
    }
    if (!list.length) body.append(el('p', { class: 'muted', text: 'No new students.' }));
    await newStaff();
    catchUp(list); // not awaited: the tab is usable while it runs
  }
  async function newStaff() {
    const list = (await listExtraStaff()).sort((a, b) => a.name.localeCompare(b.name));
    body.append(el('h2', { text: 'New staff' }), el('p', { class: 'muted small', text: 'Everyone sees these at once. Votes confirm or hide them; Approve or Delete to decide now.' }));
    for (const s of list) {
      let armed = false;
      const remove = button('Delete', async () => {
        if (!armed) { armed = true; remove.textContent = 'Click again to delete'; return; }
        try { await deleteExtraStaff(s.id); await render(); }
        catch (e) { status.textContent = e.message; }
      }, 'btn btn-quiet');
      body.append(el('article', { class: 'admin-row' }, el('strong', { text: s.name }), el('span', { class: 'pill', text: s.status }),
        s.status !== 'confirmed' && button('Approve', () => approveNew(s.id, () => setExtraStaffStatus(s.id, 'confirmed'), 'Staff member approved.')), remove));
    }
    if (!list.length) body.append(el('p', { class: 'muted', text: 'No new staff.' }));
  }
  async function exportPanel() {
    const token = await getToken();
    const response = await fetch('/api/data/questions', { headers: { authorization: `Bearer ${token}` } });
    if (!response.ok) throw new Error('Could not load questions for export.');
    const questions = await response.json();
    const [votes, list, overrides, staff] = await Promise.all([listAllVotes(), listUsers(), listOverrides(), listExtraStaff()]);
    const { corrections, changes } = buildCorrections(questions, tally(questions, votes, list), overrides, staff);
    const link = el('a', { class: 'btn btn-primary', download: 'corrections.json', text: 'Download corrections.json' });
    link.href = URL.createObjectURL(new Blob([JSON.stringify(corrections, null, 2)], { type: 'application/json' }));
    const send = button('Send to the pipeline', async () => {
      try {
        await api('corrections', { method: 'POST', body: JSON.stringify(corrections) });
        await Promise.all(Object.entries(changes).map(([id, value]) => setExtraStaffStatus(id, value)));
        status.textContent = 'Sent. The next processing run applies it.';
      } catch (error) { status.textContent = error.message || 'Could not send corrections.'; }
    });
    body.append(el('h2', { text: 'Export corrections' }), el('p', { class: 'muted', text: 'Answers are applied automatically. Use this only as a manual backup: apply the approved vote tally or download the correction file.' }), el('div', { class: 'rv-actions' }, link, send));
  }
  render();
  return { title: 'Administration', unmount() { for (const url of uploadObjectUrls) URL.revokeObjectURL(url); uploadObjectUrls.clear(); body.replaceChildren(); } };
}
