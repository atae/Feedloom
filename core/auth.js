// Password login for server mode (phone / other devices). The desktop app uses a per-launch token instead.
// A successful login sets a long-lived, HttpOnly, SameSite=Strict session cookie; sessions are stored hashed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const COOKIE = 'fl_session';
const YEAR = 365 * 24 * 3600;

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(pw), salt, 32);
  return `scrypt:${salt.toString('hex')}:${key.toString('hex')}`;
}
export function checkPassword(pw, stored) {
  const [kind, salt, hex] = String(stored || '').split(':');
  if (kind !== 'scrypt' || !salt || !hex) return false;
  const key = crypto.scryptSync(String(pw), Buffer.from(salt, 'hex'), 32);
  const want = Buffer.from(hex, 'hex');
  return want.length === key.length && crypto.timingSafeEqual(want, key);
}

export class Auth {
  constructor(dataDir) {
    this.passFile = path.join(dataDir, 'password');
    this.sessFile = path.join(dataDir, 'sessions.json');
    this.sessions = readJson(this.sessFile) || {};
    this.failures = new Map(); // ip -> { n, until }
  }
  hasPassword() { return fs.existsSync(this.passFile); }
  setPassword(pw) {
    if (String(pw || '').length < 8) throw new Error('Use a password of at least 8 characters');
    fs.mkdirSync(path.dirname(this.passFile), { recursive: true });
    fs.writeFileSync(this.passFile, hashPassword(pw), { mode: 0o600 });
    this.sessions = {}; this.save(); // changing the password signs every device out
  }
  /** Returns a cookie value on success. Slows down repeated failures from one address. */
  login(pw, { ip = '', device = '' } = {}) {
    const f = this.failures.get(ip);
    if (f && f.until > Date.now()) throw Object.assign(new Error('Too many attempts. Wait a minute and try again.'), { status: 429 });
    const stored = fs.existsSync(this.passFile) ? fs.readFileSync(this.passFile, 'utf8').trim() : '';
    if (!stored || !checkPassword(pw, stored)) {
      const n = (f?.n || 0) + 1;
      this.failures.set(ip, { n, until: n >= 5 ? Date.now() + 60_000 : 0 });
      throw Object.assign(new Error('Wrong password'), { status: 401 });
    }
    this.failures.delete(ip);
    const raw = crypto.randomBytes(32).toString('base64url');
    this.sessions[sha(raw)] = { created: Date.now(), seen: Date.now(), device: String(device).slice(0, 120) };
    this.save();
    return raw;
  }
  valid(raw) {
    if (!raw) return false;
    const s = this.sessions[sha(raw)];
    if (!s) return false;
    if (Date.now() - s.seen > 3600e3) { s.seen = Date.now(); this.save(); }
    return true;
  }
  logout(raw) { if (raw) { delete this.sessions[sha(raw)]; this.save(); } }
  list() { return Object.entries(this.sessions).map(([id, s]) => ({ id: id.slice(0, 8), ...s })); }
  save() { fs.mkdirSync(path.dirname(this.sessFile), { recursive: true }); fs.writeFileSync(this.sessFile, JSON.stringify(this.sessions), { mode: 0o600 }); }
}

export function sessionFrom(req) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return decodeURIComponent(v.join('='));
  }
  return null;
}
export function sessionCookie(value, req, { clear = false } = {}) {
  const secure = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
  return `${COOKIE}=${clear ? '' : encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${clear ? 0 : YEAR}${secure ? '; Secure' : ''}`;
}

function sha(s) { return crypto.createHash('sha256').update(s).digest('hex'); }
function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } }
