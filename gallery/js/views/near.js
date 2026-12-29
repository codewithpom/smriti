// Near You, signed in: a batchmate sets up the numbers, areas and trusted people that a friend can ask for in an emergency.
import { el } from '../util.js';
import { getToken } from '../auth.js';
import { NEAR_BATCH } from '../config.js';
import { areasForPin } from '../areas.js';
import { AREA_CREDIT } from '../near-text.js';

// Short, common, easy words. Distinct, lower case, 3 to 7 letters.
const WORDS = `apple arrow autumn badge baker banana basil basket beach beetle bench biscuit bird blanket blossom boat bottle
bread bridge brush bucket cabin cable cactus cake camel candle canoe carpet carrot castle cedar chair cheese
cherry chess cider circle cloud clover coffee comet compass cookie copper coral cotton cousin crayon cricket
crown crystal cup curtain daisy dancer desert diamond dinner dolphin donkey dragon drum dusk eagle earth easel
elbow emerald engine evening falcon feather fence fern fiddle field flower fox frame frog galaxy garden ginger
glacier globe glove goat golden goose granite grape guitar hammer hamster harp hawk hazel helmet heron hill
hive honey horse icicle indigo island ivory jacket jasmine jelly jewel journal jungle juniper kayak kettle
kite koala ladder lagoon lake lamp lantern lark leaf lemon lemur letter lilac lily linen lion lobster locket
lotus magnet mango maple marble meadow melon meteor mirror mitten monkey moon mosaic mouse muffin mustard
needle nectar nest nickel noodle north oak oasis ocean olive onion orange orbit orchid osprey otter oven
paddle pagoda pancake panda panther paper parrot pasta peach peanut pearl pebble pelican pencil penguin pepper
petal piano pickle pigeon pillow pilot pine pirate planet plum pocket pony poster pretzel prince prism pumpkin
puzzle quail quartz quilt rabbit radio radish raisin rainbow raven reef ribbon ripple river robin rocket rose
saddle saffron sailor salmon sandal sardine scarf scooter seal sesame shadow shell shovel silver sketch snow
sparrow spider spoon spring square stairs stone storm stream sugar summer sunset swallow table temple thimble
thunder ticket tiger timber toast tomato tower train tulip turtle unicorn valley vase velvet violin wagon
waffle walnut walrus whale wheat willow window winter wizard wolf yellow yogurt zebra`.split(/\s+/);

// Uniform random integer 0..n-1. Values at or above `limit` are redrawn, so no result is favoured.
function randomInt(n) {
  const limit = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  do { crypto.getRandomValues(buf); } while (buf[0] >= limit);
  return buf[0] % n;
}

// Four words and three digits, e.g. "tiger lamp river stone 482".
function makePassword() {
  const words = Array.from({ length: 4 }, () => WORDS[randomInt(WORDS.length)]);
  return [...words, String(randomInt(1000)).padStart(3, '0')].join(' ');
}

const PHONE_BAD = 'Enter a 10-digit Indian mobile number that starts with 6 to 9.';
// Same rule as the server: spaces, dashes, +91 or a leading 0 are allowed.
function phoneOk(value) {
  let d = value.replace(/[\s-]/g, '');
  if (d.startsWith('+91')) d = d.slice(3);
  else if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d);
}
const shortPhone = (stored) => (stored || '').replace(/^91(?=\d{10}$)/, '');
const PIN_OK = /^[1-9]\d{5}$/;
const INSTAGRAM_OK = /^@?[A-Za-z0-9._]{1,30}$/;

const TOP_MESSAGES = {
  unauthorized: 'Please sign in again.',
  invalid_token: 'Your sign-in expired. Please sign in again.',
  not_configured: 'Near You is not switched on yet.',
  blocked: 'Near You is not available for your account. Ask an admin if you think this is a mistake.',
};

function failure(code, status = 0, data = {}) {
  return Object.assign(new Error(code), { code, status, data });
}

