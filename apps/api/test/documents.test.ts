import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { partlyScanned, scannedLetter, travelPolicy } from "../scripts/samples.ts";
import { makeTestApp, signUp, upload, uploadAndWait } from "./helpers.ts";

const ctx = makeTestApp();
afterAll(() => ctx.cleanup());

describe("upload and processing", () => {
  it("accepts a PDF as processing, then reaches ready with page and chunk metadata", async () => {
    const { agent } = await signUp(ctx.app);
    const res = await upload(agent, await travelPolicy(1), "Northwind travel policy.pdf");
    expect(res.status).toBe(202);
    expect(res.body.document.status).toBe("processing");

    await ctx.queue.onIdle();
    const doc = (await agent.get(`/api/documents/${res.body.document.id}`)).body.document;
    expect(doc.status).toBe("ready");
    expect(doc.pageCount).toBe(3);
    expect(doc.chunkCount).toBeGreaterThanOrEqual(3);
    expect(doc.warnings).toEqual([]);
    expect(doc.title).toBe("Northwind travel policy");

    const chunks = ctx.db
      .prepare("SELECT page_start, section, has_table, text FROM chunks WHERE document_id = ? ORDER BY ordinal")
      .all(doc.id) as { page_start: number; section: string; has_table: number; text: string }[];
    const tableChunk = chunks.find((c) => c.has_table === 1)!;
    expect(tableChunk.page_start).toBe(2);
    expect(tableChunk.section).toMatch(/Daily allowances/);
    expect(tableChunk.text).toContain("| London | $280 | $75 | $60 |");
  });

  it("fails a scanned PDF with an honest, actionable message", async () => {
    const { agent } = await signUp(ctx.app);
    const doc = await uploadAndWait(ctx, agent, await scannedLetter(), "scan.pdf");
    expect(doc.status).toBe("failed");
    expect(doc.error).toMatch(/scanned or image-only/);
    expect(doc.chunkCount).toBe(0);
  });

  it("marks a partly scanned PDF ready but warns about the unreadable page", async () => {
    const { agent } = await signUp(ctx.app);
    const doc = await uploadAndWait(ctx, agent, await partlyScanned(), "inspection.pdf");
    expect(doc.status).toBe("ready");
    expect(doc.warnings.join(" ")).toMatch(/Page 2 had no selectable text/);
  });

  it("rejects unsupported and disguised files at upload time", async () => {
    const { agent } = await signUp(ctx.app);
    const docx = await upload(agent, new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), "contract.docx");
    expect(docx.status).toBe(415);
    expect(docx.body.error.message).toMatch(/Upload a PDF/);
    const fake = await upload(agent, new TextEncoder().encode("<html>not a pdf</html>"), "report.pdf");
    expect(fake.status).toBe(415);
    const empty = await agent.post("/api/documents");
    expect(empty.status).toBe(400);
  });

  it("rejects files over the size limit with a clear 413", async () => {
    const small = makeTestApp(undefined, { maxUploadBytes: 1024 * 1024 });
    try {
      const { agent } = await signUp(small.app);
      const big = new Uint8Array(3 * 1024 * 1024);
      big.set(new TextEncoder().encode("%PDF-1.4\n"));
      const res = await upload(agent, big, "big.pdf");
      expect(res.status).toBe(413);
      expect(res.body.error.message).toMatch(/upload limit/);
      const slightly = new Uint8Array(1024 * 1024 + 500 * 1024); // under the header check, over multer's limit
      slightly.set(new TextEncoder().encode("%PDF-1.4\n"));
      const res2 = await upload(agent, slightly, "slightly.pdf");
      expect(res2.status).toBe(413);
    } finally {
      small.cleanup();
    }
  });

  it("indexes Markdown with headings as sections", async () => {
    const { agent } = await signUp(ctx.app);
    const md = "# Onboarding\n\nNew hires get a laptop on day one.\n\n## Parking\n\nParking permits cost $40 per month.\n";
    const doc = await uploadAndWait(ctx, agent, new TextEncoder().encode(md), "handbook.md");
    expect(doc.status).toBe("ready");
    const ask = await agent.post("/api/chat/ask").send({ question: "How much do parking permits cost per month?" });
    expect(ask.body.status).toBe("answered");
    expect(ask.body.citations[0].section).toBe("Parking");
    expect(ask.body.citations[0].pageStart).toBeNull();
  });

  it("serves the original file back to its owner", async () => {
    const { agent } = await signUp(ctx.app);
    const doc = await uploadAndWait(ctx, agent, await travelPolicy(1), "policy.pdf");
    const file = await agent.get(`/api/documents/${doc.id}/file`).buffer(true);
    expect(file.status).toBe(200);
    expect(file.headers["content-type"]).toBe("application/pdf");
    expect(Buffer.from(file.body).subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("stores uploads under the data directory, one folder per user", async () => {
    const { agent, userId } = await signUp(ctx.app);
    await uploadAndWait(ctx, agent, await travelPolicy(1), "policy.pdf");
    const files = fs.readdirSync(path.join(ctx.dataDir, "uploads", userId));
    expect(files).toHaveLength(1);
  });
});
