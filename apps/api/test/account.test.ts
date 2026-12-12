import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { answerCache } from "../src/answerCache.ts";
import { GoogleAuthError, type GoogleOAuth, type GoogleProfile, profileFromIdToken } from "../src/auth/google.ts";
import type { Mail, Mailer } from "../src/auth/mailer.ts";
import { issueResetToken, newRecoveryCode, normalizeRecoveryCode } from "../src/auth/recovery.ts";
import { travelPolicy } from "../scripts/samples.ts";
import { makeTestApp, signUp, uploadAndWait } from "./helpers.ts";

const PUBLIC_URL = "https://papertrail.example";

const outbox: Mail[] = [];
const mailer: Mailer = {
  async send(mail) {
    outbox.push(mail);
  },
};

/** Stands in for Google: any code maps to the profile registered for it. */
const googleAccounts = new Map<string, GoogleProfile>();
const seenVerifiers: string[] = [];
const google: GoogleOAuth = {
  authorizeUrl: (state, challenge) => `https://accounts.google.com/o/oauth2/v2/auth?state=${state}&code_challenge=${challenge}`,
  async profile(code, verifier) {
    seenVerifiers.push(verifier);
    const p = googleAccounts.get(code);
    if (!p) throw new GoogleAuthError("bad code");
    return p;
  },
};

const ctx = makeTestApp(undefined, { publicUrl: PUBLIC_URL }, { mailer, google });
afterAll(() => ctx.cleanup());

