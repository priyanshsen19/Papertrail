import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { AskResponse } from "@papertrail/shared";
import { answerCache } from "../src/answerCache.ts";
import { scannedLetter, travelPolicy } from "../scripts/samples.ts";
import { makeTestApp, signUp, upload, uploadAndWait } from "./helpers.ts";

const ctx = makeTestApp();
afterAll(() => ctx.cleanup());

const count = (sql: string, ...args: unknown[]) => (ctx.db.prepare(sql).get(...args) as { n: number }).n;

describe("replacing a document", () => {
  it("old version stops answering immediately and is deleted once the new one is ready", async () => {
    const { agent, userId } = await signUp(ctx.app);
    const q = { question: "What is the meals per day allowance in London?" };
    const v1 = await uploadAndWait(ctx, agent, await travelPolicy(1), "policy.pdf");
    const before = (await agent.post("/api/chat/ask").send(q)).body as AskResponse;
    expect(JSON.stringify(before.citations)).toContain("$75");
    const v1VersionId = (ctx.db.prepare("SELECT current_version_id AS id FROM documents WHERE id = ?").get(v1.id) as { id: string }).id;

    // Upload v2 but do NOT wait for processing.
    const res = await upload(agent, await travelPolicy(2), "policy-v2.pdf", v1.id);
    expect(res.status).toBe(202);
    expect(res.body.document.version).toBe(2);
    expect(res.body.document.status).toBe("processing");
    const during = (await agent.post("/api/chat/ask").send(q)).body as AskResponse;
    expect(during.status).toBe("insufficient_evidence");
    expect(JSON.stringify(during)).not.toContain("$75");

    await ctx.queue.onIdle();
    const after = (await agent.post("/api/chat/ask").send(q)).body as AskResponse;
    expect(after.status).toBe("answered");
    expect(JSON.stringify(after.citations)).toContain("$95");
    expect(JSON.stringify(after)).not.toContain("$75");
    expect(after.citations.every((c) => c.version === 2)).toBe(true);

    // v1 is physically gone: rows, index entries and file.
    expect(count("SELECT COUNT(*) n FROM document_versions WHERE id = ?", v1VersionId)).toBe(0);
    expect(count("SELECT COUNT(*) n FROM chunks WHERE version_id = ?", v1VersionId)).toBe(0);
    expect(count("SELECT COUNT(*) n FROM chunks_fts WHERE version_id = ?", v1VersionId)).toBe(0);
    expect(fs.readdirSync(path.join(ctx.dataDir, "uploads", userId))).toHaveLength(1);
  });

  it("rejects an identical re-upload and a replacement while processing", async () => {
    const { agent } = await signUp(ctx.app);
    const v1 = await uploadAndWait(ctx, agent, await travelPolicy(1), "policy.pdf");
    const same = await upload(agent, await travelPolicy(1), "policy.pdf", v1.id);
    expect(same.status).toBe(409);
    expect(same.body.error.message).toMatch(/identical/);

    await upload(agent, await travelPolicy(2), "policy-v2.pdf", v1.id);
    const busy = await upload(agent, await scannedLetter(), "x.pdf", v1.id);
    expect(busy.status).toBe(409);
    await ctx.queue.onIdle();
  });

  it("a failed replacement leaves nothing searchable; restoring brings back the previous version", async () => {
    const { agent } = await signUp(ctx.app);
    const q = { question: "What is the meals per day allowance in London?" };
    const v1 = await uploadAndWait(ctx, agent, await travelPolicy(1), "policy.pdf");
    const failed = await uploadAndWait(ctx, agent, await scannedLetter(), "policy-scan.pdf", v1.id);
    expect(failed.status).toBe("failed");
    expect(failed.version).toBe(2);
    expect(failed.previousVersion).toEqual({ version: 1, filename: "policy.pdf" });

    const during = (await agent.post("/api/chat/ask").send(q)).body as AskResponse;
    expect(during.status).toBe("insufficient_evidence");

    const restored = await agent.post(`/api/documents/${v1.id}/restore`);
    expect(restored.status).toBe(200);
    expect(restored.body.document.status).toBe("ready");
    expect(restored.body.document.version).toBe(1);
    const after = (await agent.post("/api/chat/ask").send(q)).body as AskResponse;
    expect(JSON.stringify(after.citations)).toContain("$75");
    expect(count("SELECT COUNT(*) n FROM document_versions WHERE document_id = ?", v1.id)).toBe(1);
  });
});

