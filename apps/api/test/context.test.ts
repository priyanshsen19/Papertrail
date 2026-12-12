// Section expansion: what the model sees for a question. It must bring a whole
// section when one passage of it matches, and it must never widen what a user
// can reach: no other user's text and no replaced version's text, end to end
// through the HTTP API.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ExtractiveModel } from "../src/llm/extractive.ts";
import type { AnswerModel, ModelAnswer, PromptSource } from "../src/llm/types.ts";
import { chunkRange, sectionChunks } from "../src/retrieval.ts";
import { makeTestApp, signUp, uploadAndWait } from "./helpers.ts";

/** Records the sources of every answer call; answers like the extractive model. */
class RecordingModel implements AnswerModel {
  readonly mode = "llm" as const;
  calls: PromptSource[][] = [];
  private inner = new ExtractiveModel();
  rewriteQuery(question: string) {
    return Promise.resolve({ query: question, keywords: [] });
  }
  answer(question: string, sources: PromptSource[]): Promise<ModelAnswer> {
    this.calls.push(sources);
    return this.inner.answer(question, sources);
  }
}

// Each topic paragraph is long enough to become its own passage.
const filler = (topic: string) =>
  `${topic} covers ${"structured study material and worked examples for revision ".repeat(16)}`;

function syllabus(owner: string, marker: string): Uint8Array {
  const md = [
    "# Exam pattern",
    `General section: reasoning, general knowledge and English. Prepared for ${owner}.`,
    "",
    "# Computer Science Syllabus",
    `Topic 1: Programming. ${filler("Programming")}`,
    "",
    `Topic 2: Data Structures. ${filler("Data structures")}`,
    "",
    `Topic 3: Operating Systems. ${marker} ${filler("Operating systems")}`,
    "",
    `Topic 4: Networks. ${filler("Networks")}`,
    "",
    `Topic 5: Software Engineering. ${filler("Software engineering")}`,
    "",
    "# Finance Syllabus",
    `Topic 1: Accounting. ${filler("Accounting")}`,
  ].join("\n");
  return new TextEncoder().encode(md);
}

describe("context sent to the model", () => {
  const model = new RecordingModel();
  const ctx = makeTestApp(model);
  let alice: Awaited<ReturnType<typeof signUp>>;
  let bob: Awaited<ReturnType<typeof signUp>>;
  let aliceDocId = "";

  beforeAll(async () => {
    alice = await signUp(ctx.app);
    bob = await signUp(ctx.app);
    aliceDocId = (await uploadAndWait(ctx, alice.agent, syllabus("alice", "kernelquokka"), "syllabus.md")).id;
    // Bob's document has the same structure and the same matching word, plus a secret.
    await uploadAndWait(ctx, bob.agent, syllabus("bob BOBSECRET", "kernelquokka BOBSECRET"), "syllabus.md");
  });
  afterAll(() => ctx.cleanup());

  it("includes the whole matching section in document order when one passage of it matches", async () => {
    model.calls = [];
    const res = await alice.agent.post("/api/chat/ask").send({ question: "kernelquokka" });
    expect(res.status).toBe(200);
    const sources = model.calls[0]!;
    const cs = sources.filter((s) => s.section === "Computer Science Syllabus");
    const topics = cs.map((s) => s.text.match(/Topic (\d)/)?.[1]).filter(Boolean);
    expect(topics).toEqual(["1", "2", "3", "4", "5"]);
    // Expansion stays within the matching section: unrelated sections don't come along.
    expect(sources.some((s) => s.section === "Finance Syllabus")).toBe(false);
  });

  it("never brings in another user's passages", async () => {
    model.calls = [];
    await alice.agent.post("/api/chat/ask").send({ question: "kernelquokka syllabus topics" });
    const all = model.calls.flat().map((s) => s.text).join("\n");
    expect(all).toContain("kernelquokka");
    expect(all).not.toContain("BOBSECRET");
  });

  it("never brings in a replaced version's passages", async () => {
    const v2 = new TextEncoder().encode(
      new TextDecoder().decode(syllabus("alice", "kernelquokka")).replace("Topic 2: Data Structures.", "Topic 2: Data Structures REVISEDTWO."),
    );
    const doc = await uploadAndWait(ctx, alice.agent, v2, "syllabus.md", aliceDocId);
    expect(doc.version).toBe(2);
    model.calls = [];
    await alice.agent.post("/api/chat/ask").send({ question: "Which syllabus topic mentions kernelquokka?" });
    const cs = model.calls[0]!.filter((s) => s.section === "Computer Science Syllabus").map((s) => s.text).join("\n");
    expect(cs).toContain("REVISEDTWO");
    expect(cs).not.toMatch(/Topic 2: Data Structures\. /); // v1 wording
  });

  it("refuses to expand into a version the caller doesn't own", () => {
    const bobVersion = ctx.db
      .prepare<[string], { current_version_id: string }>("SELECT current_version_id FROM documents WHERE user_id = ?")
      .get(bob.userId)!.current_version_id;
    expect(sectionChunks(ctx.db, alice.userId, bobVersion, "Computer Science Syllabus")).toEqual([]);
    expect(chunkRange(ctx.db, alice.userId, bobVersion, 0, 100)).toEqual([]);
    expect(sectionChunks(ctx.db, bob.userId, bobVersion, "Computer Science Syllabus").length).toBeGreaterThan(1);
  });
});
