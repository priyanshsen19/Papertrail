/**
 * PDF text extraction with pdf.js.
 *
 * pdf.js gives positioned text fragments, not lines or tables. We rebuild
 * the layout ourselves:
 *   1. group fragments into visual lines by their baseline (y),
 *   2. split a line into cells wherever there is a wide horizontal gap,
 *   3. mark runs of consecutive multi-cell lines as table rows and render
 *      them as "| a | b | c |" so each row stays together in one line,
 *   4. mark short lines set noticeably larger than body text as headings,
 *      which become the "section" shown in citations.
 *
 * Known limits (documented in the README): no OCR for scanned pages,
 * multi-column prose can be interleaved line by line, merged/spanning table
 * cells are not reconstructed, and text drawn as vector paths is invisible.
 * Pages we cannot read are reported as warnings, never silently skipped.
 */
import type { TextItem } from "pdfjs-dist/types/src/display/api.js";
import { ExtractionError, type Block, type Extraction, type Line } from "./types.ts";

export const MAX_PDF_PAGES = 1000;
const MIN_CHARS_FOR_TEXT_PAGE = 15;

interface Frag {
  str: string;
  x: number;
  y: number;
  w: number;
  size: number;
}

interface RawLine {
  cells: string[];
  size: number;
}

/** A line with its position, while lines are still being assembled. */
interface PlacedLine extends RawLine {
  y: number;
  minX: number;
  maxX: number;
}

let pdfjsPromise: Promise<typeof import("pdfjs-dist/legacy/build/pdf.mjs")> | null = null;
const loadPdfjs = () => (pdfjsPromise ??= import("pdfjs-dist/legacy/build/pdf.mjs"));

