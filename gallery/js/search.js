// Search engine for the gallery box. Pure code: no DOM and no imports, so it also runs in Node.
// Work is done once per distinct word at index time, so a keystroke stays fast on cheap phones.

// Lowest cosine similarity at which "meaning" adds a photo the words missed. Raise it if unrelated photos show up.
export const MEANING_THRESHOLD = 0.38;
// Keeps a vague query from appending most of the archive.
const MEANING_LIMIT = 60;
// Keeps meaning-only scores below the weakest possible word match.
const MEANING_SCALE = 0.5;

const WEIGHT = { person: 10, event: 10, place: 6, date: 6, caption: 4, tag: 3, text: 2 };
const FACTOR = { exact: 1, spelling: 0.95, plural: 0.9, prefix: 0.7, alias: 0.6, typo: 0.4 };
const ADJACENT_BONUS = 1;
const MAX_QUERY = 200;
const MAX_WORDS = 12;
const MAX_TERM = 40;

const FILLER = new Set(['a', 'an', 'and', 'at', 'from', 'in', 'of', 'on', 'the', 'with', 'image', 'images', 'photo', 'photos', 'pic', 'pics', 'picture', 'pictures']);
const SHORT_NUMBER = /^\p{N}{1,2}$/u;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

// The same word written differently: as good as an exact match.
const SPELLINGS = [
  ['puja', 'pooja', 'pujo'], ['saraswati', 'saraswathi', 'sarasvati', 'saraswoti'], ['diwali', 'deepavali', 'dipavali', 'deepawali'],
  ['maharaj', 'maharaja'], ['colour', 'color'], ['coloured', 'colored'], ['tricolour', 'tricolor'],
];
// Another word for the same thing: always shown too, but lower.
const SYNONYMS = [
  ['durga', 'durgotsav'], ['holi', 'dol'], ['swamiji', 'swami', 'vivekananda'], ['football', 'soccer'],
  ['exam', 'examination', 'test'], ['canteen', 'dining'], ['prize', 'award'], ['tricolour', 'flag'],
];
function lookup(groups) {
  const map = new Map();
  for (const group of groups) for (const word of group) map.set(word, group.filter((w) => w !== word));
  return map;
}
const SPELLED = lookup(SPELLINGS);
const ALIASES = lookup(SYNONYMS);
const othersFor = (map, word) => map.get(word) || map.get(singular(word)) || [];

const str = (v) => (typeof v === 'string' ? v : '');
const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : []);

