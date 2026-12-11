export type LineKind = "text" | "heading" | "table";

export interface Line {
  text: string;
  kind: LineKind;
}

/** A page of a PDF, or the whole body of a text/markdown file (page = null). */
export interface Block {
  page: number | null;
  lines: Line[];
}

export interface Extraction {
  pageCount: number | null;
  blocks: Block[];
  /** User-facing caveats about what could not be extracted reliably. */
  warnings: string[];
}

/** Thrown for problems the user can act on; the message is shown verbatim. */
export class ExtractionError extends Error {}
