import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { makeTestApp, signUp } from "./helpers.ts";

const ctx = makeTestApp();
afterAll(() => ctx.cleanup());

describe("authentication", () => {
  it("signs up, reads the session, logs out", async () => {
    const { agent, email } = await signUp(ctx.app);
    const me = await agent.get("/api/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email);

    await agent.post("/api/auth/logout").expect(204);
    await agent.get("/api/auth/me").expect(401);
  });

  it("stores only a hash of the session token and a bcrypt password hash", async () => {
    const { agent, userId } = await signUp(ctx.app);
    const res = await agent.get("/api/auth/me");
    expect(res.status).toBe(200);
    const sessions = ctx.db.prepare("SELECT token_hash FROM sessions WHERE user_id = ?").all(userId) as { token_hash: string }[];
    expect(sessions.length).toBeGreaterThan(0);
    expect(sessions[0]!.token_hash).toMatch(/^[0-9a-f]{64}$/);
    const user = ctx.db.prepare("SELECT password_hash FROM users WHERE id = ?").get(userId) as { password_hash: string };
    expect(user.password_hash).toMatch(/^\$2[aby]\$/);
  });

  it("rejects duplicate emails (case-insensitive) and bad input", async () => {
    const app = request(ctx.app);
    await app.post("/api/auth/signup").send({ email: "Dup@Example.com", password: "longenough1" }).expect(201);
    const dup = await app.post("/api/auth/signup").send({ email: "dup@example.com", password: "longenough1" });
    expect(dup.status).toBe(409);

    const short = await app.post("/api/auth/signup").send({ email: "x@example.com", password: "short" });
    expect(short.status).toBe(400);
    expect(short.body.error.fields.password).toMatch(/at least 8/);

    const bad = await app.post("/api/auth/signup").send({ email: "not-an-email", password: "longenough1" });
    expect(bad.status).toBe(400);
  });

  it("logs in with the right password only, with a generic error", async () => {
    const app = request(ctx.app);
    await app.post("/api/auth/signup").send({ email: "login@example.com", password: "right-password" }).expect(201);
    const wrong = await app.post("/api/auth/login").send({ email: "login@example.com", password: "wrong-password" });
    const unknown = await app.post("/api/auth/login").send({ email: "nobody@example.com", password: "wrong-password" });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
    const ok = await app.post("/api/auth/login").send({ email: "LOGIN@example.com", password: "right-password" });
    expect(ok.status).toBe(200);
    expect(ok.headers["set-cookie"]?.[0]).toMatch(/HttpOnly/i);
  });

  it("requires authentication for every private endpoint", async () => {
    const app = request(ctx.app);
    const id = "00000000-0000-4000-8000-000000000000";
    const checks = [
      app.get("/api/documents"),
      app.post("/api/documents"),
      app.delete("/api/documents"),
      app.get(`/api/documents/${id}`),
      app.get(`/api/documents/${id}/file`),
      app.post(`/api/documents/${id}/versions`),
      app.post(`/api/documents/${id}/restore`),
      app.delete(`/api/documents/${id}`),
      app.post("/api/chat/ask").send({ question: "anything at all" }),
    ];
    for (const res of await Promise.all(checks)) expect(res.status).toBe(401);
  });

  it("rejects state-changing requests from another origin", async () => {
    const res = await request(ctx.app)
      .post("/api/auth/login")
      .set("Origin", "https://evil.example")
      .send({ email: "login@example.com", password: "right-password" });
    expect(res.status).toBe(403);
  });
});
