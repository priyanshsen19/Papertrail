// Rate limits are keyed by client IP. Behind a hosting proxy (Hugging Face
// Spaces, etc.) the socket peer is always a proxy, so TRUST_PROXY decides which
// X-Forwarded-For entry is the client. These tests pin both sides: visitors get
// separate limits, and a client can't dodge its limit by forging the header.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { openDatabase } from "../src/db.ts";
import { IngestQueue } from "../src/ingest.ts";
import { ExtractiveModel } from "../src/llm/extractive.ts";

const cleanups: Array<() => void> = [];
afterEach(() => cleanups.splice(0).forEach((fn) => fn()));

function appBehindProxy(trustProxy: string) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "papertrail-proxy-"));
  const config = loadConfig({ dataDir, anthropicApiKey: null, geminiApiKeys: [], groqApiKey: null, providers: [], trustProxy });
  const db = openDatabase(dataDir);
  const app = createApp({ db, config, queue: new IngestQueue(db, dataDir), model: new ExtractiveModel(), rateLimit: true });
  cleanups.push(() => {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return app;
}

const badLogin = (app: ReturnType<typeof appBehindProxy>, forwardedFor: string) =>
  request(app)
    .post("/api/auth/login")
    .set("X-Forwarded-For", forwardedFor)
    .send({ email: "nobody@example.com", password: "wrong password" });

describe("client IP behind a hosting proxy", () => {
  it("gives each visitor their own limit when the host proxy is on a private network", async () => {
    const app = appBehindProxy("loopback, uniquelocal");
    // Host proxy at 10.0.0.2 appended the real client IP.
    for (let i = 0; i < 30; i++) expect((await badLogin(app, "203.0.113.5, 10.0.0.2")).status).toBe(401);
    expect((await badLogin(app, "203.0.113.5, 10.0.0.2")).status).toBe(429);
    expect((await badLogin(app, "203.0.113.6, 10.0.0.2")).status).toBe(401);
  });

  it("ignores client-forged X-Forwarded-For entries to the left of the host's", async () => {
    const app = appBehindProxy("loopback, uniquelocal");
    for (let i = 0; i < 30; i++) {
      // Each request forges a different leading IP; the host-appended one is constant.
      expect((await badLogin(app, `198.51.100.${i}, 203.0.113.5, 10.0.0.2`)).status).toBe(401);
    }
    expect((await badLogin(app, "198.51.100.99, 203.0.113.5, 10.0.0.2")).status).toBe(429);
  });

  it("defaults to trusting only localhost", () => {
    expect(loadConfig().trustProxy).toBe("loopback");
  });
});
