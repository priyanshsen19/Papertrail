import { describe, expect, it } from "vitest";
import { OVERLAP_CHARS, TARGET_CHARS, chunkExtraction } from "../src/chunking.ts";
import { describePages } from "../src/extract/pdf.ts";
import type { Extraction, Line } from "../src/extract/types.ts";
import { buildFtsQuery } from "../src/retrieval.ts";

describe("chunking", () => {
  it("never crosses pages, keeps headings as sections across pages", () => {
    const ex: Extraction = {
      pageCount: 2,
      warnings: [],
      blocks: [
        { page: 1, lines: [{ kind: "heading", text: "Leave" }, { kind: "text", text: "Annual leave is 25 days." }] },
        { page: 2, lines: [{ kind: "text", text: "Unused leave expires in March." }] },
      ],
    };
    const chunks = chunkExtraction(ex);
    expect(chunks.map((c) => [c.pageStart, c.section])).toEqual([
      [1, "Leave"],
      [2, "Leave"],
    ]);
  });

  it("splits long tables between rows and repeats the header row", () => {
    const rows: Line[] = [{ kind: "table", text: "| Item | Code | Price |" }];
    for (let i = 1; i <= 80; i++) rows.push({ kind: "table", text: `| Item number ${i} | C-${1000 + i} | $${i * 3}.00 |` });
    const chunks = chunkExtraction({ pageCount: 1, warnings: [], blocks: [{ page: 7, lines: rows }] });
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) {
      expect(c.text.split("\n")[0]).toBe("| Item | Code | Price |");
      expect(c.hasTable).toBe(true);
      expect(c.pageStart).toBe(7);
      // No row is ever cut in half.
      for (const line of c.text.split("\n")) expect(line).toMatch(/^\|.*\|$/);
      expect(c.text.length).toBeLessThanOrEqual(TARGET_CHARS + 60);
    }
    // Every row appears somewhere.
    const all = chunks.map((c) => c.text).join("\n");
    for (let i = 1; i <= 80; i++) expect(all).toContain(`| Item number ${i} |`);
  });

  it("overlaps consecutive chunks", () => {
    const lines: Line[] = [];
    for (let i = 0; i < 60; i++) lines.push({ kind: "text", text: `Sentence number ${i} talks about clause ${i} in detail.` });
    const chunks = chunkExtraction({ pageCount: 1, warnings: [], blocks: [{ page: 1, lines }] });
    expect(chunks.length).toBeGreaterThan(1);
    for (let i = 1; i < chunks.length; i++) {
      const prevLast = chunks[i - 1]!.text.split("\n").pop()!;
      expect(chunks[i]!.text).toContain(prevLast);
      expect(prevLast.length).toBeLessThanOrEqual(OVERLAP_CHARS);
    }
  });

  it("splits a single huge line from a text file", () => {
    const text = Array.from({ length: 300 }, (_, i) => `Fact ${i} is here.`).join(" ");
    const chunks = chunkExtraction({ pageCount: null, warnings: [], blocks: [{ page: null, lines: [{ kind: "text", text }] }] });
    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks.every((c) => c.text.length <= TARGET_CHARS + 20)).toBe(true);
  });
});

describe("helpers", () => {
  it("describes page ranges compactly", () => {
    expect(describePages([3])).toBe("Page 3");
    expect(describePages([1, 2, 3, 7, 9, 10])).toBe("Pages 1–3, 7, 9–10");
  });

  it("builds an FTS query that cannot inject operators", () => {
    const q = buildFtsQuery('what about NEAR("x" y) OR text:secret*', ["notice period"]);
    expect(q).toBe('"near" OR "text" OR "secret" OR "or" OR "notice" OR "period" OR "notice period"');
    expect(buildFtsQuery("what is the?")).toBeNull();
  });

  it("keeps acronyms typed in capitals, as prefixes when short", () => {
    // "IT" is a stopword and "CS" alone doesn't match "CSE".
    expect(buildFtsQuery("Syllabus for CS/IT graduates")).toBe('"syllabus" OR "cs" OR "graduates" OR "cs"* OR "it"');
    // Caps lock is not a sentence full of acronyms.
    expect(buildFtsQuery("WHAT IS THE NOTICE PERIOD")).toBe('"notice" OR "period"');
  });
});
