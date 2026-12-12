// Table rows whose value wraps onto two lines, with the label centred between
// them. Read line by line, the label lands mid-sentence, and a model quoting
// the sentence as printed fails verification (a real case: "an Express Stack backend").
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import type { AskResponse } from "@papertrail/shared";
import { buildLines } from "../src/extract/pdf.ts";
import type { AnswerModel, ModelAnswer, PromptSource } from "../src/llm/types.ts";
import { makeTestApp, signUp, uploadAndWait } from "./helpers.ts";

const frag = (str: string, x: number, y: number, size = 11) => ({ str, x, y, w: str.length * size * 0.5, size });

describe("table labels centred on a wrapped value", () => {
  it("reads the label as the row's first cell and joins the value", () => {
    const lines = buildLines([
      frag("Deadline", 72.8, 516),
      frag("48 hours from receiving this brief", 142.6, 516),
      frag("TypeScript throughout: a Next.js and Tailwind CSS frontend, an Express", 142.6, 474.4),
      frag("Stack", 72.8, 467.1),
      frag("backend. Everything else is your choice", 139.5, 459.9),
      frag("AI tools", 72.8, 418.3),
      frag("Expected.", 142.6, 418.3),
    ]);
    expect(lines.map((l) => l.cells)).toEqual([
      ["Deadline", "48 hours from receiving this brief"],
      ["Stack", "TypeScript throughout: a Next.js and Tailwind CSS frontend, an Express backend. Everything else is your choice"],
      ["AI tools", "Expected."],
    ]);
  });

  it("leaves ordinary paragraphs and indented lines alone", () => {
    const lines = buildLines([
      frag("An indented quotation that wraps onto", 110, 500),
      frag("Note", 72, 493, 9),
      frag("a second line here.", 140, 486),
      // Not consecutive lines of one column: far apart vertically.
      frag("Far above", 140, 300),
      frag("Side", 72, 280),
      frag("Far below", 140, 260),
    ]);
    expect(lines.map((l) => l.cells.length)).toEqual([1, 1, 1, 1, 1, 1]);
  });
});

/** Quotes the value as printed, the way a model would. */
class QuotingModel implements AnswerModel {
  readonly mode = "llm" as const;
  async rewriteQuery(question: string) {
    return { query: question, keywords: ["stack", "typescript"] };
  }
  async answer(_q: string, sources: PromptSource[]): Promise<ModelAnswer> {
    const s = sources.find((x) => x.text.includes("TypeScript"));
    return {
      status: "answered",
      answer: `The stack is TypeScript with Next.js, Tailwind CSS and Express [${s?.label ?? "S1"}].`,
      citations: [{ source_id: s?.label ?? "S1", quote: "TypeScript throughout: a Next.js and Tailwind CSS frontend, an Express backend." }],
    };
  }
}

async function briefPdf(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([612, 792]);
  const at = (text: string, x: number, y: number) => page.drawText(text, { x, y, size: 11, font });
  at("Project brief", 72, 700);
  at("Item", 94, 560);
  at("Details", 142.6, 560);
  at("Deadline", 72.8, 516);
  at("48 hours from receiving this brief", 142.6, 516);
  at("TypeScript throughout: a Next.js and Tailwind CSS frontend, an Express", 142.6, 474.4);
  at("Stack", 72.8, 467.1);
  at("backend. Everything else is your choice", 139.5, 459.9);
  at("AI tools", 72.8, 418.3);
  at("Expected. Use any tools you like", 142.6, 418.3);
  return pdf.save();
}

describe("a quote of the value as printed", () => {
  const ctx = makeTestApp(new QuotingModel());
  let agent: Awaited<ReturnType<typeof signUp>>["agent"];
  beforeAll(async () => {
    ({ agent } = await signUp(ctx.app));
    await uploadAndWait(ctx, agent, await briefPdf(), "brief.pdf");
  });
  afterAll(() => ctx.cleanup());

  it("is verified against the extracted row", async () => {
    const res = (await agent.post("/api/chat/ask").send({ question: "What languages and stack are required?" })).body as AskResponse;
    expect(res.status).toBe("answered");
    expect(res.citations[0]!.passage).toContain("| Stack | TypeScript throughout: a Next.js and Tailwind CSS frontend, an Express backend.");
  });
});