describe("deleting a document", () => {
  it("removes the file, chunks, index entries and metadata, and stops answering", async () => {
    const { agent, userId } = await signUp(ctx.app);
    const doc = await uploadAndWait(ctx, agent, await travelPolicy(1), "policy.pdf");
    const versionIds = (ctx.db.prepare("SELECT id FROM document_versions WHERE document_id = ?").all(doc.id) as { id: string }[]).map((r) => r.id);
    expect(count("SELECT COUNT(*) n FROM chunks WHERE document_id = ?", doc.id)).toBeGreaterThan(0);
    // An answer quoting the document is now cached (derived data).
    const cachedBefore = (await agent.post("/api/chat/ask").send({ question: "What is the hotel cap in London?" })).body as AskResponse;
    expect(cachedBefore.answer).toContain("$280");
    expect(answerCache.countFor(userId)).toBeGreaterThan(0);

    await agent.delete(`/api/documents/${doc.id}`).expect(204);

    expect((await agent.get("/api/documents")).body.documents).toEqual([]);
    expect((await agent.get(`/api/documents/${doc.id}`)).status).toBe(404);
    expect(count("SELECT COUNT(*) n FROM documents WHERE id = ?", doc.id)).toBe(0);
    expect(count("SELECT COUNT(*) n FROM document_versions WHERE document_id = ?", doc.id)).toBe(0);
    expect(count("SELECT COUNT(*) n FROM chunks WHERE document_id = ?", doc.id)).toBe(0);
    for (const v of versionIds) expect(count("SELECT COUNT(*) n FROM chunks_fts WHERE version_id = ?", v)).toBe(0);
    expect(count("SELECT COUNT(*) n FROM chunks_fts WHERE chunks_fts MATCH ? AND user_id = ?", '"northwind"', userId)).toBe(0);
    expect(fs.readdirSync(path.join(ctx.dataDir, "uploads", userId))).toHaveLength(0);
    expect(answerCache.countFor(userId)).toBe(0);

    const ask = (await agent.post("/api/chat/ask").send({ question: "What is the hotel cap in London?" })).body as AskResponse;
    expect(ask.status).toBe("insufficient_evidence");
    expect(ask.cached).toBe(false);
    expect(JSON.stringify(ask)).not.toContain("$280");
  });

  it("deleting while processing discards the in-flight result", async () => {
    const { agent, userId } = await signUp(ctx.app);
    const res = await upload(agent, await travelPolicy(1), "policy.pdf");
    await agent.delete(`/api/documents/${res.body.document.id}`).expect(204);
    await ctx.queue.onIdle();
    expect(count("SELECT COUNT(*) n FROM chunks WHERE user_id = ?", userId)).toBe(0);
    expect(fs.readdirSync(path.join(ctx.dataDir, "uploads", userId))).toHaveLength(0);
  });

  it("does not leave deleted text in the database file or WAL", async () => {
    const { agent } = await signUp(ctx.app);
    const marker = "ZebraquokkaMarker";
    const md = new TextEncoder().encode(`# Secret\n\nThe vault code word is ${marker} and must stay private.\n`);
    const doc = await uploadAndWait(ctx, agent, md, "secret.md");
    await agent.delete(`/api/documents/${doc.id}`).expect(204);
    const files = fs.readdirSync(ctx.dataDir).filter((f) => f.startsWith("papertrail.db"));
    for (const f of files) {
      const bytes = fs.readFileSync(path.join(ctx.dataDir, f));
      expect(bytes.includes(Buffer.from(marker)), `${f} still contains deleted text`).toBe(false);
    }
  });
});

describe("deleting all documents", () => {
  it("removes every document of this user, and nothing of anyone else's", async () => {
    const alice = await signUp(ctx.app);
    const bob = await signUp(ctx.app);
    await uploadAndWait(ctx, alice.agent, await travelPolicy(1), "policy.pdf");
    const md = new TextEncoder().encode("# Notes\n\nThe quarterly offsite is in Lisbon.\n");
    await uploadAndWait(ctx, alice.agent, md, "notes.md");
    const failed = await uploadAndWait(ctx, alice.agent, await scannedLetter(), "scan.pdf");
    expect(failed.status).toBe("failed");
    const bobDoc = await uploadAndWait(ctx, bob.agent, await travelPolicy(2), "policy.pdf");
    await alice.agent.post("/api/chat/ask").send({ question: "What is the hotel cap in London?" });
    expect(answerCache.countFor(alice.userId)).toBeGreaterThan(0);

    const res = await alice.agent.delete("/api/documents");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ deleted: 3 });

    expect((await alice.agent.get("/api/documents")).body.documents).toEqual([]);
    for (const table of ["documents", "document_versions", "chunks"]) {
      expect(count(`SELECT COUNT(*) n FROM ${table} WHERE user_id = ?`, alice.userId)).toBe(0);
    }
    expect(count("SELECT COUNT(*) n FROM chunks_fts WHERE user_id = ?", alice.userId)).toBe(0);
    expect(fs.readdirSync(path.join(ctx.dataDir, "uploads", alice.userId))).toHaveLength(0);
    expect(answerCache.countFor(alice.userId)).toBe(0);
    const ask = (await alice.agent.post("/api/chat/ask").send({ question: "Where is the quarterly offsite?" })).body as AskResponse;
    expect(ask.status).toBe("insufficient_evidence");
    expect(JSON.stringify(ask)).not.toContain("Lisbon");

    // Bob's library is untouched and still answers.
    const bobDocs = (await bob.agent.get("/api/documents")).body.documents;
    expect(bobDocs.map((d: { id: string }) => d.id)).toEqual([bobDoc.id]);
    const bobAsk = (await bob.agent.post("/api/chat/ask").send({ question: "What is the hotel cap in London?" })).body as AskResponse;
    expect(bobAsk.status).toBe("answered");

    // Deleting an empty library is fine, and it needs a session.
    expect((await alice.agent.delete("/api/documents")).body).toEqual({ deleted: 0 });
  });
});
