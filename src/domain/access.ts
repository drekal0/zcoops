// Short tags and admin PINs.
//
// A TAG is a short, public, organizer-chosen name for a pool: letters and
// numbers only, 3 to 24 long, unique, case-insensitive (stored uppercase).
// It makes the claim link short: /c/ETHSAFARI26. Tags are guessable by design,
// so a tag alone never grants admin access.
//
// A PIN, set by the organizer, unlocks the admin page together with the tag
// (/c/ETHSAFARI26/admin), for organizers on a device that doesn't remember the
// pool. PINs are stored as scrypt hashes with a per-PIN salt, compared in
// constant time, and wrong guesses lock the pool's PIN login with escalating
// lockouts. The long manage key keeps working regardless.
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "crypto";
import { promisify } from "util";
import { db, now } from "@/lib/db";
import { checkPin, checkTag } from "./access-rules";

export { checkPin, checkTag, PIN_MAX, PIN_MIN, TAG_MAX, TAG_MIN } from "./access-rules";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, keylen: number, opts: object) => Promise<Buffer>;

// --- Tags --------------------------------------------------------------------

export type SetTagResult = { ok: true; tag: string | null } | { ok: false; error: string; taken?: boolean };

export async function setTag(poolId: string, raw: unknown): Promise<SetTagResult> {
  const c = checkTag(raw);
  if (!c.ok) return c;
  try {
    await db().execute({ sql: `UPDATE pools SET tag = ? WHERE id = ?`, args: [c.tag, poolId] });
  } catch (e: any) {
    if (/UNIQUE/i.test(String(e?.message ?? e))) return { ok: false, taken: true, error: `The tag ${c.tag} is already taken.` };
    throw e;
  }
  return { ok: true, tag: c.tag };
}

export async function poolIdForTag(raw: string): Promise<string | null> {
  const c = checkTag(raw);
  if (!c.ok || !c.tag) return null;
  const r = await db().execute({ sql: `SELECT id FROM pools WHERE tag = ?`, args: [c.tag] });
  return r.rows[0] ? String((r.rows[0] as any).id) : null;
}

// --- PINs --------------------------------------------------------------------

const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEYLEN = 32;

export async function hashPin(pin: string): Promise<string> {
  const salt = randomBytes(16);
  const h = await scrypt(pin, salt, KEYLEN, SCRYPT);
  return `s1$${salt.toString("base64")}$${h.toString("base64")}`;
}

export async function verifyPin(stored: string | null | undefined, pin: string): Promise<boolean> {
  if (!stored || typeof pin !== "string") return false;
  const [v, saltB64, hashB64] = stored.split("$");
  if (v !== "s1" || !saltB64 || !hashB64) return false;
  const want = Buffer.from(hashB64, "base64");
  const got = await scrypt(pin, Buffer.from(saltB64, "base64"), want.length, SCRYPT);
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function setPin(poolId: string, raw: unknown) {
  const c = checkPin(raw);
  if (!c.ok) return c;
  const hash = c.pin ? await hashPin(c.pin) : null;
  await db().execute({ sql: `UPDATE pools SET pin_hash = ? WHERE id = ?`, args: [hash, poolId] });
  // A new PIN starts with a clean slate.
  await db().execute({ sql: `DELETE FROM pin_attempts WHERE pool_id = ?`, args: [poolId] });
  return { ok: true as const, pinSet: !!hash };
}

// --- Tag + PIN login with lockout ---------------------------------------------

export const MAX_FAILURES = 5;
export const BASE_LOCK_SECONDS = 15 * 60;
export const MAX_LOCK_SECONDS = 24 * 3600;

/** 15 min, 30 min, 1 h, 2 h ... capped at 24 h, for the Nth lockout. */
export function lockSeconds(lockouts: number): number {
  return Math.min(MAX_LOCK_SECONDS, BASE_LOCK_SECONDS * 2 ** Math.max(0, lockouts - 1));
}

export type LoginResult =
  | { ok: true; poolId: string; manageKey: string }
  | { ok: false; reason: "invalid"; remaining?: number }
  | { ok: false; reason: "locked"; retryAt: number };

/**
 * Exchange tag + PIN for the pool's manage key. Unknown tags, pools without a
 * PIN, and wrong PINs all answer the same "invalid" so the response never says
 * which part was wrong.
 */
export async function loginWithTag(rawTag: unknown, pin: unknown, t = now()): Promise<LoginResult> {
  const c = typeof rawTag === "string" ? checkTag(rawTag) : null;
  if (!c || !c.ok || !c.tag || typeof pin !== "string" || !pin) return { ok: false, reason: "invalid" };

  const r = await db().execute({ sql: `SELECT id, manage_key, pin_hash FROM pools WHERE tag = ?`, args: [c.tag] });
  const pool = r.rows[0] as any;
  if (!pool) return { ok: false, reason: "invalid" };
  const poolId = String(pool.id);

  const a = await db().execute({ sql: `SELECT failures, lockouts, locked_until FROM pin_attempts WHERE pool_id = ?`, args: [poolId] });
  const att = a.rows[0] as any;
  if (att && Number(att.locked_until ?? 0) > t) return { ok: false, reason: "locked", retryAt: Number(att.locked_until) };

  if (pool.pin_hash && (await verifyPin(String(pool.pin_hash), pin))) {
    await db().execute({ sql: `DELETE FROM pin_attempts WHERE pool_id = ?`, args: [poolId] });
    return { ok: true, poolId, manageKey: String(pool.manage_key) };
  }

  // Count the failure atomically; the fifth in a row locks.
  const up = await db().execute({
    sql: `INSERT INTO pin_attempts (pool_id, failures, lockouts, locked_until, updated_at)
          VALUES (?, 1, 0, NULL, ?)
          ON CONFLICT(pool_id) DO UPDATE SET failures = pin_attempts.failures + 1, updated_at = excluded.updated_at
          RETURNING failures, lockouts`,
    args: [poolId, t],
  });
  const row = up.rows[0] as any;
  const failures = Number(row.failures);
  if (failures >= MAX_FAILURES) {
    const lockouts = Number(row.lockouts) + 1;
    const until = t + lockSeconds(lockouts);
    await db().execute({
      sql: `UPDATE pin_attempts SET failures = 0, lockouts = ?, locked_until = ? WHERE pool_id = ?`,
      args: [lockouts, until, poolId],
    });
    return { ok: false, reason: "locked", retryAt: until };
  }
  return { ok: false, reason: "invalid", remaining: MAX_FAILURES - failures };
}
