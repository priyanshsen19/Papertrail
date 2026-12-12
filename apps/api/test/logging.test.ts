// The logs must explain a slow or failed request, and must never contain what
// users wrote or uploaded (CLAUDE.md rule 7). Checked on real requests.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setLogSink } from "../src/log.ts";
import { travelPolicy } from "../scripts/samples.ts";
import { makeTestApp, signUp, uploadAndWait } from "./helpers.ts";

describe("operational logs", () => {
  const lines: string[] = [];
  let restore: ReturnType<typeof setLogSink>;
  const ctx = makeTestApp();
  let email = "";

  beforeAll(async () => {
    restore = setLogSink((line) => lines.push(line));
    const user = await signUp(ctx.app);
    email = user.email;
    await uploadAndWait(ctx, user.agent, await travelPolicy(1), "Confidential-Northwind-Policy.pdf");
    await user.agent.post("/api/chat/ask").send({ question: "What is the nightly hotel cap in London for zanzibar trips?" });
    await user.agent.post("/api/chat/ask").send({ question: "What is the nightly hotel cap in London for zanzibar trips?" });
  });
  afterAll(() => {
    setLogSink(restore);
    ctx.cleanup();
  });

  it("records each step of a question with timings and counts", () => {
    const asks = lines.filter((l) => l.startsWith("ask "));
    expect(asks).toHaveLength(2);
    for (const key of ["http=200", "status=answered", "total=", "rewrite=skipped", "retrieve=", "passages=", "chars=", "answer=ok/", "citations="]) {
      expect(asks[0]).toContain(key);
    }
    expect(asks[0]).toContain("cache=miss");
    expect(asks[1]).toContain("cache=hit");
  });

  it("records document processing and changes", () => {
    expect(lines.some((l) => l.startsWith("ingest ") && l.includes("status=ready") && /pages=\d/.test(l) && /passages=\d/.test(l))).toBe(true);
    expect(lines.some((l) => l.startsWith("http ") && l.includes("method=POST") && l.includes("path=/api/chat/ask"))).toBe(true);
  });

  it("never logs questions, document text, filenames, titles or emails", () => {
    const all = lines.join("\n").toLowerCase();
    for (const secret of ["zanzibar", "hotel", "london", "$280", "northwind", "confidential", email.toLowerCase()]) {
      expect(all).not.toContain(secret);
    }
  });
});
