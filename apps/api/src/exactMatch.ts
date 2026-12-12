/**
 * "Find this text": a question that quotes a phrase and asks where it is
 * ("where does "Multimodal RAG for Document Generation" appear?") is answered
 * by searching for that exact wording, with no model call. It takes
 * milliseconds instead of a model round trip, and works when the model is down.
 *
 * Only for find-style questions: "what does "force majeure" mean?" quotes a
 * phrase but wants an explanation, so it goes through the normal pipeline.
 * The search runs through searchChunks (same user/current-version/ready
 * scoping as every other search), and the result is verified like any answer.
 */
import type { DB } from "./db.ts";
import type { ModelAnswer } from "./llm/types.ts";
import { type RetrievedChunk, searchChunks } from "./retrieval.ts";
import { normalizeForMatch } from "./textutil.ts";

/** Shorter quoted text ("RAG") is too ambiguous for a direct search; it takes the normal route. */
const MIN_PHRASE_CHARS = 12;
const MAX_DOCUMENTS = 8;
const MAX_QUOTE_CHARS = 300;

const FIND_INTENT =
  /\b(find|where|search|locate|look(?:ing)?\s+for|which\s+(?:file|document|pdf|doc|one)s?|contains?|containing|mentions?|mentioned|appears?|exists?|show\s+me|is\s+there|does\s+any)\b/i;

/** The quoted phrase, if the question is a request to find it; otherwise null. */
export function exactPhraseRequest(question: string): string | null {
  const quoted = [...question.matchAll(/["“”]([^"“”]+)["“”]/g)].map((m) => m[1]!.trim());
  if (quoted.length !== 1) return null;
  const phrase = quoted[0]!;
  if (normalizeForMatch(phrase).length < MIN_PHRASE_CHARS) return null;
  const rest = question.replace(/["“”][^"“”]+["“”]/g, " ");
  const restWords = rest.match(/[\p{L}\p{N}]+/gu) ?? [];
  return restWords.length === 0 || FIND_INTENT.test(rest) ? phrase : null;
}

/** FTS5 phrase query: the words in order, each matched like the index tokenizes them. */
function phraseQuery(phrase: string): string | null {
  const words = phrase.toLowerCase().match(/[\p{L}\p{N}]+/gu);
  return words?.length ? `"${words.join(" ")}"` : null;
}

/** The passage's own line holding the phrase (verbatim), or the phrase itself. */
function quoteFor(chunk: RetrievedChunk, phrase: string): string {
  const target = normalizeForMatch(phrase);
  const line = chunk.text.split("\n").find((l) => normalizeForMatch(l).includes(target));
  return line && line.trim().length <= MAX_QUOTE_CHARS ? line.trim() : phrase;
}

function pages(chunks: RetrievedChunk[]): string {
  const nums = [...new Set(chunks.map((c) => c.pageStart).filter((p): p is number => p !== null))].sort((a, b) => a - b);
  if (nums.length === 0) return "";
  return nums.length === 1 ? ` (p. ${nums[0]})` : ` (pp. ${nums.join(", ")})`;
}

/**
 * Where the phrase occurs, one citation per document. null when it occurs
 * nowhere, so the caller can fall back to the normal pipeline.
 */
export function exactMatchAnswer(
  db: DB,
  userId: string,
  phrase: string,
  documentIds?: string[],
): { raw: ModelAnswer; chunks: RetrievedChunk[] } | null {
  const query = phraseQuery(phrase);
  if (!query) return null;
  const target = normalizeForMatch(phrase);
  // The FTS phrase match is stemmed; keep only passages with the exact wording.
  const hits = searchChunks(db, userId, query, { documentIds, limit: 50 }).filter((c) => normalizeForMatch(c.text).includes(target));
  if (hits.length === 0) return null;

  const byDoc = new Map<string, RetrievedChunk[]>();
  for (const c of hits) byDoc.set(c.documentId, [...(byDoc.get(c.documentId) ?? []), c]);
  const docs = [...byDoc.values()].slice(0, MAX_DOCUMENTS);
  const cited = docs.map((cs) => cs[0]!);

  const lines = docs.map((cs, i) => `• ${cs[0]!.documentTitle}${pages(cs)} [S${i + 1}]`);
  const more = byDoc.size > docs.length ? `\n…and ${byDoc.size - docs.length} more document${byDoc.size - docs.length === 1 ? "" : "s"}.` : "";
  const count = byDoc.size === 1 ? "1 document" : `${byDoc.size} documents`;
  return {
    chunks: cited,
    raw: {
      status: "answered",
      answer: `Found “${phrase}” word for word in ${count}:\n${lines.join("\n")}${more}`,
      citations: cited.map((c, i) => ({ source_id: `S${i + 1}`, quote: quoteFor(c, phrase) })),
    },
  };
}