async function call(method, body) {
  const token = await getToken();
  if (!token) throw failure('unauthorized', 401);
  let response;
  try {
    response = await fetch('/api/near/me', {
      method,
      cache: 'no-store',
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw failure('network');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) throw failure(data.error || 'unavailable', response.status, data);
  return data;
}

const lastUsedText = (ms) => new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export function mount(root) {
  let alive = true;
  let busy = false;
  let controls = []; // buttons that are disabled while a request runs
  const status = el('p', { class: 'near-status', role: 'status', 'aria-live': 'polite' });
  const say = (text) => { status.textContent = text; };
  const body = el('div', { class: 'near-body' });

  root.append(
    el('div', { class: 'page-head' }, el('div', {}, el('h1', { text: 'Near You' }), el('p', { text: `Emergency contacts for ${NEAR_BATCH}.` }))),
    status, body,
    el('p', { class: 'near-credit muted small' }, 'Area data: ', AREA_CREDIT.map(([text, href], i) => [i ? '; ' : '', el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text)]), '.'));

  const setBusy = (on) => { busy = on; controls.forEach((b) => { b.disabled = on; }); };
  const notice = (text) => el('p', { class: 'near-note', text });

  async function load(note = '') {
    busy = false;
    body.replaceChildren(el('p', { class: 'muted', text: 'Loading…' }));
    try {
      const me = await call('GET');
      if (!alive) return;
      say(note);
      if (!me.member) body.replaceChildren(notice(`Near You is only for the ${NEAR_BATCH} batch.`));
      else if (me.blocked) body.replaceChildren(notice(TOP_MESSAGES.blocked));
      else render(me);
    } catch (e) {
      if (!alive) return;
      if (e.code === 'not_member') { body.replaceChildren(notice(`Near You is only for the ${NEAR_BATCH} batch.`)); return; }
      say(TOP_MESSAGES[e.code] || (e.status === 501 ? TOP_MESSAGES.not_configured : 'Near You could not be loaded. Check your connection and try again.'));
      body.replaceChildren(el('button', { type: 'button', class: 'btn', onclick: () => load() }, 'Try again'));
    }
  }

  function render(me) {
    const profile = me.profile || null;
    const people = me.people || [];
    const named = new Map(people.map((p) => [p.regno, p.name]));
    const inputs = {}, errs = {};
    controls = [];

    const setErr = (key, msg) => {
      if (errs[key]) errs[key].textContent = msg || '';
      const c = inputs[key];
      if (c) { if (msg) c.setAttribute('aria-invalid', 'true'); else c.removeAttribute('aria-invalid'); }
    };
    const clearErrs = () => Object.keys(errs).forEach((k) => setErr(k, ''));

    // A labelled control with its hint and its own error line. The error clears as soon as the value changes.
    function field(key, text, control, hint) {
      const id = `near-${key}`;
      control.id = id;
      const ids = [];
      const parts = [el('label', { for: id, class: 'near-label', text })];
      if (hint) { parts.push(el('p', { class: 'muted small', id: `${id}-hint`, text: hint })); ids.push(`${id}-hint`); }
      control.setAttribute('aria-describedby', [...ids, `${id}-err`].join(' '));
      inputs[key] = control;
      errs[key] = el('p', { class: 'near-error', id: `${id}-err`, 'aria-live': 'polite' });
      const evt = control.tagName === 'SELECT' || control.type === 'checkbox' ? 'change' : 'input';
      control.addEventListener(evt, () => setErr(key, ''));
      return el('div', { class: 'near-field' }, ...parts, control, errs[key]);
    }
    const text = (attrs) => el('input', { class: 'input', type: 'text', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false', ...attrs });

    // Numbers
    const own = el('input', { class: 'input', type: 'tel', inputmode: 'tel', autocomplete: 'tel-national', value: shortPhone(profile?.phone) });
    const parent = el('input', { class: 'input', type: 'tel', inputmode: 'tel', autocomplete: 'off', value: shortPhone(profile?.parentPhone) });
    const parentOk = el('input', { type: 'checkbox', checked: !!profile?.parentOk });
    inputs.parentOk = parentOk;
    errs.parentOk = el('p', { class: 'near-error', id: 'near-parentOk-err', 'aria-live': 'polite' });
    parentOk.addEventListener('change', () => setErr('parentOk', ''));
    const parentOkField = el('div', { class: 'near-field' }, el('label', { class: 'check' }, parentOk, ' My parent is okay with sharing this number'), errs.parentOk);
    const instagram = text({ placeholder: '@yourname', value: profile?.instagram ? `@${profile.instagram}` : '' });

    // Places (one or two)
    const placeBlocks = [];
    const placesBox = el('div', { class: 'near-places' });
    const addPlace = el('button', { type: 'button', class: 'btn', onclick: () => { placeBlocks.push(placeBlock(1, null)); drawPlaces(); } }, 'Add another place');
    controls.push(addPlace);

    function placeBlock(i, saved) {
      const k = (name) => `${name}${i}`;
      let spot = null, rows = [], seq = 0, preferred = saved || null;
      const labelSel = el('select', { class: 'input' }, ['Home', 'Hostel', 'Other'].map((v) => el('option', { value: v, text: v, selected: (saved?.label || 'Home') === v })));
      const pin = el('input', { class: 'input', type: 'text', inputmode: 'numeric', autocomplete: 'off', maxlength: '6', value: saved?.pin || '' });
      const area = el('select', { class: 'input', disabled: true }, el('option', { value: '', text: 'Enter a PIN first' }));
      const fill = (list, pick) => {
        rows = list;
        let idx = pick ? list.findIndex((r) => r.area === pick.area) : -1;
        if (pick && idx < 0) { rows = [...list, { area: pick.area, district: '', lat: pick.lat, lon: pick.lon }]; idx = rows.length - 1; }
        area.replaceChildren(el('option', { value: '', text: rows.length ? 'Choose an area' : 'No areas for this PIN' }),
          ...rows.map((r, j) => el('option', { value: String(j), text: r.district ? `${r.area}, ${r.district}` : r.area, selected: j === idx })));
        area.disabled = !rows.length;
        spot = idx >= 0 ? rows[idx] : null;
      };
      async function lookup() {
        const mine = ++seq;
        const v = pin.value.trim();
        spot = null;
        if (!PIN_OK.test(v)) { fill([], null); return; }
        const pick = preferred && preferred.pin === v ? preferred : null;
        preferred = null;
        area.disabled = true;
        area.replaceChildren(el('option', { value: '', text: 'Loading areas…' }));
        try {
          const list = await areasForPin(v);
          if (!alive || mine !== seq) return;
          fill(list, pick);
          if (!list.length) setErr(k('area'), 'This PIN is not in our list. Use the PIN of the nearest area you know.');
        } catch {
          if (!alive || mine !== seq) return;
          fill([], null);
          setErr(k('area'), 'Could not load areas for this PIN. Try again.');
        }
      }
      pin.addEventListener('input', () => { setErr(k('area'), ''); if (pin.value.trim().length === 6) lookup(); else { seq++; fill([], null); } });
      area.addEventListener('change', () => { spot = area.value === '' ? null : rows[Number(area.value)] || null; });
      const remove = i > 0 ? el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => { placeBlocks.splice(placeBlocks.indexOf(block), 1); ['label', 'pin', 'area'].forEach((n) => { delete inputs[`${n}${i}`]; delete errs[`${n}${i}`]; }); drawPlaces(); } }, 'Remove this place') : null;
      const block = {
        node: el('fieldset', { class: 'near-place' }, el('legend', { text: `Place ${i + 1}` }),
          field(k('label'), 'Type of place', labelSel),
          field(k('pin'), 'PIN code', pin, '6 digits. It cannot start with 0.'),
          field(k('area'), 'Area', area, 'Choose the area nearest to where you stay.'),
          remove),
        read: () => ({ label: labelSel.value, pin: pin.value.trim(), spot, keys: { pin: k('pin'), area: k('area') } }),
      };
      if (saved?.pin) lookup();
      return block;
    }
    function drawPlaces() {
      placesBox.replaceChildren(...placeBlocks.map((b) => b.node));
      addPlace.hidden = placeBlocks.length >= 2;
    }
    (me.profile?.places || []).slice(0, 2).forEach((saved, i) => placeBlocks.push(placeBlock(i, saved)));
    if (!placeBlocks.length) placeBlocks.push(placeBlock(0, null));
    drawPlaces();

    // Trusted people: chosen from the list, shown as removable chips
    const chosen = new Set(profile?.trusted || []);
    const search = el('input', { class: 'input', type: 'search', autocomplete: 'off', placeholder: 'Search batchmates', 'aria-label': 'Search batchmates' });
    const chips = el('ul', { class: 'near-chips plain', 'aria-label': 'Chosen people' });
    const candidates = el('ul', { class: 'near-list plain', 'aria-label': 'Batchmates' });
    const trustedCount = el('p', { class: 'muted small', role: 'status', 'aria-live': 'polite' });
    const searchField = field('trusted', 'Find a batchmate', search, null);
    search.addEventListener('input', () => { drawCandidates(); });
    function drawTrusted() {
      chips.replaceChildren(...[...chosen].map((r) => el('li', { class: 'near-chip-row' },
        el('span', { class: 'near-chip', text: named.get(r) || 'Batchmate' }),
        el('button', { type: 'button', class: 'btn btn-quiet near-x', 'aria-label': `Remove ${named.get(r) || 'batchmate'}`, onclick: () => { chosen.delete(r); drawTrusted(); drawCandidates(); } }, '×'))));
      trustedCount.textContent = `${chosen.size} of 5 chosen.${chosen.size >= 5 ? ' Remove one to add another.' : ''}`;
    }
    function drawCandidates() {
      const q = search.value.trim().toLowerCase();
      const full = chosen.size >= 5;
      const shown = people.filter((p) => !chosen.has(p.regno) && (!q || String(p.name).toLowerCase().includes(q)));
      candidates.replaceChildren(...(shown.length ? shown.map((p) => el('li', {},
        el('button', { type: 'button', class: 'near-pick', disabled: full, onclick: () => { chosen.add(p.regno); setErr('trusted', ''); drawTrusted(); drawCandidates(); } }, p.name || 'Batchmate')))
        : [el('li', { class: 'muted small', text: people.length ? 'No one matches.' : 'No other batchmates are listed yet.' })]));
    }
    drawTrusted();
    drawCandidates();

    // Help password
    const pw = el('input', { class: 'input near-pw', type: 'password', autocomplete: 'new-password', autocapitalize: 'off', spellcheck: 'false' });
    const toggle = el('button', { type: 'button', class: 'btn btn-quiet', 'aria-pressed': 'false', 'aria-label': 'Show the password', onclick: () => {
      const shown = pw.type === 'password';
      pw.type = shown ? 'text' : 'password';
      toggle.setAttribute('aria-pressed', String(shown));
      toggle.textContent = shown ? 'Hide' : 'Show';
      toggle.setAttribute('aria-label', shown ? 'Hide the password' : 'Show the password');
    } }, 'Show');
    const make = el('button', { type: 'button', class: 'btn', onclick: () => {
      pw.value = makePassword();
      pw.type = 'text';
      toggle.setAttribute('aria-pressed', 'true'); toggle.textContent = 'Hide'; toggle.setAttribute('aria-label', 'Hide the password');
      setErr('password', '');
      pw.focus();
    } }, 'Make one for me');
    controls.push(toggle, make);
    const passwordField = field('password', 'Help password', pw,
      profile ? 'Leave empty to keep your current one.' : 'Use 10 to 100 characters. Do not reuse your Google password.');
    passwordField.insertBefore(el('div', { class: 'near-pw-row' }, pw, toggle, make), errs.password);

    // Save, delete
    const save = el('button', { type: 'submit', class: 'btn btn-primary' }, profile ? 'Save changes' : 'Save');
    controls.push(save);
    const removeBtn = profile ? el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => { confirmBox.hidden = false; removeBtn.hidden = true; sureNo.focus(); } }, 'Delete my details') : null;
    const sureYes = el('button', { type: 'button', class: 'btn', onclick: () => doDelete() }, 'Yes, delete');
    const sureNo = el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => { confirmBox.hidden = true; if (removeBtn) removeBtn.hidden = false; removeBtn?.focus(); } }, 'Cancel');
    controls.push(sureYes, sureNo);
    if (removeBtn) controls.push(removeBtn);
    const confirmBox = el('div', { class: 'near-confirm', hidden: true },
      el('p', { text: 'Delete your numbers, places, trusted people and help password? You can set them up again later.' }),
      el('div', { class: 'rv-actions' }, sureYes, sureNo));

    // Messages for the save and delete calls
    function fieldError(e) {
      const phoneKey = own.value.trim() && !phoneOk(own.value.trim()) ? 'phone' : 'parentPhone';
      const map = {
        bad_phone: [phoneKey, PHONE_BAD],
        phone_needed: ['phone', 'Add your mobile number or your parent\'s number.'],
        parent_ok_needed: ['parentOk', 'Tick the box to confirm that your parent agrees to share this number.'],
        bad_instagram: ['instagram', 'Use 1 to 30 letters, numbers, dots or underscores. The @ is optional.'],
        place_needed: ['pin0', 'Add at least one place with a PIN and an area.'],
        bad_place: ['pin0', 'Check each place: a 6-digit PIN and an area.'],
        bad_trusted: ['trusted', 'Choose up to 5 batchmates from the list.'],
        password_needed: ['password', 'Make a help password to save. You need one the first time.'],
      };
      if (e.code === 'weak_password') {
        const why = { short: 'Use at least 10 characters.', common: 'That password is too common. Choose another.', personal: 'Do not use your name, reg number or a phone number in the password.' }[e.data?.why] || 'Choose a stronger password.';
        return ['password', why];
      }
      return map[e.code] || null;
    }
    function reportError(e) {
      const hit = fieldError(e);
      if (hit && inputs[hit[0]]) {
        setErr(hit[0], hit[1]);
        inputs[hit[0]].focus();
        say('Please check the highlighted field.');
        return;
      }
      say(TOP_MESSAGES[e.code] || (e.code === 'not_member' ? `Near You is only for the ${NEAR_BATCH} batch.` : 'Could not save. Your entries are still here. Try again.'));
    }

    // Client checks mirror the server rules, so most mistakes show at the right field without a round trip.
    function build() {
      clearErrs();
      let firstBad = null;
      const fail = (key, msg) => { setErr(key, msg); firstBad ||= key; return false; };
      const ownV = own.value.trim(), parentV = parent.value.trim(), igV = instagram.value.trim(), pwV = pw.value.trim();
      const ok = [
        !(!ownV && !parentV) || fail('phone', 'Add your mobile number or your parent\'s number.'),
        !ownV || phoneOk(ownV) || fail('phone', PHONE_BAD),
        !parentV || phoneOk(parentV) || fail('parentPhone', PHONE_BAD),
        !parentV || parentOk.checked || fail('parentOk', 'Tick the box to confirm that your parent agrees to share this number.'),
        !igV || INSTAGRAM_OK.test(igV) || fail('instagram', 'Use 1 to 30 letters, numbers, dots or underscores. The @ is optional.'),
      ].every(Boolean);
      const places = placeBlocks.map((b) => b.read());
      const placesOk = places.every((p) => {
        if (!PIN_OK.test(p.pin)) return fail(p.keys.pin, 'Enter a 6-digit PIN that does not start with 0.');
        if (!p.spot) return fail(p.keys.area, 'Choose an area for this PIN.');
        return true;
      });
      const pwOk = (!profile && !pwV) ? fail('password', 'Make a help password to save. You need one the first time.')
        : (!pwV || (pwV.length >= 10 && pwV.length <= 100)) || fail('password', 'Use 10 to 100 characters.');
      if (!ok || !placesOk || !pwOk) { if (firstBad) inputs[firstBad]?.focus(); return null; }
      const payload = {
        phone: ownV,
        parentPhone: parentV,
        parentOk: parentOk.checked,
        instagram: igV.replace(/^@/, ''),
        places: places.map((p) => ({ label: p.label, pin: p.pin, area: p.spot.area, lat: p.spot.lat, lon: p.spot.lon })),
        trusted: [...chosen],
      };
      if (pwV) payload.password = pwV;
      return payload;
    }

    async function onSave(e) {
      e.preventDefault();
      if (busy) return;
      const payload = build();
      if (!payload) return;
      setBusy(true);
      say('Saving…');
      try {
        await call('PUT', payload);
        if (!alive) return;
        await load('Saved.');
      } catch (err) {
        if (!alive) return;
        reportError(err);
      } finally {
        if (alive) setBusy(false);
      }
    }

    async function doDelete() {
      if (busy) return;
      setBusy(true);
      say('Deleting…');
      try {
        await call('DELETE');
        if (!alive) return;
        await load('Your Near You details are deleted.');
      } catch (err) {
        if (!alive) return;
        setBusy(false);
        say(TOP_MESSAGES[err.code] || 'Could not delete. Try again.');
      }
    }

    const form = el('form', { class: 'near-form', novalidate: '', onsubmit: onSave },
      el('section', { class: 'near-section' }, el('h2', { text: 'Numbers' }),
        field('phone', 'Your mobile (optional)', own, 'Indian mobile, 10 digits. +91 and spaces are fine.'),
        field('parentPhone', 'Parent\'s mobile (optional)', parent, 'Only add it if your parent agrees.'),
        parentOkField),
      el('section', { class: 'near-section' }, el('h2', { text: 'Instagram' }),
        field('instagram', 'Instagram (optional)', instagram, 'Your username, with or without @.')),
      el('section', { class: 'near-section' }, el('h2', { text: 'Places' }),
        el('p', { class: 'muted small', text: 'Add one or two places. Others see only the area name.' }),
        placesBox, el('div', { class: 'rv-actions' }, addPlace)),
      el('section', { class: 'near-section' }, el('h2', { text: 'Trusted people' }),
        el('p', { class: 'muted small', text: 'Up to 5. Choose the people you would call first.' }),
        chips, trustedCount,
        searchField,
        candidates),
      el('section', { class: 'near-section' }, el('h2', { text: 'Help password' }), passwordField),
      el('div', { class: 'rv-actions near-actions' }, save, removeBtn),
      confirmBox);

    const intro = el('ul', { class: 'near-points' },
      el('li', { text: 'Every batchmate who has set this up can see these numbers in an emergency.' }),
      el('li', { text: 'Others see your area name, never your address.' }),
      el('li', { text: 'Memorise the help password. It can only be changed here, while you are signed in.' }),
      el('li', { text: 'Do not reuse your Google password.' }));
    const used = profile ? el('p', { class: 'near-used', text: profile.lastUsed ? `Help was last used: ${lastUsedText(profile.lastUsed)}.` : 'Help has never been used.' }) : null;
    const warn = profile?.lastUsed ? el('p', { class: 'near-warn', text: 'If this was not you, change the password now.' }) : null;
    body.replaceChildren(intro, ...[used, warn].filter(Boolean), form);
  }

  load();
  return { title: 'Near You', unmount() { alive = false; body.replaceChildren(); } };
}
