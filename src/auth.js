// Passwords and sign-in sessions.
// You sign in to the dashboard with OFFCUT_PASSWORD. Sessions are signed cookies;
// nothing else is stored.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const COOKIE = 'offcut_session';
const DAY = 86400e3;
const SCRYPT = { N: 16384, r: 8, p: 1 };

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(password), salt, 32, SCRYPT);
  return `scrypt$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export function checkPassword(password, stored) {
  const [kind, salt, key] = String(stored ?? '').split('$');
  if (kind !== 'scrypt' || !salt || !key) return false;
  const want = Buffer.from(key, 'base64url');
  const got = crypto.scryptSync(String(password), Buffer.from(salt, 'base64url'), want.length, SCRYPT);
  return crypto.timingSafeEqual(want, got);
}

export const sameText = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());

/** A password that's easy to read out and hard to guess: four groups of four letters and digits. */
export function newPassword() {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  const out = [];
  for (let i = 0; i < 16; i++) out.push(abc[crypto.randomInt(abc.length)]);
  return out.join('').match(/.{4}/g).join('-');
}

/** The secret that signs sessions: OFFCUT_SECRET, or one made once and kept in the data folder. */
export function loadSecret(env, dataDir) {
  if (env.OFFCUT_SECRET) return Buffer.from(String(env.OFFCUT_SECRET));
  const file = path.join(dataDir, 'session-secret');
  try { return fs.readFileSync(file); } catch { /* make one */ }
  const secret = crypto.randomBytes(32);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

/**
 * Sessions: who ('admin'), a version (so a new password signs people out),
 * and when it ends, signed with HMAC.
 */
export function sessions(secret, { days = 14, now = () => Date.now() } = {}) {
  const sign = (s) => crypto.createHmac('sha256', secret).update(s).digest('base64url');
  return {
    make(who, version = 0) {
      const body = Buffer.from(JSON.stringify({ w: who, v: version, e: now() + days * DAY })).toString('base64url');
      return `${body}.${sign(body)}`;
    },
    read(token) {
      const [body, sig] = String(token ?? '').split('.');
      if (!body || !sig) return null;
      const want = sign(body);
      if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
      try {
        const s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
        return s.e > now() ? { who: s.w, version: s.v } : null;
      } catch { return null; }
    },
  };
}

export function readCookie(header, name) {
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

export function sessionCookie(value, { secure, days = 14 } = {}) {
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${value ? days * 86400 : 0}${secure ? '; Secure' : ''}`;
}

/** Counts attempts per key in a sliding window. */
export function limiter({ max, windowMs, now = () => Date.now() }) {
  const hits = new Map();
  return {
    take(key) {
      const t = now();
      const list = (hits.get(key) ?? []).filter((x) => x > t - windowMs);
      if (list.length >= max) { hits.set(key, list); return false; }
      list.push(t);
      hits.set(key, list);
      if (hits.size > 10000) for (const [k, v] of hits) if (!v.some((x) => x > t - windowMs)) hits.delete(k);
      return true;
    },
  };
}
