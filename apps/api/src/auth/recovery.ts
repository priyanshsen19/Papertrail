/**
 * Ways back into an account that don't depend on email:
 *
 *  - Recovery codes. One per account, shown to the user once (at signup, or
 *    when they make a new one) and stored only as a SHA-256 hash. Email + code
 *    resets the password. The code is random (100 bits), so a fast hash is
 *    enough and guessing is hopeless; it is consumed on use and replaced.
 *  - Reset tokens, the same single-use tokens the emailed links carry. Also
 *    issued by the operator command (scripts/reset-link.ts) for accounts that
 *    have no recovery code and no working email.
 */
import crypto from "node:crypto";
import { type DB, now } from "../db.ts";

// Crockford-style base32 without I, L, O, U: nothing that reads as another character.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const GROUPS = 4;
const GROUP_LENGTH = 5;

/** e.g. "K7QF2-M9XWD-3HTRP-VN6CJ": 20 characters × 5 bits = 100 bits. */
export function newRecoveryCode(): string {
  const bytes = crypto.randomBytes(GROUPS * GROUP_LENGTH);
  const chars = [...bytes].map((b) => ALPHABET[b % 32]); // 256 is a multiple of 32: no bias
  const groups: string[] = [];
  for (let i = 0; i < GROUPS; i++) groups.push(chars.slice(i * GROUP_LENGTH, (i + 1) * GROUP_LENGTH).join(""));
  return groups.join("-");
}

/** Accepts the code however it was typed: any case, with or without dashes or spaces. */
export function normalizeRecoveryCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
}

export const hashRecoveryCode = (code: string) =>
  crypto.createHash("sha256").update(`papertrail-recovery:${normalizeRecoveryCode(code)}`).digest("hex");

/** Sets a fresh recovery code for the user (replacing any old one) and returns it, to be shown once. */
export function setNewRecoveryCode(db: DB, userId: string): string {
  const code = newRecoveryCode();
  db.prepare("UPDATE users SET recovery_hash = ? WHERE id = ?").run(hashRecoveryCode(code), userId);
  return code;
}

/** Whether the code matches the user's stored recovery hash (constant-time). */
export function recoveryCodeMatches(storedHash: string | null, code: string): boolean {
  if (!storedHash || normalizeRecoveryCode(code).length !== GROUPS * GROUP_LENGTH) return false;
  const given = Buffer.from(hashRecoveryCode(code), "hex");
  const stored = Buffer.from(storedHash, "hex");
  return given.length === stored.length && crypto.timingSafeEqual(given, stored);
}

export const hashToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

/** A single-use password-reset token; only its hash is stored. */
export function issueResetToken(db: DB, userId: string, minutes: number): string {
  const token = crypto.randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").run(
    hashToken(token),
    userId,
    now(),
    new Date(Date.now() + minutes * 60_000).toISOString(),
  );
  return token;
}
