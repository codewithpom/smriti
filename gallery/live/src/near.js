// Near You: the emergency contact store. One object holds it all; see CONTRACT.md.
// Requests interleave at every await, crypto included, so each limit is checked and counted in one
// synchronous stretch of SQL, and anything read before an await is read again after it.
import { contact, rankNear } from './near-rank.js';

const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, WEEK = 7 * DAY;
const SESSION = 10 * MINUTE;
const ROUNDS = 100000;
const FREE_TRIES = 5, ADDRESS_TRIES = 20, DAILY_USES = 3, LOOKS = 2, MOST_TRUSTED = 5;
const TRIES_FROM_ONE_ADDRESS = 8, NEW_PEOPLE_A_DAY = 20, NEW_PEOPLE_A_WEEK = 40;
// Blocking and deleting must work even when the key is lost.
const KEYLESS = ['/roster', '/forget', '/block', '/end'];

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS roster (regno TEXT PRIMARY KEY, pid TEXT, name TEXT, close TEXT)',
  'CREATE TABLE IF NOT EXISTS blocked (regno TEXT PRIMARY KEY)',
  'CREATE TABLE IF NOT EXISTS profiles (regno TEXT PRIMARY KEY, salt BLOB, hash BLOB, iv BLOB, data BLOB, last_used INTEGER)',
  'CREATE TABLE IF NOT EXISTS tries (who TEXT PRIMARY KEY, n INTEGER, until INTEGER, at INTEGER)',
  'CREATE TABLE IF NOT EXISTS address_tries (id INTEGER PRIMARY KEY, address TEXT, who TEXT, at INTEGER)',
  // Apart from the profile, so deleting and saving again gives no new uses.
  'CREATE TABLE IF NOT EXISTS uses (id INTEGER PRIMARY KEY, regno TEXT, at INTEGER)',
  'CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, regno TEXT, until INTEGER, looks INTEGER)',
  // Who each login has been shown, and when first. Also apart from the profile.
  'CREATE TABLE IF NOT EXISTS seen (regno TEXT, other TEXT, at INTEGER, PRIMARY KEY (regno, other))',
  'CREATE TABLE IF NOT EXISTS told (regno TEXT PRIMARY KEY, at INTEGER)',
  // Every public call cleans these tables, so that must never read them whole.
  'CREATE INDEX IF NOT EXISTS tries_at ON tries (at)',
  'CREATE INDEX IF NOT EXISTS address_tries_at ON address_tries (at)',
  'CREATE INDEX IF NOT EXISTS address_tries_address ON address_tries (address, at)',
  'CREATE INDEX IF NOT EXISTS uses_at ON uses (at)',
  'CREATE INDEX IF NOT EXISTS sessions_until ON sessions (until)',
  'CREATE INDEX IF NOT EXISTS seen_at ON seen (at)',
];

const encoder = new TextEncoder();
const decoder = new TextDecoder();
// Workers give BLOBs back as ArrayBuffer, node:sqlite as Uint8Array.
const bytes = (value) => (value instanceof Uint8Array ? value : new Uint8Array(value));
const hex = (value) => Array.from(bytes(value), (b) => b.toString(16).padStart(2, '0')).join('');
const random = (length) => crypto.getRandomValues(new Uint8Array(length));
function same(a, b) {
  const x = bytes(a), y = bytes(b);
  let difference = x.length ^ y.length;
  for (let i = 0; i < x.length; i++) difference |= x[i] ^ y[i];
  return difference === 0;
}

const reply = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const ok = (more = {}) => reply({ ok: true, ...more });
const fail = (status, error, more = {}) => reply({ ok: false, error, ...more }, status);
const wait = (ms) => fail(429, 'wait', { retry: Math.ceil(ms / 1000) });

const text = (value) => (typeof value === 'string' ? value : '');
const isRegno = (value) => typeof value === 'string' && /^\d{4,6}$/.test(value);