// Only Latin accents are stripped: Bengali and Hindi vowel signs are also "marks" and must survive.
const fold = (s) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFC')
  .toLowerCase().replace(/['’‘`\u200b-\u200d]/g, '');
const words = (s) => (fold(s).match(/[\p{L}\p{M}\p{N}]+/gu) || []).map((w) => w.slice(0, MAX_TERM));
const sentence = (s) => {
  const t = s.replace(/-/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
};

function singular(w) {
  if (w.length <= 3 || !w.endsWith('s') || w.endsWith('ss')) return w;
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (/(ches|shes|sses|xes)$/.test(w)) return w.slice(0, -2);
  return w.slice(0, -1);
}

// Folds the usual ways of writing Indian names and Bengali/Hindi words in English letters.
function soundKey(w) {
  if (!/^[a-z]+$/.test(w)) return '';
  return w
    .replace(/ee|ii/g, 'i').replace(/oo/g, 'u')
    .replace(/y$/, 'i').replace(/y|z/g, 'j')
    .replace(/(?!^)h/g, '')
    .replace(/[vw]/g, 'b').replace(/o/g, 'a')
    .replace(/(.)\1+/g, '$1');
}

const typoLimit = (w) => (w.length <= 3 || /\p{N}/u.test(w) ? 0 : w.length < 8 ? 1 : 2);

// Damerau-Levenshtein (adjacent swaps count once), giving up past max.
// With asPrefix, the distance from a to the closest beginning of b.
function distance(a, b, max, asPrefix = false) {
  const over = max + 1;
  if (a.length - b.length > max || (!asPrefix && b.length - a.length > max)) return over;
  const n = asPrefix ? Math.min(b.length, a.length + max) : b.length;
  let before = [];
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let low = i;
    for (let j = 1; j <= n; j++) {
      let d = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, before[j - 2] + 1);
      row[j] = d;
      if (d < low) low = d;
    }
    if (low > max) return over;
    before = prev;
    prev = row;
  }
  return Math.min(asPrefix ? Math.min(...prev) : prev[n], over);
}

function dateEntry(date) {
  const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(str(date));
  if (!m) return null;
  const [, year, mm, dd] = m;
  const month = MONTHS[Number(mm) - 1];
  const day = Number(dd) ? String(Number(dd)) : '';
  const text = [day, month && sentence(month), year].filter(Boolean).join(' ');
  const tokens = [day, month, year].filter(Boolean);
  return { type: 'date', text, tokens: dd && dd !== day ? [...tokens, dd] : tokens };
}

export function buildIndex(photos, { peopleById = new Map() } = {}) {
  const terms = new Map(); // word -> { docs, ents, person }
  const docs = [];
  const suggestions = new Map();
  const tokenCache = new Map();
  const tokensOf = (text) => {
    let t = tokenCache.get(text);
    if (!t) tokenCache.set(text, (t = words(text)));
    return t;
  };
  const offer = (type, id, text) => {
    const key = `${type}\n${id}`;
    const s = suggestions.get(key);
    if (s) s.count += 1;
    else suggestions.set(key, { type, id, text, count: 1, tokens: tokensOf(text) });
  };

  (Array.isArray(photos) ? photos : []).forEach((photo, doc) => {
    const entries = [];
    const add = (type, text) => { if (text) entries.push({ type, text, tokens: tokensOf(text) }); };

    for (const id of new Set(list(photo.people))) {
      const name = str(peopleById.get(id)?.name);
      if (!name) continue;
      add('person', name);
      offer('person', id, name);
    }
    const eventName = str(photo.event?.name);
    if (eventName) {
      add('event', eventName);
      offer('event', str(photo.event.id) || eventName, eventName);
    }
    const scene = str(photo.scene);
    if (scene) {
      add('place', sentence(scene));
      offer('place', scene, sentence(scene));
    }
    add('place', str(photo.place));
    add('place', str(photo.setting));
    const date = dateEntry(photo.date);
    if (date) entries.push(date);
    add('caption', str(photo.alt));
    for (const t of [...list(photo.activity), ...list(photo.objects), ...list(photo.mood)]) add('tag', t);
    for (const t of list(photo.text)) add('text', t);

    // Entries are in falling weight order, so the first time a word is seen is its best field.
    entries.forEach((entry, e) => {
      for (const token of entry.tokens) {
        let term = terms.get(token);
        if (!term) terms.set(token, (term = { docs: [], ents: [], person: false }));
        if (entry.type === 'person') term.person = true;
        if (term.docs[term.docs.length - 1] !== doc) {
          term.docs.push(doc);
          term.ents.push(e);
        }
      }
    });
    docs.push({ photo, entries });
  });

  const singulars = new Map();
  const vocab = [];
  for (const word of terms.keys()) {
    const s = singular(word);
    if (!singulars.has(s)) singulars.set(s, []);
    singulars.get(s).push(word);
    vocab.push({ word, sound: soundKey(word) });
  }
  return { docs, terms, singulars, vocab, suggestions: [...suggestions.values()] };
}

// The indexed words one query word stands for, from the strictest tier that finds any.
function expand(index, word) {
  const found = new Map(); // indexed word -> score factor
  const stem = singular(word);
  const addForms = (w, factor, pluralFactor) => {
    if (index.terms.has(w)) found.set(w, factor);
    for (const other of index.singulars.get(singular(w)) || []) if (!found.has(other)) found.set(other, pluralFactor);
  };
  const addPrefixed = (start, factor, keep = () => true) => {
    for (const { word: term } of index.vocab) if (term.startsWith(start) && !found.has(term) && keep(term)) found.set(term, factor);
  };

  addForms(word, FACTOR.exact, FACTOR.plural);
  for (const other of othersFor(SPELLED, word)) addForms(other, FACTOR.spelling, FACTOR.plural);
  if (found.size) {
    // Longer words too ("play" also finds "playground"), but a full name never brings in other people's names.
    if (word.length >= 4 && !/\p{N}/u.test(word)) addPrefixed(word, FACTOR.prefix, (term) => !index.terms.get(term).person);
    for (const other of othersFor(ALIASES, word)) if (index.terms.has(other) && !found.has(other)) found.set(other, FACTOR.alias);
    return { found, typo: null };
  }

  // A short number matches too many days and years to be worth completing.
  if (!SHORT_NUMBER.test(word)) {
    addPrefixed(word, FACTOR.prefix);
    if (stem !== word) addPrefixed(stem, FACTOR.prefix);
  }
  if (found.size) return { found, typo: null };

  const aliases = [...othersFor(SPELLED, word), ...othersFor(ALIASES, word)];
  for (const alias of aliases) addForms(alias, FACTOR.alias, FACTOR.alias);
  if (!found.size) for (const alias of aliases) if (alias.length >= 5) addPrefixed(alias, FACTOR.alias);
  if (found.size) return { found, typo: null };

  const max = typoLimit(word);
  if (!max) return { found, typo: null };
  const sound = soundKey(word);
  const closest = (asPrefix) => {
    let best = Infinity;
    let hits = [];
    for (const { word: term, sound: termSound } of index.vocab) {
      if (/\p{N}/u.test(term)) continue;
      let d = !asPrefix && sound.length >= 3 && sound === termSound ? 0.5 : distance(word, term, max, asPrefix);
      if (d > max || d > best) continue;
      if (d < best) { best = d; hits = []; }
      hits.push(term);
    }
    return hits;
  };
  let hits = closest(false);
  // A misspelt word that is still being typed.
  if (!hits.length && word.length >= 4) hits = closest(true);
  let typo = null;
  for (const term of hits) {
    found.set(term, FACTOR.typo);
    if (!typo || index.terms.get(term).docs.length > index.terms.get(typo).docs.length) typo = term;
  }
  return { found, typo };
}

function parseQuery(q) {
  // A typed ISO date is read as the words a date is indexed under.
  const text = str(q).slice(0, MAX_QUERY).replace(/\b(\d{4})-(\d{2})(?:-(\d{2}))?\b/g,
    (all, y, m, d) => (MONTHS[m - 1] ? `${d ? Number(d) : ''} ${MONTHS[m - 1]} ${y}` : all));
  const typed = words(text).slice(0, MAX_WORDS);
  const content = typed.filter((w) => !FILLER.has(w));
  return { typed, used: content.length ? content : typed };
}

// doc -> the best { entry, value } for one query word.
// With noDays, a short number ("class 5") is not read as the day of a date.
function matchDocs(index, found, noDays) {
  const hits = new Map();
  for (const [word, factor] of found) {
    const { docs, ents } = index.terms.get(word);
    const skipDates = noDays && SHORT_NUMBER.test(word);
    for (let i = 0; i < docs.length; i++) {
      const { entries } = index.docs[docs[i]];
      let entry = entries[ents[i]];
      if (skipDates && entry.type === 'date') entry = entries.find((e) => e.type !== 'date' && e.tokens.includes(word));
      if (!entry) continue;
      const value = WEIGHT[entry.type] * factor;
      const old = hits.get(docs[i]);
      if (!old || value > old.value) hits.set(docs[i], { entry, value });
    }
  }
  return hits;
}

const isAdjacent = (entries, first, second) => entries.some((e) => e.tokens.some((t, i) => i > 0 && second.has(t) && first.has(e.tokens[i - 1])));

function wordResults(index, expanded) {
  const dated = expanded.some((x) => [...x.found.keys()].some((w) => MONTHS.includes(w) || /^\d{4}$/.test(w)));
  const perWord = expanded.map((x) => matchDocs(index, x.found, !dated));
  const smallest = perWord.reduce((a, b) => (b.size < a.size ? b : a));
  const results = [];
  for (const doc of smallest.keys()) {
    if (!perWord.every((m) => m.has(doc))) continue;
    const { photo, entries } = index.docs[doc];
    const matches = perWord.map((m) => m.get(doc)).sort((a, b) => b.value - a.value);
    let score = matches.reduce((sum, m) => sum + m.value, 0);
    for (let i = 1; i < expanded.length; i++) {
      if (isAdjacent(entries, expanded[i - 1].found, expanded[i].found)) score += ADJACENT_BONUS;
    }
    const why = [];
    for (const { entry } of matches) {
      if (!why.some((w) => w.type === entry.type && w.text === entry.text)) why.push({ type: entry.type, text: entry.text });
    }
    results.push({ photo, score, why, doc });
  }
  // Best first, then newest, then the order the gallery already uses.
  results.sort((a, b) => b.score - a.score || str(b.photo.date).localeCompare(str(a.photo.date)) || a.doc - b.doc);
  return results;
}

export function search(index, q, { meaning } = {}) {
  const { typed, used } = parseQuery(q);
  if (!used.length) {
    const all = str(q).trim() ? [] : index.docs.map(({ photo }) => ({ photo, score: 0, why: [] }));
    return { results: all, corrected: null };
  }
  const expanded = used.map((word) => expand(index, word));
  const matched = wordResults(index, expanded);
  const results = matched.map(({ photo, score, why }) => ({ photo, score, why }));

  // Only a name typed in full counts; words that merely start or sound like a name are common.
  const namesPerson = expanded.some((x) => [...x.found].some(([w, factor]) => factor >= FACTOR.plural && index.terms.get(w).person));
  if (meaning instanceof Map && !namesPerson) {
    const seen = new Set(matched.map((r) => r.doc));
    const near = [];
    index.docs.forEach(({ photo }, doc) => {
      const similarity = meaning.get(photo.id);
      if (!seen.has(doc) && similarity >= MEANING_THRESHOLD) near.push({ photo, similarity });
    });
    near.sort((a, b) => b.similarity - a.similarity);
    for (const { photo, similarity } of near.slice(0, MEANING_LIMIT)) {
      results.push({ photo, score: similarity * MEANING_SCALE, why: [{ type: 'meaning', text: str(photo.alt) || 'Similar meaning' }] });
    }
  }

  let corrected = null;
  if (matched.length && expanded.some((x) => x.typo)) {
    const fixes = new Map(used.map((word, i) => [word, expanded[i].typo || word]));
    corrected = typed.map((w) => fixes.get(w) || w).join(' ');
  }
  return { results, corrected };
}

// How well one typed word fits a name: 0 is no fit, below 2 is a guess.
function fit(word, tokens) {
  const stem = singular(word);
  const aliases = [...othersFor(SPELLED, word), ...othersFor(ALIASES, word)];
  const max = typoLimit(word);
  const sound = max ? soundKey(word) : '';
  let best = 0;
  for (const token of tokens) {
    let quality = 0;
    if (token === word || singular(token) === stem) quality = 4;
    else if (token.startsWith(word)) quality = 3;
    else if (aliases.includes(token)) quality = 2;
    else if (max && ((sound.length >= 3 && sound === soundKey(token)) || distance(word, token, max, true) <= max)) quality = 1;
    if (quality > best) best = quality;
  }
  return best;
}

export function suggest(index, q, limit = 8) {
  const { used } = parseQuery(q);
  if (!used.length) return [];
  let found = [];
  for (const s of index.suggestions) {
    let total = 0;
    let worst = Infinity;
    for (const word of used) {
      const quality = fit(word, s.tokens);
      total += quality;
      worst = Math.min(worst, quality);
      if (!quality) break;
    }
    if (worst) found.push({ s, total, guess: worst < 2 });
  }
  if (found.some((f) => !f.guess)) found = found.filter((f) => !f.guess);
  found.sort((a, b) => b.total - a.total || b.s.count - a.s.count || a.s.text.localeCompare(b.s.text));
  return found.slice(0, Math.max(0, limit)).map(({ s: { type, id, text, count } }) => ({ type, id, text, count }));
}
