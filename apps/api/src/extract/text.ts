import { ExtractionError, type Extraction, type Line } from "./types.ts";

/** Plain text and Markdown. Markdown headings become sections; pipe tables stay as rows. */
export function extractText(data: Uint8Array, markdown: boolean): Extraction {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    throw new ExtractionError("This text file isn't valid UTF-8. Save it as UTF-8 and upload it again.");
  }
  text = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  if (text.replace(/\s/g, "").length === 0) throw new ExtractionError("This file is empty.");

  const lines: Line[] = text.split("\n").map((raw) => {
    const line = raw.replace(/\t/g, "  ").trimEnd();
    if (markdown && /^#{1,6}\s+\S/.test(line)) return { kind: "heading", text: line.replace(/^#{1,6}\s+/, "") };
    if (markdown && /^\s*\|.*\|\s*$/.test(line)) return { kind: "table", text: line.trim() };
    return { kind: "text", text: line };
  });
  return { pageCount: null, blocks: [{ page: null, lines }], warnings: [] };
}