// Both halves of the key are derived once; without a usable secret there is no store at all.
async function deriveKeys(secret) {
  const master = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  const derive = (label, algorithm, usages) => crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: encoder.encode(label) }, master, algorithm, false, usages);
  const mac = (label) => derive(label, { name: 'HMAC', hash: 'SHA-256', length: 256 }, ['sign']);
  const [data, pepper, address, who] = await Promise.all([
    derive('near data', { name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']),
    mac('near pepper'), mac('near address'), mac('near who'),
  ]);
  return { data, pepper, address, who };
}

function secretBytes(value) {
  try {
    const raw = Uint8Array.from(atob(text(value).trim()), (c) => c.charCodeAt(0));
    return raw.length >= 32 ? raw : null;
  } catch {
    return null;
  }
}

const keyedHex = async (key, value) => hex(await crypto.subtle.sign('HMAC', key, encoder.encode(value)));
const tokenHex = async (token) => hex(await crypto.subtle.digest('SHA-256', encoder.encode(token)));

async function hashPassword(pepper, password, salt) {
  const peppered = await crypto.subtle.sign('HMAC', pepper, encoder.encode(password));
  const key = await crypto.subtle.importKey('raw', peppered, 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ROUNDS }, key, 256));
}

// An IPv6 user owns a whole /64, so that is what gets counted.
function addressKey(ip) {
  const value = ip.trim().toLowerCase();
  if (!value.includes(':')) return value;
  const mapped = value.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1];
  const [head, tail] = value.split('::').map((part) => (part ? part.split(':') : []));
  const groups = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
  return groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':');
}

// '' for none, null for something that is not an Indian mobile.
function mobile(value) {
  if (value === undefined || value === null || value === '') return '';
  const match = text(value).replace(/[\s-]/g, '').match(/^(?:\+?91|0)?([6-9]\d{9})$/);
  return match ? `91${match[1]}` : null;
}

const RUNS = ['0123456789', 'abcdefghijklmnopqrstuvwxyz']
  .flatMap((run) => [run.repeat(11), [...run].reverse().join('').repeat(11)]);
const COMMON = /^(password|qwerty|iloveyou|welcome|admin|narendrapur|ramakrishna|smriti|mission)[^\p{L}\p{M}]*$/u;

function weakness(password, regno, name, numbers) {
  const length = [...password].length;
  // The contract has no reason of its own for "too long".
  if (length < 10 || length > 100) return 'short';
  const lower = password.toLowerCase();
  const parts = name.toLowerCase().split(/[^\p{L}\p{M}]+/u).filter((part) => [...part].length >= 4);
  const digits = password.replace(/\D/g, '');
  if (numbers.some((number) => number && digits.includes(number.slice(2)))) return 'personal';
  if (lower.includes(regno) || parts.some((part) => lower.includes(part))) return 'personal';
  if (/^(.)\1*$/su.test(lower) || RUNS.some((run) => run.includes(lower)) || COMMON.test(lower)) return 'common';
  return null;
}

