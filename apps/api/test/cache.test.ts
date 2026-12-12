// The answer cache must save repeat model calls without ever serving an answer
// the current documents wouldn't give, or one belonging to another user.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MODEL_COOLDOWN_MS } from "../src/answer.ts";
import { normalizeQuestion } from "../src/answerCache.ts";
import { ExtractiveModel } from "../src/llm/extractive.ts";
import { type AnswerModel, type ModelAnswer, ModelError, type PromptSource } from "../src/llm/types.ts";
import { travelPolicy } from "../scripts/samples.ts";
import { makeTestApp, signUp, uploadAndWait } from "./helpers.ts";

/** Answers like the extractive model, counts calls, and can be told to fail once. */
class CountingModel implements AnswerModel {
  readonly mode = "llm" as const;
  answers = 0;
  failNext = false;
  failRewrites = false;
  private inner = new ExtractiveModel();
  rewriteQuery(question: string) {
    if (this.failRewrites) return Promise.reject(new ModelError("The answer service took too long to respond.", 504));
    return Promise.resolve({ query: question, keywords: [] });
  }
  answer(question: string, sources: PromptSource[]): Promise<ModelAnswer> {
    this.answers++;
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new ModelError("The answer service is rate-limited right now. Wait a moment and try again.", 503));
    }
    return this.inner.answer(question, sources);
  }
}

describe("answer cache", () => {
  const model = new CountingModel();
  const ctx = makeTestApp(model);
  let alice: Awaited<ReturnType<typeof signUp>>;
  let docId = "";
  const ask = (agent: typeof alice.agent, question: string) => agent.post("/api/chat/ask").send({ question });

  beforeAll(async () => {
    alice = await signUp(ctx.app);
    docId = (await uploadAndWait(ctx, alice.agent, await travelPolicy(1), "policy.pdf")).id;
  });
  afterAll(() => ctx.cleanup());

  it("treats case, spacing and trailing punctuation as the same question", () => {
    expect(normalizeQuestion("  What is the  Hotel cap in London?? ")).toBe(normalizeQuestion("what is the hotel cap in london"));
  });

  it("serves a repeat question without calling the model again", async () => {
    const first = await ask(alice.agent, "What is the nightly hotel cap in London?");
    expect(first.status).toBe(200);
    expect(first.body.cached).toBe(false);
    const calls = model.answers;

    const again = await ask(alice.agent, "what is the nightly hotel cap in london");
    expect(again.body.cached).toBe(true);
    expect(again.body.answer).toBe(first.body.answer);
    expect(model.answers).toBe(calls);

    await ask(alice.agent, "What is the meal allowance per day in London?");
    expect(model.answers).toBe(calls + 1);
  });

  it("answers afresh once the document is replaced", async () => {
    const before = await ask(alice.agent, "What is the nightly hotel cap in London?");
    expect(before.body.answer).toContain("$280");
    const calls = model.answers;

    await uploadAndWait(ctx, alice.agent, await travelPolicy(2), "policy.pdf", docId);
    const after = await ask(alice.agent, "What is the nightly hotel cap in London?");
    expect(after.body.cached).toBe(false);
    expect(model.answers).toBe(calls + 1);
    expect(after.body.answer).toContain("$320");
    expect(after.body.answer).not.toContain("$280");
  });

  it("never serves one user's cached answer to another", async () => {
    await ask(alice.agent, "What is the nightly hotel cap in London?");
    const bob = await signUp(ctx.app);
    const res = await ask(bob.agent, "What is the nightly hotel cap in London?");
    expect(res.body.cached).toBe(false);
    expect(res.body.status).toBe("insufficient_evidence");
    expect(JSON.stringify(res.body)).not.toContain("$320");
  });

  it("doesn't cache a fallback given while the model was unavailable", async () => {
    model.failNext = true;
    const failed = await ask(alice.agent, "How many days do I have to submit expenses?");
    expect(failed.status).toBe(200);
    expect(failed.body.fallback).toBeTruthy();
    const calls = model.answers;
    // Once the model's cool-down (answer.ts) is over, the same question asks the model again.
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + MODEL_COOLDOWN_MS + 1000);
    try {
      const retried = await ask(alice.agent, "How many days do I have to submit expenses?");
      expect(retried.status).toBe(200);
      expect(retried.body.cached).toBe(false);
      expect(retried.body.fallback).toBeNull();
      expect(model.answers).toBe(calls + 1);
    } finally {
      clock.mockRestore();
    }
  });

  it("doesn't cache an answer produced after the rewrite step failed", async () => {
    model.failRewrites = true;
    // A follow-up needs the rewrite; a standalone question skips it.
    const followUp = (agent: typeof alice.agent) =>
      agent.post("/api/chat/ask").send({ question: "How far ahead must flights be booked?", previousQuestions: ["What is the travel policy?"] });
    try {
      const calls = model.answers;
      const first = await followUp(alice.agent);
      const second = await followUp(alice.agent);
      expect(first.status).toBe(200);
      expect(second.body.cached).toBe(false);
      expect(model.answers).toBe(calls + 2);
    } finally {
      model.failRewrites = false;
    }
  });
});
