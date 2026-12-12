// Fewer, shorter waits on the model: the rewrite only when it can matter,
// exact-text questions answered without a model, and a cool-down after the
// model fails so the next questions don't each wait out the same outage.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MODEL_COOLDOWN_MS } from "../src/answer.ts";
import { exactPhraseRequest } from "../src/exactMatch.ts";
import { ExtractiveModel } from "../src/llm/extractive.ts";
import { type AnswerModel, type ModelAnswer, ModelError, type PromptSource } from "../src/llm/types.ts";
import { makeTestApp, signUp, uploadAndWait } from "./helpers.ts";

class ScriptedModel implements AnswerModel {
  readonly mode = "llm" as const;
  rewrites = 0;
  answers = 0;
  /** Thrown by the next answer() call, then cleared. */
  failWith: ModelError | null = null;
  private inner = new ExtractiveModel();
  rewriteQuery(question: string) {
    this.rewrites++;
    return Promise.resolve({ query: question, keywords: [] });
  }
  answer(question: string, sources: PromptSource[]): Promise<ModelAnswer> {
    this.answers++;
    const err = this.failWith;
    this.failWith = null;
    return err ? Promise.reject(err) : this.inner.answer(question, sources);
  }
}

const enc = (s: string) => new TextEncoder().encode(s);
const PROPOSAL = enc(
  "# Research proposals\n\nTrack A: Multimodal RAG for Document Generation, led by the platform team.\n\nTrack B covers evaluation harnesses and the reviewer workflow.\n",
);
const HANDBOOK = enc(
  "# Engineering handbook\n\nThe take-home assignment must be written in TypeScript with a Next.js front end and an Express backend.\n\nCode review happens within two working days.\n",
);

describe("exact-text questions", () => {
  it("recognises find-style questions with one quoted phrase only", () => {
    expect(exactPhraseRequest('find this text "Multimodal RAG for Document Generation"')).toBe("Multimodal RAG for Document Generation");
    expect(exactPhraseRequest("“Multimodal RAG for Document Generation”")).toBe("Multimodal RAG for Document Generation");
    expect(exactPhraseRequest('Which file contains "reviewer workflow and more"?')).toBe("reviewer workflow and more");
    // Asking what it means is a real question, not a search.
    expect(exactPhraseRequest('What does "Multimodal RAG for Document Generation" involve?')).toBeNull();
    // Too short to search on its own, or no quotes at all.
    expect(exactPhraseRequest('where is "RAG"')).toBeNull();
    expect(exactPhraseRequest("find Multimodal RAG for Document Generation")).toBeNull();
  });

  const model = new ScriptedModel();
  const ctx = makeTestApp(model);
  let alice: Awaited<ReturnType<typeof signUp>>;
  let proposalId = "";
  beforeAll(async () => {
    alice = await signUp(ctx.app);
    proposalId = (await uploadAndWait(ctx, alice.agent, PROPOSAL, "proposals.md")).id;
    await uploadAndWait(ctx, alice.agent, HANDBOOK, "handbook.md");
    // Another user has the same phrase: it must never show up for Alice.
    const bob = await signUp(ctx.app);
    await uploadAndWait(ctx, bob.agent, enc("# Bob\n\nBob's note: Multimodal RAG for Document Generation is cancelled.\n"), "bob.md");
  });
  afterAll(() => ctx.cleanup());

  it("finds the phrase word for word without calling the model", async () => {
    const before = { r: model.rewrites, a: model.answers };
    const res = await alice.agent.post("/api/chat/ask").send({ question: 'find this text "multimodal rag for document generation"' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("answered");
    expect(res.body.mode).toBe("search");
    expect(res.body.citations).toHaveLength(1);
    expect(res.body.citations[0].documentId).toBe(proposalId);
    expect(res.body.citations[0].quote).toContain("Multimodal RAG for Document Generation");
    expect(res.body.answer).toContain("[S1]");
    expect(JSON.stringify(res.body)).not.toContain("cancelled");
    expect({ r: model.rewrites, a: model.answers }).toEqual(before);
  });

  it("falls back to the normal pipeline when the exact wording isn't there", async () => {
    const before = model.answers;
    const res = await alice.agent.post("/api/chat/ask").send({ question: 'where is "multimodal retrieval for generating documents"' });
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe("llm");
    expect(model.answers).toBe(before + 1);
  });
});

describe("the rewrite step", () => {
  const model = new ScriptedModel();
  const ctx = makeTestApp(model);
  let alice: Awaited<ReturnType<typeof signUp>>;
  beforeAll(async () => {
    alice = await signUp(ctx.app);
    await uploadAndWait(ctx, alice.agent, HANDBOOK, "handbook.md");
  });
  afterAll(() => ctx.cleanup());

  it("is skipped for a standalone question that already matches, and that answer is cached", async () => {
    const res = await alice.agent.post("/api/chat/ask").send({ question: "Which language must the take-home assignment use?" });
    expect(res.body.status).toBe("answered");
    expect(model.rewrites).toBe(0);
    expect(model.answers).toBe(1);
    const again = await alice.agent.post("/api/chat/ask").send({ question: "Which language must the take-home assignment use?" });
    expect(again.body.cached).toBe(true);
  });

  it("runs for a follow-up", async () => {
    const before = model.rewrites;
    await alice.agent.post("/api/chat/ask").send({ question: "And the backend?", previousQuestions: ["Which language must the take-home assignment use?"] });
    expect(model.rewrites).toBe(before + 1);
  });

  it("runs when the question as asked matches nothing", async () => {
    const before = model.rewrites;
    await alice.agent.post("/api/chat/ask").send({ question: "Zanzibar quokka itinerary?" });
    expect(model.rewrites).toBe(before + 1);
  });
});

describe("cool-down after the model fails", () => {
  const model = new ScriptedModel();
  const ctx = makeTestApp(model);
  let alice: Awaited<ReturnType<typeof signUp>>;
  const ask = (question: string) => alice.agent.post("/api/chat/ask").send({ question });
  beforeAll(async () => {
    alice = await signUp(ctx.app);
    await uploadAndWait(ctx, alice.agent, HANDBOOK, "handbook.md");
  });
  beforeEach(() => vi.restoreAllMocks());
  afterAll(() => ctx.cleanup());

  it("skips the model for a minute after it was overloaded, then tries again", async () => {
    model.failWith = new ModelError("The answer service returned an error. Please try again.", 503);
    const first = await ask("How fast does code review happen?");
    expect(first.body.fallback).toBeTruthy();
    const calls = model.answers;

    const during = await ask("Which language must the take-home assignment use?");
    expect(during.status).toBe(200);
    expect(during.body.fallback).toMatch(/about a minute/);
    expect(during.body.mode).toBe("extractive");
    expect(model.answers).toBe(calls);
    expect(during.body.cached).toBe(false);

    const later = Date.now() + MODEL_COOLDOWN_MS + 1000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    const after = await ask("Which language must the take-home assignment use?");
    expect(after.body.fallback).toBeNull();
    expect(model.answers).toBe(calls + 1);
  });

  it("does not start for key problems or a declined answer", async () => {
    model.failWith = new ModelError("The answer service is rate-limited right now. Wait a moment and try again.", 503, true);
    await ask("How fast is code review?");
    const calls = model.answers;
    await ask("What front end does the assignment use?");
    expect(model.answers).toBe(calls + 1);

    model.failWith = new ModelError("The model declined to answer this question.", 422);
    expect((await ask("Who reviews the code?")).status).toBe(422);
    const after422 = model.answers;
    await ask("What backend does the assignment use?");
    expect(model.answers).toBe(after422 + 1);
  });
});
