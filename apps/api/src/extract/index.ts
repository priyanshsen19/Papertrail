import { extractPdf } from "./pdf.ts";
import { extractText } from "./text.ts";
import { ExtractionError, type Extraction } from "./types.ts";

export { ExtractionError } from "./types.ts";
export type { Extraction } from "./types.ts";

export type SupportedKind = "pdf" | "markdown" | "text";

export const SUPPORTED_EXTENSIONS = [".pdf", ".md", ".markdown", ".txt"];

/**
 * Decide the file kind from its content (magic bytes) and extension.
 * We never trust the browser-supplied MIME type.
 */
export function detectKind(filename: string, data: Uint8Array): { kind: SupportedKind; mime: string } {
  const lower = filename.toLowerCase();
  const head = Buffer.from(data.subarray(0, 1024)).toString("latin1");
  if (head.includes("%PDF-")) return { kind: "pdf", mime: "application/pdf" };
  if (lower.endsWith(".pdf")) {
    throw new ExtractionError("This file has a .pdf name but isn't a PDF. It may be damaged.");
  }
  const binary = data.subarray(0, 8000).includes(0);
  if (!binary && (lower.endsWith(".md") || lower.endsWith(".markdown"))) {
    return { kind: "markdown", mime: "text/markdown" };
  }
  if (!binary && lower.endsWith(".txt")) return { kind: "text", mime: "text/plain" };
  throw new ExtractionError(
    "Unsupported file type. Upload a PDF, Markdown (.md) or plain-text (.txt) file. Word, Excel and images aren't supported yet.",
  );
}

export async function extract(kind: SupportedKind, data: Uint8Array): Promise<Extraction> {
  if (kind === "pdf") return extractPdf(data);
  return extractText(data, kind === "markdown");
}