export async function extractPdf(data: Uint8Array): Promise<Extraction> {
  const pdfjs = await loadPdfjs();
  // pdf.js v6 never evaluates PDF-embedded code; we also skip font loading,
  // since we only need text positions.
  const task = pdfjs.getDocument({
    data,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false,
    verbosity: 0,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    await task.destroy();
    const name = (err as { name?: string })?.name;
    if (name === "PasswordException") {
      throw new ExtractionError("This PDF is password-protected. Remove the password and upload it again.");
    }
    throw new ExtractionError("This file could not be read as a PDF. It may be damaged or not really a PDF.");
  }

  try {
    const warnings: string[] = [];
    const total = doc.numPages;
    const pagesToRead = Math.min(total, MAX_PDF_PAGES);
    if (total > MAX_PDF_PAGES) {
      warnings.push(`Only the first ${MAX_PDF_PAGES} of ${total} pages were indexed.`);
    }

    const rawPages: { page: number; lines: RawLine[] }[] = [];
    const emptyPages: number[] = [];
    const garbledPages: number[] = [];
    const failedPages: number[] = [];

    for (let p = 1; p <= pagesToRead; p++) {
      try {
        const page = await doc.getPage(p);
        const content = await page.getTextContent();
        page.cleanup();
        const frags = content.items
          // Whitespace-only fragments are dropped: pdf.js emits them to bridge
          // gaps, which would hide table column gaps. Spaces are re-inferred
          // from geometry in buildLines.
          .filter((it): it is TextItem => "str" in it && it.str.trim().length > 0)
          .map((it) => ({
            str: it.str,
            x: it.transform[4] as number,
            y: it.transform[5] as number,
            w: it.width,
            size: Math.hypot(it.transform[2] as number, it.transform[3] as number) || it.height || 10,
          }));
        const lines = buildLines(frags);
        const text = lines.map((l) => l.cells.join(" ")).join("\n");
        if (text.replace(/\s/g, "").length < MIN_CHARS_FOR_TEXT_PAGE) {
          emptyPages.push(p);
          continue;
        }
        if (looksGarbled(text)) garbledPages.push(p);
        rawPages.push({ page: p, lines });
      } catch {
        failedPages.push(p);
      }
      // Let other requests run while a long PDF is processed.
      if (p % 10 === 0) await new Promise((r) => setImmediate(r));
    }

    if (rawPages.length === 0) {
      throw new ExtractionError(
        failedPages.length === pagesToRead
          ? "None of the pages in this PDF could be read. It may be damaged."
          : "No selectable text was found. This looks like a scanned or image-only PDF, and OCR isn't supported yet.",
      );
    }
    if (emptyPages.length) {
      warnings.push(
        `${describePages(emptyPages)} had no selectable text (likely scanned images or charts) and can't be searched.`,
      );
    }
    if (garbledPages.length) {
      warnings.push(
        `Text on ${describePages(garbledPages).toLowerCase()} may be garbled (unusual font encoding); answers from those pages may be unreliable.`,
      );
    }
    if (failedPages.length) {
      warnings.push(`${describePages(failedPages)} could not be read and were skipped.`);
    }

    const bodySize = medianSize(rawPages.flatMap((p) => p.lines));
    const blocks: Block[] = rawPages.map(({ page, lines }) => ({ page, lines: classifyLines(lines, bodySize) }));
    return { pageCount: total, blocks, warnings };
  } finally {
    await task.destroy();
  }
}

/** Group positioned fragments into lines of cells. */
export function buildLines(frags: Frag[]): RawLine[] {
  const sorted = [...frags].sort((a, b) => b.y - a.y || a.x - b.x);
  const groups: Frag[][] = [];
  for (const f of sorted) {
    const current = groups[groups.length - 1];
    const ref = current?.[0];
    if (current && ref && Math.abs(ref.y - f.y) <= Math.max(2, 0.45 * Math.min(ref.size, f.size))) {
      current.push(f);
    } else {
      groups.push([f]);
    }
  }

  const placed: PlacedLine[] = [];
  for (const group of groups) {
    group.sort((a, b) => a.x - b.x);
    const size = Math.max(...group.map((f) => f.size));
    const cells: string[] = [];
    let cell = "";
    let prevEnd: number | null = null;
    for (const f of group) {
      if (prevEnd !== null) {
        const gap = f.x - prevEnd;
        if (gap > 1.5 * f.size && cell.trim()) {
          // A wide gap: a new column / table cell.
          cells.push(cell.trim());
          cell = "";
        } else if (gap > 0.15 * f.size && !cell.endsWith(" ") && !f.str.startsWith(" ")) {
          cell += " ";
        }
      }
      cell += f.str;
      prevEnd = f.x + f.w;
    }
    if (cell.trim()) cells.push(cell.trim());
    const cleaned = cells.map((c) => c.replace(/\s+/g, " ")).filter(Boolean);
    if (!cleaned.length) continue;
    const minX = Math.min(...group.map((f) => f.x));
    const maxX = Math.max(...group.map((f) => f.x + f.w));
    placed.push({ cells: cleaned, size, y: group[0]!.y, minX, maxX });
  }
  return mergeCenteredLabels(placed).map(({ cells, size }) => ({ cells, size }));
}

/**
 * A table row whose value wraps onto two lines often has its label centred
 * vertically, so it sits on its own line between the two halves of the value:
 *
 *     TypeScript throughout: a Next.js and Tailwind CSS frontend, an Express
 *   Stack
 *     backend. Everything else is your choice
 *
 * Read line by line, the label lands mid-sentence ("an Express Stack backend"),
 * and a model quoting the sentence as printed can't be verified. So a line that
 * sits entirely left of the lines just above and below it, when those two are
 * consecutive lines of one column, is read as the label of that row:
 * "| Stack | TypeScript throughout: ... an Express backend. Everything else is your choice |".
 */
function mergeCenteredLabels(lines: PlacedLine[]): PlacedLine[] {
  const out: PlacedLine[] = [];
  for (let i = 0; i < lines.length; i++) {
    const above = out[out.length - 1];
    const label = lines[i]!;
    const below = lines[i + 1];
    const isLabel =
      above &&
      below &&
      label.cells.length === 1 &&
      above.cells.length === 1 &&
      below.cells.length === 1 &&
      label.cells[0]!.length <= 40 &&
      // The label is left of both halves, which start in the same column...
      label.maxX + label.size < Math.min(above.minX, below.minX) &&
      Math.abs(above.minX - below.minX) <= 0.5 * label.size &&
      // ...and those halves are consecutive lines, with the label between them.
      above.y - below.y <= 2.5 * Math.max(above.size, below.size) &&
      above.y > label.y &&
      label.y > below.y;
    if (isLabel) {
      out[out.length - 1] = {
        cells: [label.cells[0]!, `${above.cells[0]} ${below.cells[0]}`],
        size: Math.max(above.size, label.size, below.size),
        y: above.y,
        minX: label.minX,
        maxX: Math.max(above.maxX, below.maxX),
      };
      i++; // the lower half is consumed
    } else {
      out.push(label);
    }
  }
  return out;
}

/**
 * Decide which lines are table rows and which are headings.
 * A table row is a multi-cell line next to at least one other multi-cell line.
 */
export function classifyLines(lines: RawLine[], bodySize: number): Line[] {
  return lines.map((line, i) => {
    const multi = (l?: RawLine) => (l?.cells.length ?? 0) >= 2;
    if (multi(line) && (multi(lines[i - 1]) || multi(lines[i + 1]))) {
      return { kind: "table", text: `| ${line.cells.join(" | ")} |` };
    }
    const text = line.cells.join("  ");
    const isHeading =
      line.cells.length === 1 &&
      text.length >= 3 &&
      text.length <= 120 &&
      /[A-Za-z]/.test(text) &&
      bodySize > 0 &&
      line.size >= bodySize * 1.18;
    return { kind: isHeading ? "heading" : "text", text };
  });
}

function medianSize(lines: RawLine[]): number {
  // Weight by text length so the body font dominates.
  const sizes: number[] = [];
  for (const l of lines) {
    const n = Math.min(200, l.cells.join("").length);
    for (let i = 0; i < n; i += 10) sizes.push(Math.round(l.size * 10) / 10);
  }
  if (!sizes.length) return 0;
  sizes.sort((a, b) => a - b);
  return sizes[Math.floor(sizes.length / 2)] ?? 0;
}

function looksGarbled(text: string): boolean {
  const chars = text.replace(/\s/g, "");
  if (!chars.length) return false;
  // Private-use glyphs, replacement chars, control chars, or "(cid:123)" artifacts.
  const bad = (chars.match(/[-�\u0000-\u001F]/g) ?? []).length;
  const cid = (text.match(/\(cid:\d+\)/g) ?? []).length * 8;
  return (bad + cid) / chars.length > 0.1;
}

export function describePages(pages: number[]): string {
  const ranges: string[] = [];
  let start = pages[0]!;
  let prev = start;
  for (const p of [...pages.slice(1), Infinity]) {
    if (p === prev + 1) {
      prev = p;
      continue;
    }
    ranges.push(start === prev ? `${start}` : `${start}–${prev}`);
    start = p;
    prev = p;
  }
  const shown = ranges.slice(0, 8).join(", ") + (ranges.length > 8 ? ", …" : "");
  return `${pages.length === 1 ? "Page" : "Pages"} ${shown}`;
}
