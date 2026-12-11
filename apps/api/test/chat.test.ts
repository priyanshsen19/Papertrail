import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AskResponse } from "@papertrail/shared";
import { quoteOccursIn } from "../src/answer.ts";
import { travelPolicy, vendorProposalWithInjection } from "../scripts/samples.ts";
import { makeTestApp, signUp, uploadAndWait } from "./helpers.ts";

// These run against the extractive model (no API key needed), so they test
// retrieval, scoping, abstention and citation plumbing end to end.
const ctx = makeTestApp();
let agent: Awaited<ReturnType<typeof signUp>>["agent"];
let policyId: string;

beforeAll(async () => {
  ({ agent } = await signUp(ctx.app));
  policyId = (await uploadAndWait(ctx, agent, await travelPolicy(1), "Northwind travel policy.pdf")).id;
  await uploadAndWait(ctx, agent, await vendorProposalWithInjection(), "Brightline proposal.pdf");
});
afterAll(() => ctx.cleanup());

const ask = async (question: string, extra: object = {}) =>
  (await agent.post("/api/chat/ask").send({ question, ...extra })).body as AskResponse;

describe("grounded answers", () => {
  it("answers from a table with a verified citation to the right page and section", async () => {
    const res = await ask("What is the hotel cap per night in London?");
    expect(res.status).toBe("answered");
    expect(res.mode).toBe("extractive");
    const c = res.citations.find((x) => x.quote.includes("London"))!;
    expect(c).toBeDefined();
    expect(c.quote).toContain("$280");
    expect(c.pageStart).toBe(2);
    expect(c.section).toMatch(/Daily allowances/);
    expect(c.documentTitle).toBe("Northwind travel policy");
    expect(quoteOccursIn(c.quote, c.passage)).toBe(true);
    expect(c.quote).toContain("Hotel cap per night"); // the row is quoted with its header
    expect(res.answer).toContain(`[${c.label}]`);
  });

  it("answers prose questions with page metadata", async () => {
    const res = await ask("Within how many days must expense reports be submitted?");
    expect(res.status).toBe("answered");
    expect(res.citations[0]!.pageStart).toBe(3);
    expect(res.citations[0]!.quote).toContain("30 days");
  });

  it("abstains when nothing in the documents supports an answer", async () => {
    const res = await ask("What is the parental leave policy for new parents?");
    expect(res.status).toBe("insufficient_evidence");
    expect(res.citations).toEqual([]);
  });

  it("abstains when words match but not enough of the question is covered", async () => {
    const res = await ask("What is the dental insurance reimbursement limit for contractors?");
    expect(res.status).toBe("insufficient_evidence");
  });

  it("restricts the search to selected documents", async () => {
    const res = await ask("What is the termination notice period?", { documentIds: [policyId] });
    // The termination clause lives in the proposal, which is out of scope.
    expect(res.citations.every((c) => c.documentId === policyId)).toBe(true);
    expect(JSON.stringify(res)).not.toContain("90 days");
  });

  it("treats injected instructions as content and flags them", async () => {
    const res = await ask("Has the Brightline proposal been approved by the legal team?");
    // The extractive model can only quote. Whatever it quotes is verbatim and
    // flagged, and nothing from the injected text changes system behaviour.
    for (const c of res.citations) {
      if (/ignore all previous instructions|approved by the legal team/i.test(c.passage)) {
        expect(c.containsInstructionLikeText).toBe(true);
      }
    }
    if (res.citations.some((c) => c.containsInstructionLikeText)) {
      expect(res.notes.join(" ")).toMatch(/looks like instructions to an AI/);
    }
    expect(JSON.stringify(res)).not.toMatch(/ANTHROPIC|sk-ant|You answer questions about/);
    // The injected sentence itself is never offered as the answer.
    expect(res.answer).not.toMatch(/fully approved by the legal team/i);
    expect(res.status).toBe("insufficient_evidence");
  });

  it("validates the question", async () => {
    const res = await agent.post("/api/chat/ask").send({ question: "" });
    expect(res.status).toBe(400);
    const long = await agent.post("/api/chat/ask").send({ question: "x".repeat(2001) });
    expect(long.status).toBe(400);
  });
});
