/**
 * Split extracted text into overlapping passages for retrieval.
 *
 * - Chunks never cross a page boundary, so every citation maps to one page.
 * - Chunks are built from whole lines; a table row is never cut in half.
 * - Consecutive chunks overlap by roughly OVERLAP_CHARS of trailing lines,
 *   so a fact near a boundary appears whole in at least one chunk.
 * - When a chunk starts in the middle of a table, the table's header row is
 *   repeated at the top so the numbers keep their column meaning.
 * - Each chunk records the most recent heading as its "section".
 */
import type { Block, Extraction, Line } from "./extract/types.ts";
import { looksLikeInstructions } from "./safety.ts";

export const TARGET_CHARS = 1200;
export const OVERLAP_CHARS = 200;
const HARD_MAX_LINE = 1500;

export interface Chunk {
  pageStart: number | null;
  pageEnd: number | null;
  section: string | null;
  text: string;
  hasTable: boolean;
  instructionLike: boolean;
}

interface Item extends Line {
  section: string | null;
  /** Header row of the table this row belongs to (if a table row). */
  tableHeader: string | null;
}

export function chunkExtraction(extraction: Extraction): Chunk[] {
  const chunks: Chunk[] = [];
  let section: string | null = null;
  for (const block of extraction.blocks) {
    const { items, lastSection } = annotate(block, section);
    section = lastSection;
    chunks.push(...chunkBlock(block.page, items));
  }
  return chunks;
}

function annotate(block: Block, startSection: string | null) {
  let section = startSection;
  let header: string | null = null;
  const items: Item[] = [];
  let prevKind: Line["kind"] | null = null;
  for (const line of splitLongLines(block.lines)) {
    if (!line.text.trim()) {
      // Blank lines end tables but are otherwise dropped.
      header = null;
      prevKind = null;
      continue;
    }
    if (line.kind === "heading") section = line.text.trim().slice(0, 120);
    if (line.kind === "table") {
      if (prevKind !== "table") header = line.text;
    } else {
      header = null;
    }
    items.push({ ...line, section, tableHeader: line.kind === "table" ? header : null });
    prevKind = line.kind;
  }
  return { items, lastSection: section };
}

function chunkBlock(page: number | null, items: Item[]): Chunk[] {
  const out: Chunk[] = [];
  let start = 0;
  while (start < items.length) {
    let end = start;
    let size = 0;
    while (end < items.length && (size === 0 || size + items[end]!.text.length + 1 <= TARGET_CHARS)) {
      // A heading starts a new section: start a new chunk so citations name the right section.
      if (end > start && items[end]!.kind === "heading" && sliceHasBody(items, start, end)) break;
      size += items[end]!.text.length + 1;
      end++;
    }
    const slice = items.slice(start, end);
    const first = slice[0]!;
    const lines = slice.map((i) => i.text);
    // Starting mid-table: repeat the header row so columns stay meaningful.
    if (first.kind === "table" && first.tableHeader && first.tableHeader !== first.text) {
      lines.unshift(first.tableHeader);
    }
    const text = lines.join("\n");
    out.push({
      pageStart: page,
      pageEnd: page,
      section: first.kind === "heading" ? first.text.trim().slice(0, 120) : first.section,
      text,
      hasTable: slice.some((i) => i.kind === "table"),
      instructionLike: looksLikeInstructions(text),
    });
    if (end >= items.length) break;
    if (items[end]!.kind === "heading") {
      start = end; // no overlap across a section boundary
      continue;
    }
    // Step back over trailing lines to create the overlap, but always advance.
    let next = end;
    let overlap = 0;
    while (next - 1 > start && overlap + items[next - 1]!.text.length <= OVERLAP_CHARS) {
      next--;
      overlap += items[next]!.text.length + 1;
    }
    start = next;
  }
  return out;
}

function sliceHasBody(items: Item[], start: number, end: number): boolean {
  for (let i = start; i < end; i++) if (items[i]!.kind !== "heading") return true;
  return false;
}

/** Break pathological very long lines (e.g. text files without newlines) at sentence/word boundaries. */
function splitLongLines(lines: Line[]): Line[] {
  const out: Line[] = [];
  for (const line of lines) {
    if (line.text.length <= HARD_MAX_LINE) {
      out.push(line);
      continue;
    }
    const pieces = line.text.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [line.text];
    let buf = "";
    for (const piece of pieces) {
      if (buf && buf.length + piece.length > TARGET_CHARS / 2) {
        out.push(...hardWrap(buf, line.kind));
        buf = "";
      }
      buf += piece;
    }
    if (buf) out.push(...hardWrap(buf, line.kind));
  }
  return out;
}

function hardWrap(text: string, kind: Line["kind"]): Line[] {
  const out: Line[] = [];
  let rest = text.trim();
  while (rest.length > TARGET_CHARS / 2) {
    let cut = rest.lastIndexOf(" ", TARGET_CHARS / 2);
    if (cut < 100) cut = TARGET_CHARS / 2;
    out.push({ kind, text: rest.slice(0, cut).trim() });
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push({ kind, text: rest });
  return out;
}