function cleanPlace(place) {
  if (!place || !['Home', 'Hostel', 'Other'].includes(place.label)) return null;
  const { label, pin, lat, lon } = place;
  const area = text(place.area).trim();
  if (!/^[1-9]\d{5}$/.test(text(pin)) || !/^[\p{L}\p{M}\p{Nd} .,'()&/-]{1,60}$/u.test(area)) return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < 6 || lat > 38 || lon < 68 || lon > 98) return null;
  return { label, pin, area, lat: round(lat), lon: round(lon) };
}
const round = (degrees) => Math.round(degrees * 100) / 100;

// The stored form of a profile, or the error that stops it being saved.
function cleanProfile(input, regno, members) {
  const phone = mobile(input.phone), parentPhone = mobile(input.parentPhone);
  if (phone === null || parentPhone === null) return { error: 'bad_phone' };
  if (!phone && !parentPhone) return { error: 'phone_needed' };
  if (parentPhone && input.parentOk !== true) return { error: 'parent_ok_needed' };
  const handle = input.instagram ?? '';
  const instagram = text(handle).replace(/^@/, '');
  if (handle !== '' && !/^[A-Za-z0-9._]{1,30}$/.test(instagram)) return { error: 'bad_instagram' };
  if (!Array.isArray(input.places) || !input.places.length) return { error: 'place_needed' };
  const places = input.places.length <= 2 ? input.places.map(cleanPlace) : [null];
  if (places.includes(null)) return { error: 'bad_place' };
  const trusted = input.trusted ?? [];
  if (!Array.isArray(trusted) || trusted.length > MOST_TRUSTED || new Set(trusted).size !== trusted.length
    || trusted.some((other) => !isRegno(other) || other === regno || !members.has(other))) return { error: 'bad_trusted' };
  return { profile: { phone, parentPhone, parentOk: input.parentOk === true, instagram, places, trusted } };
}

export class Near {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    for (const statement of SCHEMA) this.sql(statement);
    this.secret = secretBytes(env.NEAR_KEY);
    this.keyring = null;
  }

  sql(query, ...bindings) {
    return this.ctx.storage.sql.exec(query, ...bindings).toArray();
  }

  keys() {
    this.keyring ??= deriveKeys(this.secret);
    return this.keyring;
  }

  async fetch(request) {
    const routes = { '/roster': this.roster, '/me': this.me, '/save': this.save, '/forget': this.forget, '/block': this.block,
      '/login': this.login, '/near': this.near, '/end': this.end };
    const { pathname } = new URL(request.url);
    if (!this.secret && !KEYLESS.includes(pathname)) return fail(501, 'not_configured');
    if (request.method !== 'POST' || !Object.hasOwn(routes, pathname)) return fail(404, 'not_found');
    let body;
    try {
      body = await request.json();
    } catch {
      return fail(400, 'bad_request');
    }
    if (!body || typeof body !== 'object') return fail(400, 'bad_request');
    // Nothing about a failure leaves the object: a message could carry what was being handled.
    try {
      this.sweep(Date.now());
      return await routes[pathname].call(this, body);
    } catch {
      return fail(500, 'unavailable');
    }
  }

  sweep(now) {
    this.sql('DELETE FROM sessions WHERE until <= ?', now);
    this.sql('DELETE FROM tries WHERE at <= ?', now - DAY);
    this.sql('DELETE FROM address_tries WHERE at <= ?', now - DAY);
    this.sql('DELETE FROM seen WHERE at <= ?', now - WEEK);
    this.sql('DELETE FROM told WHERE at <= ?', now - DAY);
    this.sql('DELETE FROM uses WHERE at <= ?', now - DAY);
  }

  member(regno) {
    return this.sql('SELECT name, close FROM roster WHERE regno = ?', regno)[0] ?? null;
  }

  isBlocked(regno) {
    return this.sql('SELECT 1 AS x FROM blocked WHERE regno = ?', regno).length > 0;
  }

  stored(regno) {
    return this.sql('SELECT * FROM profiles WHERE regno = ?', regno)[0] ?? null;
  }

  // The profile of someone who may log in and appear: listed, not blocked, saved.
  eligible(regno) {
    return regno && this.member(regno) && !this.isBlocked(regno) ? this.stored(regno) : null;
  }

  async seal(regno, value) {
    const iv = random(12);
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(regno) },
      (await this.keys()).data, encoder.encode(JSON.stringify(value)));
    return { iv, data: new Uint8Array(data) };
  }

  async open(regno, row) {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(row.iv), additionalData: encoder.encode(regno) },
      (await this.keys()).data, bytes(row.data));
    return JSON.parse(decoder.decode(plain));
  }

  // Reads with `get` and decrypts until what was decrypted is still what is stored.
  async current(regno, get) {
    for (let row = get(); row;) {
      const value = await this.open(regno, row);
      const now = get();
      if (now && same(now.iv, row.iv)) return { row: now, value };
      row = now;
    }
    return null;
  }

  roster({ people }) {
    const valid = Array.isArray(people) && people.length > 0 && people.every((p) => p && isRegno(p.regno)
      && typeof p.pid === 'string' && text(p.name).trim() && p.close && typeof p.close === 'object' && !Array.isArray(p.close))
      && new Set(people.map((p) => p.regno)).size === people.length;
    if (!valid) return fail(400, 'bad_roster');
    this.ctx.storage.transactionSync(() => {
      this.sql('DELETE FROM roster');
      for (const { regno, pid, name, close } of people) {
        const weights = Object.entries(close).filter(([, weight]) => Number.isFinite(weight));
        this.sql('INSERT INTO roster (regno, pid, name, close) VALUES (?, ?, ?, ?)', regno, pid, name.trim(), JSON.stringify(Object.fromEntries(weights)));
      }
    });
    return ok({ people: people.length });
  }

  async me({ regno }) {
    if (!isRegno(regno)) return fail(400, 'bad_request');
    // Unreadable (a changed key) counts as not set up, so the person can save again.
    const saved = await this.current(regno, () => this.stored(regno)).catch(() => null);
    const self = this.member(regno);
    const close = self ? JSON.parse(self.close) : {};
    const people = self ? this.sql('SELECT regno, name FROM roster WHERE regno != ?', regno)
      .map((p) => ({ regno: p.regno, name: p.name, weight: close[p.regno] ?? 0 }))
      .sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name)) : [];
    let profile = null;
    if (saved) {
      const { phone, parentPhone, parentOk, instagram, places, trusted } = saved.value;
      const listed = new Set(people.map((p) => p.regno));
      // Someone who has left the list would make the next save fail.
      profile = { phone, parentPhone, parentOk, instagram, places, trusted: trusted.filter((t) => listed.has(t)), lastUsed: saved.row.last_used };
    }
    return ok({ member: Boolean(self), blocked: this.isBlocked(regno), profile, people });
  }

  async save({ regno, email, profile: input }) {
    if (!isRegno(regno) || !input || typeof input !== 'object') return fail(400, 'bad_request');
    const self = this.member(regno);
    if (!self) return fail(403, 'not_member');
    if (this.isBlocked(regno)) return fail(403, 'blocked');
    const members = new Set(this.sql('SELECT regno FROM roster').map((r) => r.regno));
    const { error, profile } = cleanProfile(input, regno, members);
    if (error) return fail(400, error);

    let password = null;
    if (input.password !== undefined && input.password !== null && input.password !== '') {
      password = text(input.password).trim();
      const why = weakness(password, regno, self.name, [profile.phone, profile.parentPhone]);
      if (why) return fail(400, 'weak_password', { why });
    } else if (!this.stored(regno)) {
      return fail(400, 'password_needed');
    }

    const salt = random(16);
    const hash = password === null ? null : await hashPassword((await this.keys()).pepper, password, salt);
    const { iv, data } = await this.seal(regno, { ...profile, email: text(email) });
    const who = await keyedHex((await this.keys()).who, regno);

    if (!this.member(regno)) return fail(403, 'not_member');
    if (this.isBlocked(regno)) return fail(403, 'blocked');
    const old = this.stored(regno);
    if (!hash) {
      if (!old) return fail(400, 'password_needed');
      this.sql('UPDATE profiles SET iv = ?, data = ? WHERE regno = ?', iv, data, regno);
    } else {
      this.ctx.storage.transactionSync(() => {
        this.sql('INSERT OR REPLACE INTO profiles (regno, salt, hash, iv, data, last_used) VALUES (?, ?, ?, ?, ?, ?)',
          regno, salt, hash, iv, data, old?.last_used ?? null);
        this.sql('DELETE FROM sessions WHERE regno = ?', regno);
        // The owner is signed in with Google here: guesses at the old password no longer matter.
        this.sql('DELETE FROM tries WHERE who = ?', who);
      });
    }
    return ok();
  }

  remove(regno) {
    this.sql('DELETE FROM profiles WHERE regno = ?', regno);
    this.sql('DELETE FROM sessions WHERE regno = ?', regno);
  }

  forget({ regno }) {
    if (!isRegno(regno)) return fail(400, 'bad_request');
    this.ctx.storage.transactionSync(() => this.remove(regno));
    return ok();
  }

  block({ regno, blocked }) {
    if (!isRegno(regno) || typeof blocked !== 'boolean') return fail(400, 'bad_request');
    this.ctx.storage.transactionSync(() => {
      if (!blocked) return this.sql('DELETE FROM blocked WHERE regno = ?', regno);
      this.sql('INSERT OR IGNORE INTO blocked (regno) VALUES (?)', regno);
      this.remove(regno);
    });
    return ok();
  }

  // Counts a try as wrong before anything is checked. Returns how to take it back, or how long to wait.
  reserveTry(who, address) {
    const now = Date.now();
    this.sweep(now);
    const today = this.sql('SELECT who, at FROM address_tries WHERE address = ? ORDER BY at', address);
    const recent = today.filter((row) => row.at > now - HOUR);
    if (recent.length >= ADDRESS_TRIES) return { waitFor: recent[recent.length - ADDRESS_TRIES].at + HOUR - now };
    // Refused without counting, so that one address cannot keep someone's wait going all day.
    const same = today.filter((row) => row.who === who);
    if (same.length >= TRIES_FROM_ONE_ADDRESS) return { waitFor: same[same.length - TRIES_FROM_ONE_ADDRESS].at + DAY - now };
    const past = this.sql('SELECT n, until FROM tries WHERE who = ?', who)[0];
    if (past && past.until > now) return { waitFor: past.until - now };
    const n = (past?.n ?? 0) + 1;
    const until = n < FREE_TRIES ? 0 : now + Math.min(MINUTE * 2 ** (n - FREE_TRIES), 15 * MINUTE);
    this.sql('INSERT OR REPLACE INTO tries (who, n, until, at) VALUES (?, ?, ?, ?)', who, n, until, now);
    this.sql('INSERT INTO address_tries (address, who, at) VALUES (?, ?, ?)', address, who, now);
    return {
      undo: () => {
        this.sql('DELETE FROM tries WHERE who = ?', who);
        this.sql('DELETE FROM address_tries WHERE address = ? AND who = ?', address, who);
      },
    };
  }

  async login({ who, password, ip }) {
    const keys = await this.keys();
    const typed = text(who).trim().toLowerCase();
    const match = typed.match(/^(?:rkmv(\d{4,6})@gmail\.com|(\d{4,6}))$/);
    const regno = match ? match[1] ?? match[2] : null;
    // Only keyed hashes of what was typed and where from are stored.
    const [whoHash, address] = await Promise.all([keyedHex(keys.who, regno ?? typed), keyedHex(keys.address, addressKey(text(ip)))]);
    const attempt = this.reserveTry(whoHash, address);
    if (!attempt.undo) return wait(attempt.waitFor);

    // Unknown people get the same hash work, against nothing.
    const known = this.eligible(regno);
    const salt = known ? bytes(known.salt) : new Uint8Array(16);
    const hash = await hashPassword(keys.pepper, text(password).trim(), salt);
    const matches = same(hash, known ? known.hash : new Uint8Array(32));
    if (!known || !matches) return fail(401, 'wrong_login');

    const token = btoa(String.fromCharCode(...random(32))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const tokenHash = await tokenHex(token);
    // Still there, and still with the password that was checked.
    const saved = await this.current(regno, () => {
      const row = this.eligible(regno);
      return row && same(row.salt, salt) ? row : null;
    });
    if (!saved) return fail(401, 'wrong_login');

    const now = Date.now();
    attempt.undo();
    const used = this.sql('SELECT COUNT(*) AS n FROM uses WHERE regno = ? AND at > ?', regno, now - DAY)[0].n;
    if (used >= DAILY_USES) {
      // Someone knows the password, so the owner hears of it, but only once a day.
      this.sql('UPDATE profiles SET last_used = ? WHERE regno = ?', now, regno);
      if (!this.sql('SELECT 1 AS x FROM told WHERE regno = ?', regno).length) {
        this.sql('INSERT INTO told (regno, at) VALUES (?, ?)', regno, now);
        this.tell(saved.value.email, now);
      }
      return fail(429, 'daily_limit');
    }
    const until = now + SESSION;
    this.ctx.storage.transactionSync(() => {
      this.sql('INSERT INTO uses (regno, at) VALUES (?, ?)', regno, now);
      this.sql('INSERT INTO sessions (token, regno, until, looks) VALUES (?, ?, ?, 0)', tokenHash, regno, until);
      this.sql('UPDATE profiles SET last_used = ? WHERE regno = ?', now, regno);
    });
    this.tell(saved.value.email, now);
    return ok({ token, until, name: this.member(regno).name, parentPhone: saved.value.parentPhone, usesLeft: DAILY_USES - used - 1 });
  }

  // Tells the owner of the profile. The login never waits for it or fails with it.
  tell(to, when) {
    const { NEAR_MAIL_URL: url, NEAR_MAIL_KEY: key } = this.env;
    if (!url || !key || !to) return;
    const send = async () => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, to, when }) });
    this.ctx.waitUntil(send().catch(() => {}));
  }

  async near({ token, lat, lon }) {
    if (!text(token)) return fail(401, 'session_over');
    const tokenHash = await tokenHex(token);
    const session = () => this.sql('SELECT regno, looks FROM sessions WHERE token = ? AND until > ?', tokenHash, Date.now())[0];
    const open = session();
    if (!open || !this.eligible(open.regno)) return fail(401, 'session_over');
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return fail(400, 'bad_location');
    if (open.looks >= LOOKS) return fail(429, 'no_looks_left');
    this.sql('UPDATE sessions SET looks = looks + 1 WHERE token = ?', tokenHash);

    // Anyone saved, forgotten or blocked while decrypting is picked up by reading again.
    const opened = new Map();
    let rows;
    for (;;) {
      rows = this.sql(`SELECT p.regno, p.iv, p.data, r.name FROM profiles p JOIN roster r ON r.regno = p.regno
        WHERE p.regno NOT IN (SELECT regno FROM blocked)`);
      const fresh = rows.filter((row) => !opened.has(hex(row.iv)));
      if (!fresh.length) break;
      // One unreadable profile must not take the list away from everyone else.
      await Promise.all(fresh.map(async (row) => opened.set(hex(row.iv), await this.open(row.regno, row).catch(() => null))));
    }
    const self = rows.find((row) => row.regno === open.regno);
    if (!session() || !self) return fail(401, 'session_over');

    const own = opened.get(hex(self.iv));
    if (!own) return fail(500, 'unavailable');
    const trusted = new Set(own.trusted);
    const close = JSON.parse(this.member(open.regno).close);
    const now = Date.now();
    this.sweep(now);
    const seen = new Map(this.sql('SELECT other, at FROM seen WHERE regno = ?', open.regno).map((row) => [row.other, row.at]));
    const today = [...seen.values()].filter((at) => at > now - DAY).length;
    const room = Math.max(0, Math.min(NEW_PEOPLE_A_DAY - today, NEW_PEOPLE_A_WEEK - seen.size));
    const others = rows.filter((row) => row !== self && opened.get(hex(row.iv))).map((row) => {
      const { phone, parentPhone, instagram, places } = opened.get(hex(row.iv));
      return { regno: row.regno, name: row.name, places, phone, parentPhone, instagram,
        trusted: trusted.has(row.regno), known: seen.has(row.regno), weight: close[row.regno] ?? 0 };
    });
    const people = rankNear({ lat: round(lat), lon: round(lon) }, others, room);
    this.ctx.storage.transactionSync(() => {
      for (const person of people) if (!person.trusted) this.sql('INSERT OR IGNORE INTO seen (regno, other, at) VALUES (?, ?, ?)', open.regno, person.regno, now);
    });
    return ok({ people: people.map(contact), looksLeft: LOOKS - open.looks - 1 });
  }

  async end({ token }) {
    if (text(token)) this.sql('DELETE FROM sessions WHERE token = ?', await tokenHex(token));
    return ok();
  }
}
