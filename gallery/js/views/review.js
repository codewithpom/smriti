import { el, label, plural, ls, postJSON, SAVE_FAIL, faceCrop, avatar, imgUrl, UNKNOWN, staffKey, staffSlug } from '../util.js';
import { store, emit, load, onChange, isSettled } from '../store.js';
import { submitVote, deleteVote } from '../votes.js';
import { DEMO } from '../config.js';

const KEY = 'rkmv.answered';
const LAST = 'rkmv.lastScene';
const REASON = { disagree: 'The folder and the picture point to different places.', vague: 'It is hard to tell from the picture.', low: 'We are not sure about this one.' };
const LOCAL = location.hostname === '127.0.0.1'; // review server keeps the old /answer path; the deployed site writes votes
const saveAnswer = (q, answer, extra) => (DEMO ? Promise.resolve() : LOCAL ? postJSON('/answer', { qid: q.id, type: q.type, ...extra }) : submitVote(q, answer));
const undoSave = (q) => (DEMO ? Promise.resolve() : LOCAL ? postJSON('/undo', {}) : deleteVote(q.id));
const FAIL = LOCAL ? SAVE_FAIL : 'Could not save your answer. Wait a few seconds and try again.';
const SETTLED = 'Others already settled that one.';

export function mount(root, ctx) {
  const history = []; // {q, saved, counted}
  let shown = null; // the question on screen; answers go to it even when the list is re-ordered underneath
  let busy = false, note = '', ui = { search: false, other: false }, answered = parseInt(ls.get(KEY, '0'), 10) || 0, lastScene = ls.get(LAST, '');

  const progress = el('p', { class: 'muted num', 'aria-live': 'polite' });
  const card = el('section', { class: 'rv-card', 'aria-label': 'Question' });
  const msg = el('p', { class: 'rv-msg small', role: 'status' });
  const hints = el('p', { class: 'muted small' });
  root.append(
    el('div', { class: 'page-head' }, el('div', {}, el('h1', { text: 'Help improve results' }),
      el('p', { text: 'Answer a few quick questions and the archive learns who is who and where each photo was taken.' }))),
    progress, card, msg, hints);

  const btn = (text, onclick, cls = 'btn') => el('button', { type: 'button', class: cls, onclick }, text);
  const person = (id) => store.peopleById.get(id);

  function picker(onPick) {
    const input = el('input', { type: 'search', class: 'input', placeholder: 'Find someone else', 'aria-label': 'Find someone else', autocomplete: 'off' });
    const list = el('ul', { class: 'plain pick-list' });
    const refresh = () => {
      const t = input.value.trim().toLowerCase();
      list.replaceChildren();
      if (!t) return;
      const hits = store.people.filter((p) => p.name.toLowerCase().includes(t) || String(p.reg_no || '').includes(t)).slice(0, 8);
      list.append(...(hits.length ? hits.map((p) => el('li', {},
        el('button', { type: 'button', class: 'row-btn', onclick: () => onPick(p.id) },
          avatar(p, 'avatar-sm'), el('span', { text: p.name }), el('small', { class: 'muted', text: p.section || p.role || '' }))))
        : [el('li', { class: 'muted small', text: 'No one by that name.' })]));
    };
    input.addEventListener('input', refresh);
    const picker = el('div', { class: 'picker' }, input, list);
    if (DEMO) return picker;
    picker.append(addForm(async (p) => {
      input.value = p.reg_no || p.name;
      refresh();
    }, onPick));
    return picker;
  }

  // Firestore SDK and the signed-in user, loaded only when someone adds a person.
  async function firestore() {
    const { getApp } = await import('https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js');
    const { getAuth } = await import('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js');
    const fs = await import('https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js');
    const user = getAuth(getApp()).currentUser;
    if (!user) throw new Error('Please sign in again.');
    return { ...fs, db: fs.getFirestore(getApp()), user };
  }

  async function localAdd(path, body) {
    const result = await postJSON(path, body);
    if (!result.ok) throw new Error(result.data?.error || 'Could not add this person. Try again.');
    if (!result.data.person?.id) throw new Error('The server returned an invalid person.');
    return result.data.person;
  }

  async function addStudent(reg_no, name, batch, qid) {
    const pid = 'S' + reg_no;
    let p;
    if (LOCAL) {
      p = await localAdd('/addperson', { reg_no, name, batch });
    } else {
      const { db, doc, setDoc, serverTimestamp, user } = await firestore();
      const data = { reg_no, name, batch, addedBy: user.uid, ts: serverTimestamp() };
      try {
        await setDoc(doc(db, 'people_extra', pid), { ...data, status: 'live', qid });
      } catch (error) {
        if (error.code !== 'permission-denied') throw error;
        await setDoc(doc(db, 'people_extra', pid), { ...data, status: 'pending' }); // rules not deployed yet
      }
      p = { id: pid, kind: 'student', reg_no, name, batch, photos: 0, avatar: null, extra: true };
    }
    return { ...p, name: p.name || 'Reg ' + reg_no, section: p.section || null };
  }

  async function addStaff(name, qid) {
    if (LOCAL) return localAdd('/addstaff', { name });
    let id = 'STAFF_N_' + staffSlug(name);
    if (store.peopleById.has(id)) id += '_' + Math.random().toString(36).slice(2, 6); // another name with the same slug
    const { db, doc, setDoc, serverTimestamp, user } = await firestore();
    try {
      await setDoc(doc(db, 'staff_extra', id), { name, qid, addedBy: user.uid, status: 'live', ts: serverTimestamp() });
    } catch (error) {
      if (error.code !== 'permission-denied') throw error;
      throw new Error('Could not add this staff member. An admin may have removed that name.');
    }
    return { id, kind: 'staff', name, role: '', photos: 0, avatar: null, extra: true };
  }

  // "Not in the list?" form: a student (by reg number) or a staff member (by name).
  function addForm(added, onPick) {
    let kind = 'student';
    const reg = el('input', { class: 'input', name: 'reg_no', required: true, inputmode: 'numeric', pattern: '[0-9]{4,6}' });
    const name = el('input', { class: 'input', name: 'name', maxlength: '60' });
    const batches = [...new Set(store.people.map((p) => p.batch).filter(Boolean))].sort();
    if (!batches.length) batches.push('MB28');
    const batch = el('select', { class: 'input', name: 'batch' }, batches.map((b) => el('option', { value: b, selected: b === (batches.includes('MB28') ? 'MB28' : batches[0]) }, b)));
    const staffName = el('input', { class: 'input', name: 'staff_name', required: true, minlength: '2', maxlength: '60' });
    const student = el('fieldset', {},
      el('label', {}, 'Reg number', reg),
      el('label', {}, 'Name (optional)', name, el('span', { class: 'muted small', text: 'you can leave this empty, names come later' })),
      el('label', {}, 'Batch', batch));
    const staff = el('fieldset', { hidden: true, disabled: true },
      el('label', {}, 'Staff name', staffName, el('span', { class: 'muted small', text: 'others will be asked to confirm it' })));
    const status = el('p', { class: 'muted small', 'aria-live': 'polite', role: 'status' });
    const submit = el('button', { type: 'submit', class: 'btn btn-primary', text: 'Add and use' });
    const tabs = [['student', 'Student', student], ['staff', 'Staff', staff]].map(([k, text, fields]) => ({
      k, fields, button: el('button', { type: 'button', 'aria-pressed': String(k === kind), onclick: () => choose(k) }, text) }));
    function choose(k) {
      kind = k;
      status.textContent = '';
      // A disabled fieldset is left out of validation, so only the visible fields are required.
      for (const t of tabs) { t.fields.hidden = t.fields.disabled = t.k !== k; t.button.setAttribute('aria-pressed', String(t.k === k)); }
    }
    const form = el('form', {},
      el('div', { class: 'seg', role: 'group', 'aria-label': 'Who are you adding?' }, tabs.map((t) => t.button)),
      student, staff, submit, status);
    for (const field of [reg, name, batch, staffName, submit]) field.style.minHeight = '44px';
    const question = shown;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy || submit.disabled || !form.reportValidity()) return;
      let existing, make;
      if (kind === 'staff') {
        const full = staffName.value.trim().replace(/\s+/g, ' ');
        const key = staffKey(full);
        if (full.length < 2 || !key || !staffSlug(full)) { status.textContent = 'Type the name in English letters, at least 2 characters.'; return; }
        existing = store.people.find((p) => p.kind === 'staff' && staffKey(p.name) === key);
        make = () => addStaff(full, question.id);
      } else {
        const reg_no = reg.value.trim(), personName = name.value.trim(), selectedBatch = batch.value;
        if (!/^[0-9]{4,6}$/.test(reg_no) || personName.length > 60 || !/^MB[0-9]{2}$/.test(selectedBatch)) {
          status.textContent = 'Use 4-6 digits, a name of at most 60 characters, and a batch such as MB28.'; return;
        }
        existing = store.peopleById.get('S' + reg_no);
        make = () => addStudent(reg_no, personName, selectedBatch, question.id);
      }
      if (existing) { onPick(existing.id); return; }
      submit.disabled = true;
      busy = true;
      status.textContent = 'Adding person...';
      try {
        const p = await make();
        if (!store.peopleById.has(p.id)) store.people.push(p);
        store.peopleById.set(p.id, p);
        added(p);
        busy = false;
        sync();
        if (shown?.id === question.id) await onPick(p.id);
      } catch (error) { status.textContent = error.message || 'Could not add this person. Try again.'; }
      finally { busy = false; submit.disabled = false; sync(); }
    });
    return el('details', { class: 'disclosure' }, el('summary', { style: { minHeight: '44px' } }, 'Not in the list? Add someone new'), form);
  }

  const unknownButtons = () => el('div', { class: 'rv-actions', role: 'group', 'aria-label': 'Nobody knows this person' },
    UNKNOWN.map(([value, text]) => btn(text, () => send({ person: value }))));

  function candButtons(cands, pick, off = 0) {
    const list = (cands || []).slice(0, 3).map((id, i) => [person(id), i]).filter(([p]) => p);
    return list.length ? el('div', { class: 'rv-cands' }, list.map(([p, i]) =>
      el('button', { type: 'button', class: 'cand', onclick: () => pick(p.id) }, avatar(p), el('span', { text: p.name }), el('span', { class: 'hint muted small', text: String(i + 1 + off) })))) : null;
  }

  // ---- question types
  function cluster(q) {
    const crops = (q.sample || []).slice(0, 6).map((s) => { const ph = store.byId.get(s.photo); return ph && s.bbox ? faceCrop(ph, s.bbox, 96) : null; });
    card.append(
      el('div', { class: 'crops' }, crops),
      el('h2', { text: 'Who is this?', tabindex: '-1' }),
      candButtons(q.cands, (id) => send({ person: id })),
      picker((id) => send({ person: id })),
      unknownButtons(),
      el('div', { class: 'rv-actions' }, btn('Not a person', () => send({ person: 'none' })), btn('Skip', () => send({ person: 'skip' }))));
    hints.textContent = '1 to 3 choose a name. N not a person. S skip. Z undo.';
  }

  function face(q) {
    const ph = store.byId.get(q.photo);
    const first = person((q.cands || [])[0]);
    const [x, y, w, h] = q.bbox || [0, 0, 0, 0];
    card.append(
      el('div', { class: 'rv-face' },
        ph && q.bbox && faceCrop(ph, q.bbox, 240),
        ph && el('span', { class: 'rv-thumb' },
          el('img', { src: imgUrl(ph.thumb), width: ph.tw, height: ph.th, alt: ph.alt || 'The photo this face is from' }),
          el('span', { class: 'face', 'aria-hidden': 'true', style: { left: x * 100 + '%', top: y * 100 + '%', width: w * 100 + '%', height: h * 100 + '%' } }))),
      el('h2', { text: first ? `Is this ${first.name}?` : 'Who is this?', tabindex: '-1' }),
      first && el('div', { class: 'rv-actions' },
        btn('Yes', () => send({ person: first.id }), 'btn btn-primary'), btn('No', () => send({ person: 'none' }))),
      first && candButtons((q.cands || []).slice(1), (id) => send({ person: id }), 1),
      (ui.search || !first) ? picker((id) => send({ person: id })) : null,
      unknownButtons(),
      el('div', { class: 'rv-actions' },
        first && !ui.search && btn('Someone else', () => { ui.search = true; render(); card.querySelector('input')?.focus(); }),
        !first && btn('Not a person', () => send({ person: 'none' })),
        btn('Skip', () => send({ person: 'skip' }))));
    hints.textContent = first ? 'Y yes. N no. S skip. Z undo.' : 'S skip. Z undo.';
  }

  // Photos in a row usually share a place, so the last place you picked is always choice 3.
  function sceneOpts(q) {
    const all = q.all || store.sceneIds;
    if (!lastScene || !all.includes(lastScene)) return (q.options || []).slice(0, 3);
    return [...(q.options || []).filter((s) => s !== lastScene).slice(0, 2), lastScene];
  }

  function scene(q) {
    const ph = store.byId.get(q.photo);
    const opts = sceneOpts(q);
    card.append(
      ph && el('img', { class: 'rv-photo', src: imgUrl(ph.web), width: ph.w, height: ph.h, alt: ph.alt || 'Photo to place', style: { backgroundColor: ph.color } }),
      el('h2', { text: 'Where was this taken?', tabindex: '-1' }),
      REASON[q.reason] && el('p', { class: 'muted small', text: REASON[q.reason] }),
      el('div', { class: 'scene-options' },
        opts.map((s, i) => el('button', { type: 'button', class: 'btn', onclick: () => send({ scene: s }) }, label(s), el('span', { class: 'muted small', text: s === lastScene ? `${i + 1} · last used` : String(i + 1) }))),
        !ui.other && btn('Other...', () => { ui.other = true; render(); })),
      ui.other && el('div', { class: 'scene-options', role: 'group', 'aria-label': 'All places' },
        (q.all || store.sceneIds).map((s) => el('button', { type: 'button', class: 'chip', onclick: () => send({ scene: s }) }, label(s)))),
      el('div', { class: 'rv-actions' }, btn('Skip', () => send({ scene: 'skip' }))));
    hints.textContent = '1 to 3 choose a place. S skip. Z undo.';
  }

  function empty() {
    const status = el('p', { class: 'muted small', role: 'status' });
    const go = btn('Update results', async () => {
      go.disabled = true;
      status.textContent = 'Updating results. This can take a few minutes.';
      const r = await postJSON('/rebuild', {});
      if (!r.ok) { status.textContent = 'Results can only be updated when run with the review server.'; go.disabled = false; return; }
      try { await load(true); emit(); history.length = 0; render(); msg.textContent = 'Results updated.'; }
      catch { status.textContent = 'Results were rebuilt but the new data could not be loaded. Reload the page.'; }
    }, 'btn btn-primary');
    card.append(
      el('h2', { text: 'You are all caught up', tabindex: '-1' }),
      el('p', { class: 'muted', text: 'There are no open questions. Update results to apply your answers to the archive.' }),
      el('div', { class: 'rv-actions' }, go), status);
    hints.textContent = history.length ? 'Z undo.' : '';
  }

  const count = () => { progress.textContent = `${answered} answered, ${store.questions.length} left`; };

  // The store changed. An open question is never re-rendered, so typing is not wiped.
  function sync() {
    if (busy) { count(); return; }
    const i = shown ? store.questions.findIndex((q) => q.id === shown.id) : -1;
    if (i > 0) store.questions.unshift(...store.questions.splice(i, 1));
    if (shown ? i < 0 : store.questions.length) {
      if (shown && isSettled(shown.id)) note = SETTLED;
      ui = { search: false, other: false };
      render();
      return;
    }
    count();
  }

  function render(focus = false) {
    count();
    msg.textContent = note;
    card.replaceChildren();
    const q = shown = store.questions[0];
    if (!q) empty();
    else if (q.type === 'cluster') cluster(q);
    else if (q.type === 'face') face(q);
    else if (q.type === 'scene') scene(q);
    else { store.questions.shift(); render(); return; }
    if (history.length) card.append(el('div', { class: 'rv-actions' }, btn('Undo', undo)));
    if (focus) card.querySelector('h2')?.focus({ preventScroll: true });
  }

  async function send(extra) {
    const q = shown;
    if (busy || !q) return;
    busy = true;
    const r = await saveAnswer(q, extra.person ?? extra.scene, extra);
    const skipped = extra.person === 'skip' || extra.scene === 'skip';
    if (extra.scene && extra.scene !== 'skip') { lastScene = extra.scene; ls.set(LAST, lastScene); }
    const counted = r.ok && !skipped;
    if (counted) { answered++; ls.set(KEY, String(answered)); }
    note = r.ok ? '' : FAIL;
    const i = store.questions.findIndex((x) => x.id === q.id);
    if (i >= 0) store.questions.splice(i, 1); // optimistic: also advance when the server is absent
    history.push({ q, saved: r.ok, counted });
    ui = { search: false, other: false };
    emit(); // still busy, so sync() only refreshes the counter
    busy = false;
    render(true);
  }

  async function undo() {
    const h = history[history.length - 1];
    if (!h || busy) return;
    // A question that is settled by now stays closed.
    const drop = () => {
      history.pop();
      note = 'That question is already settled.';
      render(true);
    };
    if (isSettled(h.q.id)) { drop(); return; }
    busy = true;
    if (h.saved) {
      const r = await undoSave(h.q);
      if (!r.ok) { busy = false; note = FAIL; render(); return; }
    }
    if (h.counted) { answered = Math.max(0, answered - 1); ls.set(KEY, String(answered)); }
    ui = { search: false, other: false };
    if (isSettled(h.q.id)) { busy = false; drop(); return; }
    history.pop();
    const i = store.questions.findIndex((x) => x.id === h.q.id);
    if (i >= 0) store.questions.splice(i, 1);
    store.questions.unshift(h.q);
    note = '';
    emit();
    busy = false;
    render(true);
  }

  function onKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if (e.target.closest && e.target.closest('input,textarea,select')) return;
    const k = e.key.toLowerCase();
    const q = shown;
    if (k === 'z') { undo(); return; }
    if (!q) return;
    if (k === 's') send(q.type === 'scene' ? { scene: 'skip' } : { person: 'skip' });
    else if (k === 'n' && q.type !== 'scene') send({ person: 'none' });
    else if (k === 'y' && q.type === 'face' && person((q.cands || [])[0])) send({ person: q.cands[0] });
    else if (/^[1-3]$/.test(k)) {
      const i = Number(k) - 1;
      if (q.type === 'scene') { const o = sceneOpts(q); if (o[i]) send({ scene: o[i] }); }
      else if (person((q.cands || [])[i])) send({ person: q.cands[i] });
    }
  }
  document.addEventListener('keydown', onKey);
  render();
  const off = onChange(sync);
  return { title: 'Help improve results', unmount() { off(); document.removeEventListener('keydown', onKey); } };
}
