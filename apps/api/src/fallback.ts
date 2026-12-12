/**
 * What a question gets when the answer model can't answer: a rate limit, a
 * used-up daily quota, a timeout or an outage. Without this, every question
 * fails until the provider recovers, sometimes for hours.
 *
 * No model is involved, and nothing is written in our own words:
 *   1. If a few sentences clearly match the question, they are quoted, exactly
 *      as the offline extractive mode does.
 *   2. Otherwise the passages of the documents that best match the question
 *      are shown as related passages, explicitly not as an answer: documents
 *      named in the question (title words) first and alone, else only those
 *      whose passages match nearly as well as the best.
 *
 * Only passages from retrieveContext (searchChunks plus section expansion) are
 * used, and the result goes through verifyAnswer like any model output.
 */
import type { RetrievedChunk } from "./retrieval.ts";
import { ExtractiveModel } from "./llm/extractive.ts";
import type { ModelAnswer, PromptSource } from "./llm/types.ts";
import { contentTokens, stem } from "./textutil.ts";

/**
 * At most this many documents and passages are offered as related content.
 * Without a title match, another document is shown only if its best passage
 * scores at least `minRelativeScore` of the best passage overall (BM25).
 */
export const RELATED = { documents: 3, passages: 8, excerptChars: 220, minRelativeScore: 0.5 };

const extractive = new ExtractiveModel();

export async function offlineAnswer(
  question: string,
  sources: PromptSource[],
  chunks: RetrievedChunk[],
): Promise<{ raw: ModelAnswer; kind: "extractive" | "related" }> {
  const quoted = await extractive.answer(question, sources);
  if (quoted.status === "answered" && quoted.citations.length > 0) return { raw: quoted, kind: "extractive" };
  return { raw: relatedPassages(question, chunks), kind: "related" };
}

/** The opening of a passage, verbatim (line breaks become spaces), cut at a word boundary. */
export function excerpt(text: string, max = RELATED.excerptChars): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return space > max / 2 ? cut.slice(0, space) : cut;
}

function pages(list: RetrievedChunk[]): string {
  const nums = list.flatMap((c) => [c.pageStart, c.pageEnd]).filter((n): n is number => n !== null);
  if (!nums.length) return "";
  const lo = Math.min(...nums);
  const hi = Math.max(...nums);
  return lo === hi ? ` (p. ${lo})` : ` (pp. ${lo}–${hi})`;
}

/**
 * Which documents to offer. A document named in the question ("the take-home
 * assignment", "the BHEL syllabus") is what the user means: if any titles
 * match, only the best-matching titles are shown. Otherwise, documents whose
 * best passage is clearly weaker than the top one are left out, rather than
 * filling the list with loosely related files.
 */
export function relatedPassages(question: string, chunks: RetrievedChunk[]): ModelAnswer {
  const qTerms = new Set(contentTokens(question).map(stem));
  const docs = new Map<string, { title: string; first: number; best: number; chunks: { c: RetrievedChunk; label: string }[] }>();
  chunks.forEach((c, i) => {
    const d = docs.get(c.documentId) ?? { title: c.documentTitle, first: i, best: 0, chunks: [] };
    d.chunks.push({ c, label: `S${i + 1}` });
    // BM25 scores are negative (lower is better); passages added by section expansion score 0.
    d.best = Math.min(d.best, c.score);
    docs.set(c.documentId, d);
  });
  const titleHits = (title: string) => new Set(contentTokens(title).map(stem).filter((t) => qTerms.has(t))).size;
  let ranked = [...docs.values()]
    .map((d) => ({ ...d, hits: titleHits(d.title) }))
    .sort((a, b) => b.hits - a.hits || a.best - b.best || a.first - b.first);
  const topHits = ranked[0]?.hits ?? 0;
  if (topHits > 0) {
    ranked = ranked.filter((d) => d.hits === topHits);
  } else {
    const top = Math.min(...ranked.map((d) => d.best));
    if (top < 0) ranked = ranked.filter((d) => d.best <= top * RELATED.minRelativeScore);
  }
  ranked = ranked.slice(0, RELATED.documents);

  const citations: ModelAnswer["citations"] = [];
  const lines: string[] = [];
  for (const d of ranked) {
    const room = RELATED.passages - citations.length;
    if (room <= 0) break;
    const picked = d.chunks.slice(0, room);
    for (const { c, label } of picked) citations.push({ source_id: label, quote: excerpt(c.text) });
    lines.push(`• ${d.title}${pages(picked.map((p) => p.c))}`);
  }
  return {
    status: "insufficient_evidence",
    answer: `These parts of your documents best match the question:\n${lines.join("\n")}\nOpen a passage below to read it in full.`,
    citations,
  };
}