const count = (sql: string, ...args: unknown[]) => (ctx.db.prepare(sql).get(...args) as { n: number }).n;
const tokenFrom = (mail: Mail) => {
  const m = mail.text.match(/reset-password#token=([A-Za-z0-9_-]+)/);
  if (!m) throw new Error("no link in mail");
  return m[1]!;
};

describe("health", () => {
  it("reports which sign-in options are configured", async () => {
    expect((await request(ctx.app).get("/api/health")).body.auth).toEqual({ google: true, passwordReset: true });
    const bare = makeTestApp();
    expect((await request(bare.app).get("/api/health")).body.auth).toEqual({ google: false, passwordReset: false });
    await request(bare.app).post("/api/auth/forgot").send({ email: "a@example.com" }).expect(404);
    await request(bare.app).get("/api/auth/google").expect(404);
    bare.cleanup();
  });
});

describe("forgot password", () => {
  it("emails a single-use link built from PUBLIC_URL, never the Host header", async () => {
    const { agent, email } = await signUp(ctx.app);
    outbox.length = 0;
    const res = await request(ctx.app).post("/api/auth/forgot").set("Host", "evil.example").send({ email: email.toUpperCase() });
    expect(res.status).toBe(200);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.to).toBe(email);
    expect(outbox[0]!.text).toContain(`${PUBLIC_URL}/reset-password#token=`);
    expect(outbox[0]!.text).not.toContain("evil.example");
    // Only a hash of the token is stored.
    const token = tokenFrom(outbox[0]!);
    expect(count("SELECT COUNT(*) n FROM password_resets WHERE token_hash = ?", token)).toBe(0);

    const reset = request.agent(ctx.app);
    const done = await reset.post("/api/auth/reset").send({ token, password: "a brand new password" });
    expect(done.status).toBe(200);
    expect(done.body.user.email).toBe(email);
    expect((await reset.get("/api/auth/me")).status).toBe(200);

    // The old session is signed out, the old password stops working, the new one works.
    expect((await agent.get("/api/auth/me")).status).toBe(401);
    await request(ctx.app).post("/api/auth/login").send({ email, password: "correct horse battery" }).expect(401);
    await request(ctx.app).post("/api/auth/login").send({ email, password: "a brand new password" }).expect(200);

    // The link works once.
    const again = await request(ctx.app).post("/api/auth/reset").send({ token, password: "yet another password" });
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe("invalid_token");
  });

  it("answers the same for unknown emails and sends nothing", async () => {
    outbox.length = 0;
    const res = await request(ctx.app).post("/api/auth/forgot").send({ email: "nobody-here@example.com" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(outbox).toHaveLength(0);
  });

  it("rejects expired and made-up tokens, and limits emails per account", async () => {
    const { email, userId } = await signUp(ctx.app);
    outbox.length = 0;
    await request(ctx.app).post("/api/auth/forgot").send({ email }).expect(200);
    const token = tokenFrom(outbox[0]!);
    ctx.db.prepare("UPDATE password_resets SET expires_at = ? WHERE user_id = ?").run("2000-01-01T00:00:00.000Z", userId);
    expect((await request(ctx.app).post("/api/auth/reset").send({ token, password: "new password 123" })).status).toBe(400);
    const fake = "x".repeat(43);
    expect((await request(ctx.app).post("/api/auth/reset").send({ token: fake, password: "new password 123" })).status).toBe(400);

    // One email per account every 2 minutes; the link itself lasts 2 minutes.
    outbox.length = 0;
    for (let i = 0; i < 5; i++) await request(ctx.app).post("/api/auth/forgot").send({ email }).expect(200);
    expect(outbox).toHaveLength(1);
    const row = ctx.db.prepare("SELECT created_at, expires_at FROM password_resets WHERE user_id = ?").get(userId) as {
      created_at: string;
      expires_at: string;
    };
    expect(Date.parse(row.expires_at) - Date.parse(row.created_at)).toBeLessThanOrEqual(2 * 60_000 + 1000);
    // Two minutes later a new link can be sent.
    const earlier = new Date(Date.now() - 2 * 60_000 - 1000).toISOString();
    ctx.db.prepare("UPDATE password_resets SET created_at = ?, expires_at = ? WHERE user_id = ?").run(earlier, earlier, userId);
    await request(ctx.app).post("/api/auth/forgot").send({ email }).expect(200);
    expect(outbox).toHaveLength(2);
  });
});

describe("Google sign-in", () => {
  async function googleSignIn(agent: request.Agent, code: string) {
    const start = await agent.get("/api/auth/google");
    expect(start.status).toBe(302);
    const url = new URL(start.headers.location!);
    expect(url.host).toBe("accounts.google.com");
    const state = url.searchParams.get("state")!;
    expect(url.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    return agent.get(`/api/auth/google/callback?code=${code}&state=${state}`);
  }

  it("creates an account on first sign-in and signs in to the same one later", async () => {
    googleAccounts.set("code-new", { sub: "g-100", email: "newcomer@example.com" });
    const agent = request.agent(ctx.app);
    const res = await googleSignIn(agent, "code-new");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/app");
    const me = await agent.get("/api/auth/me");
    expect(me.body.user.email).toBe("newcomer@example.com");
    // PKCE: the verifier sent to Google is the one created for this sign-in.
    expect(seenVerifiers.at(-1)).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const again = request.agent(ctx.app);
    await googleSignIn(again, "code-new");
    expect((await again.get("/api/auth/me")).body.user.id).toBe(me.body.user.id);
    // A Google-only account has no password to guess.
    await request(ctx.app).post("/api/auth/login").send({ email: "newcomer@example.com", password: "" + "anything-at-all" }).expect(401);
  });

  it("refuses a callback whose state doesn't match the one it set", async () => {
    googleAccounts.set("code-x", { sub: "g-200", email: "x-user@example.com" });
    const agent = request.agent(ctx.app);
    await agent.get("/api/auth/google").expect(302);
    const forged = await agent.get("/api/auth/google/callback?code=code-x&state=attacker-chosen-state");
    expect(forged.headers.location).toBe("/login?error=google");
    expect((await agent.get("/api/auth/me")).status).toBe(401);
    // No cookie from the start step at all (e.g. a link sent to the victim).
    const cold = await request(ctx.app).get("/api/auth/google/callback?code=code-x&state=whatever");
    expect(cold.headers.location).toBe("/login?error=google");
    expect(count("SELECT COUNT(*) n FROM users WHERE email = 'x-user@example.com'")).toBe(0);
  });

  it("links to an existing account by email, clearing its unverified password and sessions", async () => {
    const { agent: oldSession, email, userId } = await signUp(ctx.app);
    const doc = await uploadAndWait(ctx, oldSession, await travelPolicy(1), "policy.pdf");
    googleAccounts.set("code-link", { sub: "g-300", email });

    const agent = request.agent(ctx.app);
    await googleSignIn(agent, "code-link");
    const me = await agent.get("/api/auth/me");
    expect(me.body.user.id).toBe(userId);
    // Same account, same documents.
    expect((await agent.get("/api/documents")).body.documents.map((d: { id: string }) => d.id)).toEqual([doc.id]);
    // Whoever set the old password can no longer get in.
    expect((await oldSession.get("/api/auth/me")).status).toBe(401);
    await request(ctx.app).post("/api/auth/login").send({ email, password: "correct horse battery" }).expect(401);
  });

  it("only ever shows a Google user their own documents", async () => {
    const other = await signUp(ctx.app);
    await uploadAndWait(ctx, other.agent, await travelPolicy(1), "policy.pdf");
    googleAccounts.set("code-iso", { sub: "g-400", email: "iso@example.com" });
    const agent = request.agent(ctx.app);
    await googleSignIn(agent, "code-iso");
    expect((await agent.get("/api/documents")).body.documents).toEqual([]);
    const ask = await agent.post("/api/chat/ask").send({ question: "What is the hotel cap in London?" });
    expect(ask.body.status).toBe("insufficient_evidence");
  });
});

describe("ID token checks", () => {
  const CLIENT = "client-123.apps.googleusercontent.com";
  const token = (claims: Record<string, unknown>) =>
    ["e30", Buffer.from(JSON.stringify(claims)).toString("base64url"), "sig"].join(".");
  const good = { iss: "https://accounts.google.com", aud: CLIENT, exp: 2_000_000_000, sub: "123", email: "A@Example.com", email_verified: true };

  it("accepts a valid token and normalises the email", () => {
    expect(profileFromIdToken(token(good), CLIENT, 1_900_000_000)).toEqual({ sub: "123", email: "a@example.com" });
  });

  it.each([
    ["wrong issuer", { iss: "https://evil.example" }],
    ["wrong audience", { aud: "someone-else" }],
    ["expired", { exp: 1 }],
    ["unverified email", { email_verified: false }],
    ["no subject", { sub: "" }],
  ])("rejects a token with %s", (_name, change) => {
    expect(() => profileFromIdToken(token({ ...good, ...change }), CLIENT, 1_900_000_000)).toThrow(GoogleAuthError);
  });
});

describe("deleting an account", () => {
  const tables = ["documents", "document_versions", "chunks", "sessions", "password_resets"];

  it("removes the account and everything in it, and nothing of anyone else's", async () => {
    const { agent, email, userId } = await signUp(ctx.app);
    const other = await signUp(ctx.app);
    await uploadAndWait(ctx, agent, await travelPolicy(1), "policy.pdf");
    const otherDoc = await uploadAndWait(ctx, other.agent, await travelPolicy(2), "policy.pdf");
    await agent.post("/api/chat/ask").send({ question: "What is the hotel cap in London?" });
    await request(ctx.app).post("/api/auth/forgot").send({ email }).expect(200);
    expect((await agent.get("/api/auth/me")).body.hasPassword).toBe(true);

    // Wrong confirmation or password: nothing happens.
    const typo = await agent.post("/api/auth/account/delete").send({ confirmEmail: "someone@else.com", password: "correct horse battery" });
    expect(typo.status).toBe(400);
    expect(typo.body.error.fields.confirmEmail).toBeTruthy();
    const wrong = await agent.post("/api/auth/account/delete").send({ confirmEmail: email, password: "wrong password" });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe("wrong_password");
    const noPassword = await agent.post("/api/auth/account/delete").send({ confirmEmail: email });
    expect(noPassword.status).toBe(400);
    expect(count("SELECT COUNT(*) n FROM users WHERE id = ?", userId)).toBe(1);

    const res = await agent.post("/api/auth/account/delete").send({ confirmEmail: email.toUpperCase(), password: "correct horse battery" });
    expect(res.status).toBe(204);

    expect(count("SELECT COUNT(*) n FROM users WHERE id = ?", userId)).toBe(0);
    for (const t of tables) expect(count(`SELECT COUNT(*) n FROM ${t} WHERE user_id = ?`, userId), t).toBe(0);
    expect(count("SELECT COUNT(*) n FROM chunks_fts WHERE user_id = ?", userId)).toBe(0);
    expect(fs.existsSync(path.join(ctx.dataDir, "uploads", userId))).toBe(false);
    expect(answerCache.countFor(userId)).toBe(0);
    expect((await agent.get("/api/auth/me")).status).toBe(401);
    await request(ctx.app).post("/api/auth/login").send({ email, password: "correct horse battery" }).expect(401);
    // The address is free to sign up again, to a new, empty account.
    const fresh = request.agent(ctx.app);
    await fresh.post("/api/auth/signup").send({ email, password: "another password" }).expect(201);
    expect((await fresh.get("/api/documents")).body.documents).toEqual([]);

    // The other user's account and documents are untouched.
    expect((await other.agent.get("/api/auth/me")).status).toBe(200);
    expect((await other.agent.get("/api/documents")).body.documents.map((d: { id: string }) => d.id)).toEqual([otherDoc.id]);
  });

  it("lets a Google-only account delete itself by confirming its email", async () => {
    googleAccounts.set("code-del", { sub: "g-500", email: "leaving@example.com" });
    const agent = request.agent(ctx.app);
    const start = await agent.get("/api/auth/google");
    const state = new URL(start.headers.location!).searchParams.get("state");
    await agent.get(`/api/auth/google/callback?code=code-del&state=${state}`).expect(302);
    expect((await agent.get("/api/auth/me")).body.hasPassword).toBe(false);
    await agent.post("/api/auth/account/delete").send({ confirmEmail: "leaving@example.com" }).expect(204);
    expect(count("SELECT COUNT(*) n FROM users WHERE email = 'leaving@example.com'")).toBe(0);
  });

  it("needs a session", async () => {
    await request(ctx.app).post("/api/auth/account/delete").send({ confirmEmail: "a@example.com", password: "x" }).expect(401);
  });
});

describe("recovery codes", () => {
  async function signUpWithCode(email: string, password = "first password 1") {
    const agent = request.agent(ctx.app);
    const res = await agent.post("/api/auth/signup").send({ email, password });
    expect(res.status).toBe(201);
    return { agent, userId: res.body.user.id as string, code: res.body.recoveryCode as string };
  }

  it("signup returns a code once; only its hash is stored", async () => {
    const { agent, userId, code } = await signUpWithCode("coded@example.com");
    expect(code).toMatch(/^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$/);
    const row = ctx.db.prepare("SELECT recovery_hash FROM users WHERE id = ?").get(userId) as { recovery_hash: string };
    expect(row.recovery_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(code.replace(/-/g, ""));
    const me = await agent.get("/api/auth/me");
    expect(me.body.hasRecoveryCode).toBe(true);
    expect(JSON.stringify(me.body)).not.toContain(code);
  });

  it("resets the password with email + code, then the code is used up and replaced", async () => {
    const { agent: oldSession, code } = await signUpWithCode("forgetful@example.com");
    const fresh = request.agent(ctx.app);
    // Typed loosely: lower case, spaces instead of dashes.
    const res = await fresh
      .post("/api/auth/recover")
      .send({ email: "Forgetful@example.com", recoveryCode: code.toLowerCase().replace(/-/g, " "), password: "second password 2" });
    expect(res.status).toBe(200);
    expect(res.body.recoveryCode).toMatch(/^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$/);
    expect(res.body.recoveryCode).not.toBe(code);
    expect((await fresh.get("/api/auth/me")).status).toBe(200);
    expect((await oldSession.get("/api/auth/me")).status).toBe(401);
    await request(ctx.app).post("/api/auth/login").send({ email: "forgetful@example.com", password: "second password 2" }).expect(200);

    // The used code no longer works; the new one does.
    const reuse = await request(ctx.app).post("/api/auth/recover").send({ email: "forgetful@example.com", recoveryCode: code, password: "third password 3" });
    expect(reuse.status).toBe(400);
    await request(ctx.app)
      .post("/api/auth/recover")
      .send({ email: "forgetful@example.com", recoveryCode: res.body.recoveryCode, password: "third password 3" })
      .expect(200);
  });

  it("gives the same answer for a wrong code, an unknown email and an account without a code", async () => {
    const { code } = await signUpWithCode("careful@example.com");
    googleAccounts.set("code-nocode", { sub: "g-600", email: "nocode@example.com" });
    const g = request.agent(ctx.app);
    const start = await g.get("/api/auth/google");
    await g.get(`/api/auth/google/callback?code=code-nocode&state=${new URL(start.headers.location!).searchParams.get("state")}`);
    expect((await g.get("/api/auth/me")).body.hasRecoveryCode).toBe(false);

    const tries = [
      { email: "careful@example.com", recoveryCode: newRecoveryCode() },
      { email: "nobody-at-all@example.com", recoveryCode: code },
      { email: "nocode@example.com", recoveryCode: code },
      { email: "careful@example.com", recoveryCode: "short" },
    ];
    const replies = await Promise.all(tries.map((t) => request(ctx.app).post("/api/auth/recover").send({ ...t, password: "whatever 12345" })));
    for (const r of replies) expect(r.status).toBe(400);
    expect(new Set(replies.map((r) => r.body.error.message)).size).toBe(1);
    // Nothing changed for the real account.
    await request(ctx.app).post("/api/auth/login").send({ email: "careful@example.com", password: "first password 1" }).expect(200);
  });

  it("makes a new code only with the password, and the old code stops working", async () => {
    const { agent, code } = await signUpWithCode("rotate@example.com");
    expect((await agent.post("/api/auth/recovery-code").send({})).status).toBe(400);
    expect((await agent.post("/api/auth/recovery-code").send({ password: "wrong" })).status).toBe(400);
    const res = await agent.post("/api/auth/recovery-code").send({ password: "first password 1" });
    expect(res.status).toBe(200);
    expect(res.body.recoveryCode).not.toBe(code);
    await request(ctx.app).post("/api/auth/recover").send({ email: "rotate@example.com", recoveryCode: code, password: "new password 99" }).expect(400);
    await request(ctx.app).post("/api/auth/recovery-code").send({ password: "first password 1" }).expect(401);
  });

  it("normalises look-alike characters", () => {
    expect(normalizeRecoveryCode("ab0o1-il ")).toBe("AB00111");
  });
});

describe("operator reset link", () => {
  it("issues a single-use token that resets the password through the API", async () => {
    const { email, userId } = await signUp(ctx.app);
    const token = issueResetToken(ctx.db, userId, 15);
    const agent = request.agent(ctx.app);
    await agent.post("/api/auth/reset").send({ token, password: "operator set 1" }).expect(200);
    await request(ctx.app).post("/api/auth/login").send({ email, password: "operator set 1" }).expect(200);
    await request(ctx.app).post("/api/auth/reset").send({ token, password: "again again 2" }).expect(400);
  });
});

