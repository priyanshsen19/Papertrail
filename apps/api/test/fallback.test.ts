import { describe, expect, it } from "vitest";
import { quoteOccursIn } from "../src/answer.ts";
import { RELATED, excerpt, relatedPassages } from "../src/fallback.ts";
import type { RetrievedChunk } from "../src/retrieval.ts";

let id = 0;
const chunk = (documentId: string, documentTitle: string, text: string, page: number, score = -1): RetrievedChunk => ({
  id: ++id,
  versionId: `v-${documentId}`,
  ordinal: id,
  documentId,
  documentTitle,
  version: 1,
  pageStart: page,
  pageEnd: page,
  section: null,
  text,
  instructionLike: false,
  score,
});

describe("related passages (offline fallback)", () => {
  it("shows only the documents the question names when titles match", () => {
    const chunks = [
      chunk("a", "05 Interview Prep 150 Questions", "Design CI/CD for a chat agent.", 41, -9),
      chunk("b", "ViralLens Take-Home Chat With Your Documents", "Build an app where anyone can sign up.", 1, -4),
      chunk("b", "ViralLens Take-Home Chat With Your Documents", "What to submit: your repo.", 2, -3),
      chunk("c", "bhel ET Exam Syllabus", "Computer programming.", 7, -2),
    ];
    const out = relatedPassages("what languages are used in the take home chat assignment?", chunks);
    expect(out.status).toBe("insufficient_evidence");
    expect(out.answer.split("\n").filter((l) => l.startsWith("•"))).toEqual(["• ViralLens Take-Home Chat With Your Documents (pp. 1–2)"]);
    expect(out.citations.map((c) => c.source_id)).toEqual(["S2", "S3"]);
  });

  it("without a title match, leaves out documents that match much more weakly than the best", () => {
    const chunks = [
      chunk("a", "Policy", "Hotel caps per night.", 3, -8),
      chunk("b", "Handbook", "Hotel bookings go through the portal.", 5, -6),
      chunk("c", "Notes", "A hotel was mentioned once.", 1, -1),
    ];
    const lines = relatedPassages("nightly hotel limits", chunks).answer.split("\n").filter((l) => l.startsWith("•"));
    expect(lines).toEqual(["• Policy (p. 3)", "• Handbook (p. 5)"]);
  });

  it("offers at most a few documents and passages, each quoted verbatim", () => {
    const long = "word ".repeat(200);
    const chunks = Array.from({ length: 12 }, (_, i) => chunk(`d${i % 5}`, `Doc ${i % 5}`, `Passage ${i}: ${long}`, i + 1));
    const out = relatedPassages("passage", chunks);
    expect(out.citations.length).toBeLessThanOrEqual(RELATED.passages);
    expect(new Set(out.answer.split("\n").filter((l) => l.startsWith("•"))).size).toBeLessThanOrEqual(RELATED.documents);
    for (const c of out.citations) {
      const source = chunks[Number(c.source_id.slice(1)) - 1]!;
      expect(c.quote.length).toBeLessThanOrEqual(RELATED.excerptChars);
      expect(quoteOccursIn(c.quote, source.text)).toBe(true);
    }
  });

  it("cuts excerpts at a word boundary and keeps them verbatim", () => {
    const text = "Topic 4: Operating Systems\nOverview of operating systems, multiprogramming, time sharing";
    expect(excerpt(text, 40)).toBe("Topic 4: Operating Systems Overview of");
    expect(quoteOccursIn(excerpt(text, 40), text)).toBe(true);
  });
});
