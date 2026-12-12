import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import type { DocumentSummary } from "@papertrail/shared";
import { type AppDeps, createApp } from "../src/app.ts";
import { type Config, loadConfig } from "../src/config.ts";
import { openDatabase } from "../src/db.ts";
import { IngestQueue } from "../src/ingest.ts";
import { ExtractiveModel } from "../src/llm/extractive.ts";
import type { AnswerModel } from "../src/llm/types.ts";

export function makeTestApp(
  model: AnswerModel = new ExtractiveModel(),
  overrides: Partial<Config> = {},
  auth: Pick<AppDeps, "mailer" | "google"> = { mailer: null, google: null },
) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "papertrail-test-"));
  const config = loadConfig({ dataDir, anthropicApiKey: null, geminiApiKeys: [], groqApiKey: null, providers: [], cookieSecure: false, ...overrides });
  const db = openDatabase(dataDir);
  const queue = new IngestQueue(db, dataDir);
  const app = createApp({ db, config, queue, model, rateLimit: false, ...auth });
  const cleanup = () => {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  };
  return { app, db, queue, dataDir, cleanup };
}

let counter = 0;
export async function signUp(app: ReturnType<typeof makeTestApp>["app"]) {
  const agent = request.agent(app);
  const email = `user${++counter}-${Date.now()}@example.com`;
  const res = await agent.post("/api/auth/signup").send({ email, password: "correct horse battery" });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { agent, email, userId: res.body.user.id as string };
}

export async function upload(
  agent: request.Agent,
  data: Uint8Array,
  filename: string,
  replaceId?: string,
): Promise<request.Response> {
  const url = replaceId ? `/api/documents/${replaceId}/versions` : "/api/documents";
  return agent.post(url).attach("file", Buffer.from(data), filename);
}

export async function uploadAndWait(
  ctx: ReturnType<typeof makeTestApp>,
  agent: request.Agent,
  data: Uint8Array,
  filename: string,
  replaceId?: string,
): Promise<DocumentSummary> {
  const res = await upload(agent, data, filename, replaceId);
  if (res.status !== 202) throw new Error(`upload failed: ${res.status} ${JSON.stringify(res.body)}`);
  await ctx.queue.onIdle();
  const doc = await agent.get(`/api/documents/${res.body.document.id}`);
  return doc.body.document as DocumentSummary;
}
