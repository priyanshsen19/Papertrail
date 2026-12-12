import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { Router, type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import fs from "node:fs/promises";
import path from "node:path";
import {
  credentialsSchema,
  deleteAccountSchema,
  forgotPasswordSchema,
  type MeResponse,
  newRecoveryCodeSchema,
  recoverSchema,
  type RecoverResponse,
  type RecoveryCodeResponse,
  resetPasswordSchema,
  type SignupResponse,
  type User,
} from "@papertrail/shared";
import { type GoogleOAuth, GoogleAuthError, pkcePair } from "../auth/google.ts";
import type { Mailer } from "../auth/mailer.ts";
import { issueResetToken, recoveryCodeMatches, setNewRecoveryCode } from "../auth/recovery.ts";
import type { Config } from "../config.ts";
import { type DB, checkpoint, deleteUserDocuments, now } from "../db.ts";
import { removeFiles } from "../ingest.ts";
import { HttpError, parseBody } from "../http.ts";
import { logEvent } from "../log.ts";

export const SESSION_COOKIE = "pt_session";
const SESSION_DAYS = 7;
const BCRYPT_ROUNDS = 12;
/** Holds the OAuth state and PKCE verifier between the redirect to Google and the callback. */
const OAUTH_COOKIE = "pt_oauth";
const OAUTH_COOKIE_PATH = "/api/auth/google";
const OAUTH_MINUTES = 10;
/** How long an emailed reset link stays valid. */
export const RESET_MINUTES = 2;
/** At most one reset email per account per this many minutes, so the form can't flood an inbox. */
const RESET_COOLDOWN_MINUTES = 2;

declare module "express-serve-static-core" {
  interface Request {
    user?: User;
  }
}

const hashToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

/** Attaches req.user when a valid session cookie is present. Never rejects. */
export function loadSession(db: DB) {
  const find = db.prepare<[string, string], { id: string; email: string }>(
    `SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
  );
  return (req: Request, _res: Response, next: NextFunction) => {
    const token: unknown = req.cookies?.[SESSION_COOKIE];
    if (typeof token === "string" && token.length >= 32) {
      const row = find.get(hashToken(token), now());
      if (row) req.user = { id: row.id, email: row.email };
    }
    next();
  };
}

/** Rejects unauthenticated requests. Mount in front of every private route. */
export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) throw new HttpError(401, "unauthenticated", "Please sign in to continue.");
  next();
}

/** The authenticated user. Only call behind requireAuth. */
export function currentUser(req: Request): User {
  if (!req.user) throw new HttpError(401, "unauthenticated", "Please sign in to continue.");
  return req.user;
}

export interface AuthOptions {
  rateLimit: boolean;
  /** Sends reset links; null when no mail server is configured ("Forgot password" is then off). */
  mailer: Mailer | null;
  /** Google sign-in; null when GOOGLE_CLIENT_ID/SECRET are not set. */
  google: GoogleOAuth | null;
}

const sameText = (a: string, b: string) =>
  a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function authRouter(db: DB, config: Config, opts: AuthOptions) {
  const { mailer, google } = opts;
  const router = Router();

  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: opts.rateLimit ? 30 : 10_000,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: { code: "rate_limited", message: "Too many attempts. Please wait a few minutes and try again." } },
  });

  function startSession(res: Response, userId: string) {
    const token = crypto.randomBytes(32).toString("base64url");
    const expires = new Date(Date.now() + SESSION_DAYS * 24 * 3600 * 1000);
    db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").run(
      hashToken(token),
      userId,
      now(),
      expires.toISOString(),
    );
    // Opportunistic cleanup of expired sessions.
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now());
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: config.cookieSecure,
      expires,
      path: "/",
    });
  }

  router.post("/signup", limiter, async (req, res) => {
    const { email, password } = parseBody(credentialsSchema, req.body);
    const existing = db.prepare("SELECT 1 FROM users WHERE email = ?").get(email);
    if (existing) {
      throw new HttpError(409, "email_taken", "An account with this email already exists. Try signing in.", {
        email: "An account with this email already exists.",
      });
    }
    const user: User = { id: crypto.randomUUID(), email };
    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    db.prepare("INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)").run(
      user.id,
      email,
      hash,
      now(),
    );
    const recoveryCode = setNewRecoveryCode(db, user.id);
    startSession(res, user.id);
    res.status(201).json({ user, recoveryCode } satisfies SignupResponse);
  });

  // Used to keep login timing similar whether or not the email exists.
  const dummyHash = bcrypt.hashSync("not-a-real-password", BCRYPT_ROUNDS);

  router.post("/login", limiter, async (req, res) => {
    const { email, password } = parseBody(credentialsSchema, req.body);
    const row = db
      .prepare<[string], { id: string; email: string; password_hash: string }>(
        "SELECT id, email, password_hash FROM users WHERE email = ?",
      )
      .get(email);
    // Google-only accounts have no password (''): compare against the dummy so they fail the same way.
    const ok = await bcrypt.compare(password, row?.password_hash || dummyHash);
    if (!row || !ok) throw new HttpError(401, "invalid_credentials", "Email or password is incorrect.");
    startSession(res, row.id);
    res.json({ user: { id: row.id, email: row.email } satisfies User });
  });

  router.post("/logout", (req, res) => {
    const token: unknown = req.cookies?.[SESSION_COOKIE];
    if (typeof token === "string") db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
    res.clearCookie(SESSION_COOKIE, { path: "/" });
    res.status(204).end();
  });

  // ------------------------------------------------------------ password reset

  router.post("/forgot", limiter, (req, res) => {
    if (!mailer) throw new HttpError(404, "not_available", "Password reset by email isn't set up on this server.");
    const { email } = parseBody(forgotPasswordSchema, req.body);
    const user = db.prepare<[string], { id: string; email: string }>("SELECT id, email FROM users WHERE email = ?").get(email);
    if (user) {
      db.prepare("DELETE FROM password_resets WHERE expires_at <= ?").run(now());
      const cooldownStart = new Date(Date.now() - RESET_COOLDOWN_MINUTES * 60_000).toISOString();
      const recent = (
        db.prepare("SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ? AND created_at > ?").get(user.id, cooldownStart) as { n: number }
      ).n;
      if (recent > 0) {
        logEvent("auth-reset", { outcome: "throttled", user: user.id });
      } else {
        const token = issueResetToken(db, user.id, RESET_MINUTES);
        // Built from the configured address, never the Host header: a forged
        // Host would otherwise mail a link to someone else's site.
        const link = `${config.publicUrl}/reset-password#token=${token}`;
        // Not awaited: the reply must take the same time whether or not the account exists.
        mailer
          .send({
            to: user.email,
            subject: "Reset your Papertrail password",
            text: [
              "Someone (hopefully you) asked to reset the password for your Papertrail account.",
              "",
              `Set a new password here. The link expires in ${RESET_MINUTES} minutes and can be used one time (you can ask for a new one any time after that):`,
              link,
              "",
              "If you didn't ask for this, ignore this email; your password stays the same.",
            ].join("\n"),
          })
          .then(
            () => logEvent("auth-reset", { outcome: "sent", user: user.id }),
            (err: unknown) => logEvent("auth-reset", { outcome: "send-failed", user: user.id, reason: err instanceof Error ? err.name : "error" }),
          );
      }
    }
    res.json({ ok: true });
  });

  router.post("/reset", limiter, async (req, res) => {
    const { token, password } = parseBody(resetPasswordSchema, req.body);
    // Delete-and-return in one statement: a link can be used once, even by two requests at the same moment.
    const row = db
      .prepare<[string, string], { user_id: string }>(
        "DELETE FROM password_resets WHERE token_hash = ? AND expires_at > ? RETURNING user_id",
      )
      .get(hashToken(token), now());
    if (!row) {
      throw new HttpError(400, "invalid_token", "This reset link has expired or was already used. Ask for a new one.");
    }
    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    db.transaction(() => {
      db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hash, row.user_id);
      db.prepare("DELETE FROM password_resets WHERE user_id = ?").run(row.user_id);
      // Whoever knew the old password is signed out everywhere.
      db.prepare("DELETE FROM sessions WHERE user_id = ?").run(row.user_id);
    })();
    logEvent("auth-reset", { outcome: "password-changed", user: row.user_id });
    const user = db.prepare<[string], User>("SELECT id, email FROM users WHERE id = ?").get(row.user_id)!;
    startSession(res, user.id);
    res.json({ user: { id: user.id, email: user.email } satisfies User });
  });

  // ------------------------------------------------------------ Google sign-in

  const googleCookie = { httpOnly: true, sameSite: "lax" as const, secure: config.cookieSecure, path: OAUTH_COOKIE_PATH };

  router.get("/google", limiter, (_req, res) => {
    if (!google) throw new HttpError(404, "not_available", "Google sign-in isn't set up on this server.");
    const state = crypto.randomBytes(24).toString("base64url");
    const { verifier, challenge } = pkcePair();
    res.cookie(OAUTH_COOKIE, `${state}.${verifier}`, { ...googleCookie, maxAge: OAUTH_MINUTES * 60_000 });
    res.redirect(302, google.authorizeUrl(state, challenge));
  });

  router.get("/google/callback", limiter, async (req, res) => {
    if (!google) throw new HttpError(404, "not_available", "Google sign-in isn't set up on this server.");
    const fail = (reason: string) => {
      logEvent("auth-google", { outcome: "failed", reason });
      res.redirect(302, "/login?error=google");
    };
    const saved: unknown = req.cookies?.[OAUTH_COOKIE];
    res.clearCookie(OAUTH_COOKIE, googleCookie);
    const { code, state, error } = req.query;
    if (typeof error === "string") return fail(error === "access_denied" ? "cancelled" : "google-error");
    if (typeof saved !== "string" || typeof state !== "string" || typeof code !== "string") return fail("missing-state");
    const [savedState, verifier] = saved.split(".");
    if (!savedState || !verifier || !sameText(savedState, state)) return fail("state-mismatch");

    let profile;
    try {
      profile = await google.profile(code, verifier);
    } catch (err) {
      return fail(err instanceof GoogleAuthError ? err.message.replace(/\s+/g, "-") : "token-exchange");
    }

    const userId = db.transaction((): string | null => {
      const linked = db.prepare<[string], { id: string }>("SELECT id FROM users WHERE google_sub = ?").get(profile.sub);
      if (linked) return linked.id;
      const byEmail = db
        .prepare<[string], { id: string; password_hash: string; google_sub: string | null }>(
          "SELECT id, password_hash, google_sub FROM users WHERE email = ?",
        )
        .get(profile.email);
      if (byEmail) {
        // Already linked to a different Google account with this address: don't guess.
        if (byEmail.google_sub) return null;
        // Google has proved this person owns the address; the existing account's
        // password was never checked against it, and may have been set by someone
        // else who signed up first. So the password is cleared and every session
        // signed out; the owner can set a new one with "Forgot password".
        db.prepare("UPDATE users SET google_sub = ?, password_hash = '' WHERE id = ?").run(profile.sub, byEmail.id);
        db.prepare("DELETE FROM sessions WHERE user_id = ?").run(byEmail.id);
        db.prepare("DELETE FROM password_resets WHERE user_id = ?").run(byEmail.id);
        logEvent("auth-google", { outcome: "linked", user: byEmail.id, password_cleared: byEmail.password_hash !== "" });
        return byEmail.id;
      }
      const id = crypto.randomUUID();
      db.prepare("INSERT INTO users (id, email, password_hash, google_sub, created_at) VALUES (?, ?, '', ?, ?)").run(
        id,
        profile.email,
        profile.sub,
        now(),
      );
      logEvent("auth-google", { outcome: "created", user: id });
      return id;
    })();
    if (!userId) return fail("email-linked-to-other-google-account");
    startSession(res, userId);
    res.redirect(302, "/app");
  });

  router.get("/me", requireAuth, (req, res) => {
    const user = currentUser(req);
    const row = db
      .prepare<[string], { password_hash: string; recovery_hash: string | null }>("SELECT password_hash, recovery_hash FROM users WHERE id = ?")
      .get(user.id);
    res.json({ user, hasPassword: !!row?.password_hash, hasRecoveryCode: !!row?.recovery_hash } satisfies MeResponse);
  });

  // ------------------------------------------------------------ recovery codes

  // Same reply for an unknown email, a wrong code, or an account without a code.
  const RECOVER_FAILED = "That email and recovery code don't match. Check the code, or use a reset link instead.";

  router.post("/recover", limiter, async (req, res) => {
    const { email, recoveryCode, password } = parseBody(recoverSchema, req.body);
    const row = db
      .prepare<[string], { id: string; email: string; recovery_hash: string | null }>("SELECT id, email, recovery_hash FROM users WHERE email = ?")
      .get(email);
    if (!row || !recoveryCodeMatches(row.recovery_hash, recoveryCode)) {
      logEvent("auth-recover", { outcome: "failed" });
      throw new HttpError(400, "recover_failed", RECOVER_FAILED, { recoveryCode: RECOVER_FAILED });
    }
    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    // Consume the code only if it's still the one checked: two requests can't both use it.
    const newCode = db.transaction(() => {
      const used = db.prepare("UPDATE users SET recovery_hash = NULL WHERE id = ? AND recovery_hash = ?").run(row.id, row.recovery_hash);
      if (used.changes !== 1) return null;
      db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hash, row.id);
      db.prepare("DELETE FROM password_resets WHERE user_id = ?").run(row.id);
      db.prepare("DELETE FROM sessions WHERE user_id = ?").run(row.id);
      return setNewRecoveryCode(db, row.id);
    })();
    if (!newCode) throw new HttpError(400, "recover_failed", RECOVER_FAILED, { recoveryCode: RECOVER_FAILED });
    logEvent("auth-recover", { outcome: "password-changed", user: row.id });
    startSession(res, row.id);
    res.json({ user: { id: row.id, email: row.email }, recoveryCode: newCode } satisfies RecoverResponse);
  });

  router.post("/recovery-code", limiter, requireAuth, async (req, res) => {
    const user = currentUser(req);
    const { password } = parseBody(newRecoveryCodeSchema, req.body);
    const row = db.prepare<[string], { password_hash: string }>("SELECT password_hash FROM users WHERE id = ?").get(user.id);
    // A session alone isn't enough: whoever makes a code can reset the password later.
    if (row?.password_hash && !(password && (await bcrypt.compare(password, row.password_hash)))) {
      throw new HttpError(400, "wrong_password", "That password isn't right.", { password: "That password isn't right." });
    }
    const recoveryCode = setNewRecoveryCode(db, user.id);
    logEvent("auth-recover", { outcome: "new-code", user: user.id });
    res.json({ recoveryCode } satisfies RecoveryCodeResponse);
  });

  // ------------------------------------------------------------ delete account

  /**
   * Delete the account and everything in it: documents (files, versions,
   * chunks, index rows, cached answers), sessions and reset links. Only this
   * user's rows are touched; the user row's foreign keys cascade the rest.
   */
  router.post("/account/delete", limiter, requireAuth, async (req, res) => {
    const user = currentUser(req);
    const { confirmEmail, password } = parseBody(deleteAccountSchema, req.body);
    // 400s, not 401s: a 401 would send the browser to the sign-in page.
    if (confirmEmail !== user.email.toLowerCase()) {
      throw new HttpError(400, "confirm_mismatch", "Type your email exactly as shown to confirm.", {
        confirmEmail: "This doesn't match your account's email.",
      });
    }
    const row = db.prepare<[string], { password_hash: string }>("SELECT password_hash FROM users WHERE id = ?").get(user.id);
    if (row?.password_hash && !(password && (await bcrypt.compare(password, row.password_hash)))) {
      throw new HttpError(400, "wrong_password", "That password isn't right.", { password: "That password isn't right." });
    }
    const { files } = db.transaction(() => {
      const removed = deleteUserDocuments(db, user.id);
      db.prepare("DELETE FROM users WHERE id = ?").run(user.id);
      return removed;
    })();
    await removeFiles(config.dataDir, files);
    await fs.rm(path.join(config.dataDir, "uploads", user.id), { recursive: true, force: true });
    checkpoint(db);
    logEvent("account-deleted", { user: user.id, documents_files: files.length });
    res.clearCookie(SESSION_COOKIE, { path: "/" });
    res.status(204).end();
  });

  return router;
}
