import crypto from "node:crypto";
import { query, one, lit } from "./db.js";

const SCRYPT_KEYLEN = 64;
export const rememberedSessionSeconds = 30 * 24 * 60 * 60;
const browserSessionSeconds = 12 * 60 * 60;

export function canManageUsers(user) {
  return user?.email === "jdthimma@gmail.com";
}

export function canManageUserSessions(user, userId) {
  return canManageUsers(user) || Boolean(user && user.id === userId);
}

// ---------- Login rate-limiting ----------
// A single-owner app still shouldn't allow unlimited password guesses once
// it's reachable from the internet (the Oracle Cloud move). This is
// deliberately simple: an in-memory map, keyed by the email being attempted
// (case-insensitive) — after MAX_ATTEMPTS wrong passwords in a row for one
// email, that email is locked out for LOCKOUT_MS. A correct login clears its
// counter. Guessing against emails that don't exist never locks anything
// (each gets its own near-empty counter), which is fine — the real target is
// brute-forcing the password once the owner's one real email is known.
// In-memory means this resets on every server restart; acceptable for a
// single-process app with no hot reload anyway, and avoids adding a table
// (and DB round-trips on every keystroke of a guess) for something this small.
const FAILED_LOGINS = new Map(); // normalized email -> { count, lockedUntil }
const MAX_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

function normEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function loginLockStatus(email) {
  const rec = FAILED_LOGINS.get(normEmail(email));
  if (rec && rec.lockedUntil && rec.lockedUntil > Date.now()) {
    return { locked: true, retryAfterSeconds: Math.ceil((rec.lockedUntil - Date.now()) / 1000) };
  }
  return { locked: false };
}

function recordFailedLogin(email) {
  const key = normEmail(email);
  const rec = FAILED_LOGINS.get(key) || { count: 0, lockedUntil: 0 };
  rec.count += 1;
  if (rec.count >= MAX_ATTEMPTS) {
    rec.lockedUntil = Date.now() + LOCKOUT_MS;
    rec.count = 0; // the next window starts fresh once the lockout itself expires
  }
  FAILED_LOGINS.set(key, rec);
}

function clearFailedLogins(email) {
  FAILED_LOGINS.delete(normEmail(email));
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  const [scheme, salt, hash] = String(stored).split(":");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const check = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
  const expected = Buffer.from(hash, "hex");
  if (check.length !== expected.length) return false;
  return crypto.timingSafeEqual(check, expected);
}

function browserAndDevice(userAgent = "") {
  const browsers = [
    [/Edg(?:e|A|iOS)?\//, "Edge"], [/OPR\/|Opera\/|OPiOS\//, "Opera"],
    [/SamsungBrowser\//, "Samsung Internet"], [/Firefox\/|FxiOS\//, "Firefox"],
    [/Chrome\/|CriOS\//, "Chrome"], [/Version\/.*Safari\//, "Safari"],
  ];
  const devices = [
    [/iPhone/, "iPhone"], [/iPad|Macintosh.*Mobile\//, "iPad"], [/iPod/, "iPod"],
    [/Android/, "Android"], [/CrOS/, "ChromeOS"], [/Windows/, "Windows"],
    [/Macintosh/, "Mac"], [/Linux/, "Linux"],
  ];
  const browser = browsers.find(([pattern]) => pattern.test(userAgent))?.[1];
  const device = devices.find(([pattern]) => pattern.test(userAgent))?.[1];
  if (!browser && !device) return null;
  return `${browser || "Unknown browser"} on ${device || "unknown device"}`;
}

export async function login(email, password, remember = false, userAgent) {
  const lock = loginLockStatus(email);
  if (lock.locked) {
    const mins = Math.ceil(lock.retryAfterSeconds / 60);
    throw new Error(`Too many failed attempts. Try again in about ${mins} minute${mins === 1 ? "" : "s"}.`);
  }
  const user = await one(`SELECT id, name, password_hash FROM users WHERE email = ${lit(email)}`);
  if (!user || !verifyPassword(password, user.password_hash)) {
    recordFailedLogin(email);
    return null;
  }
  clearFailedLogins(email);
  const token = crypto.randomBytes(32).toString("hex");
  await query(
    `INSERT INTO sessions(token, user_id, expires_at, device_label, last_seen_at)
     VALUES ($1, $2, now() + make_interval(secs => $3), $4, now())`,
    [token, user.id, remember ? rememberedSessionSeconds : browserSessionSeconds, browserAndDevice(userAgent)]
  );
  return { token, name: user.name };
}

export async function logout(token) {
  if (!token) return;
  await query(`DELETE FROM sessions WHERE token = ${lit(token)}`);
}

export async function currentUser(token, userAgent) {
  if (!token) return null;
  const row = await one(
    `SELECT u.id, u.name, u.email, s.session_id, s.device_label,
       (s.last_seen_at IS NULL OR s.last_seen_at < date_trunc('minute', now())) AS visit_due
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = $1 AND s.expires_at > now()`, [token]
  );
  if (!row) return null;

  const { device_label, visit_due, ...user } = row;
  const deviceLabel = device_label ? null : browserAndDevice(userAgent);
  // The UI displays time to the minute, so requests within that minute can share one write.
  if (visit_due === "t" || deviceLabel) {
    await query(`UPDATE sessions SET last_seen_at = GREATEST(last_seen_at, now()),
                 device_label = COALESCE(device_label, $2)
                 WHERE token = $1 AND expires_at > now()`, [token, deviceLabel]);
  }
  return user;
}

export async function listActiveSessions(user) {
  return query(`SELECT session_id, user_id, device_label, extract(epoch FROM last_seen_at) AS last_seen_epoch
                FROM sessions WHERE expires_at > now() AND ($2::boolean OR user_id = $3)
                ORDER BY (session_id = $1) DESC, last_seen_at DESC NULLS LAST, expires_at DESC`,
    [user.session_id, canManageUsers(user), user.id]);
}

export async function revokeSession(userId, sessionId) {
  return one(`DELETE FROM sessions WHERE user_id = $1 AND session_id = $2 AND expires_at > now()
              RETURNING session_id`, [userId, sessionId]);
}

export function parseCookies(req) {
  const header = req.headers.cookie || "";
  const out = {};
  header.split(";").forEach((part) => {
    const idx = part.indexOf("=");
    if (idx === -1) return;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  });
  return out;
}
