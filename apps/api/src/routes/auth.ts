import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { Router, type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { credentialsSchema, type User } from "@papertrail/shared";
import type { Config } from "../config.ts";
import { type DB, now } from "../db.ts";
import { HttpError, parseBody } from "../http.ts";

export const SESSION_COOKIE = "pt_session";
const SESSION_DAYS = 7;
const BCRYPT_ROUNDS = 12;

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

export function authRouter(db: DB, config: Config, opts: { rateLimit: boolean }) {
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
    startSession(res, user.id);
    res.status(201).json({ user });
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
    const ok = await bcrypt.compare(password, row?.password_hash ?? dummyHash);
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

  router.get("/me", requireAuth, (req, res) => {
    res.json({ user: currentUser(req) });
  });

  return router;
}
