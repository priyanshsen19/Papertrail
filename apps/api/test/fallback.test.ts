import { describe, expect, it } from "vitest";
import { quoteOccursIn } from "../src/answer.ts";
import { RELATED, excerpt, relatedPassages } from "../src/fallback.ts";
import type { RetrievedChunk } from "../src/retrieval.ts";

let id = 0;
const chunk = (documentId: string, documentTitle: string, text: string, page: number): RetrievedChunk => ({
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
  score: -1,
});

describe("related passages (offline fallback)", () => {
  it("puts the document whose title matches the question first, then the one with most matches", () => {
    const chunks = [
      chunk("a", "SSC Physics Paper", "Engineering mathematics question one.", 3),
      chunk("a", "SSC Physics Paper", "Engineering mathematics question two.", 4),
      chunk("a", "SSC Physics Paper", "Engineering mathematics question three.", 5),
      chunk("b", "BHEL ET Exam Syllabus", "CSE & IT Engineering–Syllabus\nTopic 1: Programming", 7),
      chunk("b", "BHEL ET Exam Syllabus", "Topic 4: Operating Systems", 8),
      chunk("c", "Unrelated notes", "Engineering notes.", 1),
    ];
    const out = relatedPassages("full syllabus for CS/IT engineering BHEL exam", chunks);
    expect(out.status).toBe("insufficient_evidence");
    const lines = out.answer.split("\n").filter((l) => l.startsWith("•"));
    expect(lines).toEqual(["• BHEL ET Exam Syllabus (pp. 7–8)", "• SSC Physics Paper (pp. 3–5)", "• Unrelated notes (p. 1)"]);
    expect(out.citations.map((c) => c.source_id)).toEqual(["S4", "S5", "S1", "S2", "S3", "S6"]);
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
