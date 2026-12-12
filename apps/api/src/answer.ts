/**
 * Question → retrieval → model → verification → response.
 *
 * The model is never trusted to cite honestly. After it answers, every
 * citation is checked mechanically:
 *   - it must name one of the passages we actually retrieved for this
 *     question (for this user), and
 *   - its quote must occur in that passage (after whitespace/case/quote-style
 *     normalisation; "…" may join separate verbatim fragments).
 * Unverifiable citations are dropped and their [S#] markers removed. An
 * "answered" response with no verifiable citation is withheld and turned
 * into an abstention. A wrong answer is worse than no answer.
 */
import type { AskRequest, AskResponse, Citation } from "@papertrail/shared";
import { answerCache } from "./answerCache.ts";
import type { DB } from "./db.ts";
import { HttpError } from "./http.ts";
import { type AnswerModel, ModelError, type ModelAnswer, type PromptSource } from "./llm/types.ts";
import { offlineAnswer } from "./fallback.ts";
import { secondsSince } from "./log.ts";
import { type RetrievedChunk, buildFtsQuery, countSearchable, retrieveContext, searchableVersionIds } from "./retrieval.ts";
import { normalizeForMatch } from "./textutil.ts";

/** Shortest quote accepted as evidence (normalised characters). */
export const MIN_QUOTE_CHARS = 12;

/**
 * What happened while answering, for the request log line (routes/chat.ts).
 * Counts, durations and outcomes only: never question or document text.
 */
export interface AskTrace {
  documents?: number;
  cache?: "hit" | "miss" | "skipped";
  rewrite?: string;
  retrieve?: string;
  candidates?: number;
  passages?: number;
  chars?: number;
  expanded?: number;
  answer?: string;
  citations?: number;
  dropped?: number;
  /** The model failed and the offline fallback answered: quoted sentences or related passages. */
  fallback?: "extractive" | "related";
}

function outcome(err: unknown): string {
  if (err instanceof ModelError) return err.status === 504 ? "timeout" : `error-${err.status}`;
  return "error";
}

export async function answerQuestion(
  db: DB,
  model: AnswerModel,
  userId: string,
  req: AskRequest,
  trace: AskTrace = {},
): Promise<AskResponse> {
  const base = { citations: [] as Citation[], notes: [] as string[], mode: model.mode, cached: false, fallback: null };

  // Scope check: every requested document must belong to the caller.
  let documentIds: string[] | undefined;
  if (req.documentIds?.length) {
    documentIds = [...new Set(req.documentIds)];
    const owned = db
      .prepare<string[], { n: number }>(
        `SELECT COUNT(*) AS n FROM documents WHERE user_id = ? AND id IN (${documentIds.map(() => "?").join(",")})`,
      )
      .get(userId, ...documentIds);
    if ((owned?.n ?? 0) !== documentIds.length) throw new HttpError(404, "not_found", "Document not found.");
  }

  const { ready, processing } = countSearchable(db, userId, documentIds);
  trace.documents = ready;
  if (ready === 0) {
    return {
      ...base,
      status: "insufficient_evidence",
      answer: processing
        ? "Your documents are still being processed. Ask again once they show as Ready."
        : "There are no ready documents to search yet. Upload a document and wait until it shows as Ready.",
      searchedDocuments: 0,
    };
  }

  // Same question, same document versions, asked recently: reuse the answer.
  const cacheKey = answerCache.key({
    userId,
    question: req.question,
    previousQuestions: req.previousQuestions ?? [],
    documentIds,
    versionIds: searchableVersionIds(db, userId, documentIds),
    mode: model.mode,
  });
  const hit = answerCache.get(cacheKey);
  if (hit) {
    trace.cache = "hit";
    return { ...hit, cached: true };
  }
  const { response, rewriteOk } = await retrieveAndAnswer(db, model, userId, req, documentIds, ready, trace);
  // An answer produced without the rewrite step (it failed or timed out), or by
  // the offline fallback, is a degraded one: don't let it stand in for a proper
  // answer for the next hour.
  if (rewriteOk && !response.fallback) {
    answerCache.set(cacheKey, userId, response);
    trace.cache = "miss";
  } else {
    trace.cache = "skipped";
  }
  return response;
}

async function retrieveAndAnswer(
  db: DB,
  model: AnswerModel,
  userId: string,
  req: AskRequest,
  documentIds: string[] | undefined,
  ready: number,
  trace: AskTrace,
): Promise<{ response: AskResponse; rewriteOk: boolean }> {
  const base = { citations: [] as Citation[], notes: [] as string[], mode: model.mode, cached: false, fallback: null };

  // Optional: let the model turn follow-ups into standalone searches and add synonyms.
  let keywords: string[] = [];
  let standalone = req.question;
  let rewriteOk = false;
  let started = Date.now();
  try {
    const rewrite = await model.rewriteQuery(req.question, req.previousQuestions ?? []);
    keywords = [rewrite.query, ...rewrite.keywords];
    standalone = rewrite.query || req.question;
    rewriteOk = true;
    trace.rewrite = `ok/${secondsSince(started)}`;
  } catch (err) {
    // Fall back to the raw question; retrieval still works, less well.
    trace.rewrite = `${outcome(err)}/${secondsSince(started)}`;
  }

  started = Date.now();
  const ftsQuery = buildFtsQuery(req.question, keywords);
  const stats = { candidates: 0, expanded: 0 };
  const chunks = ftsQuery ? retrieveContext(db, userId, ftsQuery, { documentIds, stats }) : [];
  trace.retrieve = secondsSince(started);
  trace.candidates = stats.candidates;
  trace.expanded = stats.expanded;
  trace.passages = chunks.length;
  trace.chars = chunks.reduce((n, c) => n + c.text.length, 0);
  if (chunks.length === 0) {
    return {
      rewriteOk,
      response: {
        ...base,
        status: "insufficient_evidence",
        answer: "I couldn't find anything in your documents that matches this question, so I can't answer it.",
        searchedDocuments: ready,
      },
    };
  }

  const sources: PromptSource[] = chunks.map((c, i) => ({
    label: `S${i + 1}`,
    documentTitle: c.documentTitle,
    page: c.pageStart,
    section: c.section,
    text: c.text,
  }));
  started = Date.now();
  let raw: ModelAnswer;
  let fallback: string | null = null;
  try {
    raw = await model.answer(standalone === req.question ? req.question : `${req.question}\n(Interpreted as: ${standalone})`, sources);
    trace.answer = `ok/${secondsSince(started)}`;
  } catch (err) {
    trace.answer = `${outcome(err)}/${secondsSince(started)}`;
    // The model is unavailable (quota, timeout, outage, broken output): rather
    // than an error, show what matches in the documents, verbatim, without a
    // model. A model that declined to answer (422) is not overridden.
    if (!(err instanceof ModelError) || err.status < 500 || model.mode !== "llm") throw err;
    const offline = await offlineAnswer(req.question, sources, chunks);
    raw = offline.raw;
    trace.fallback = offline.kind;
    fallback = err.message;
  }
  const check = { rejected: 0 };
  const verified = verifyAnswer(raw, chunks, check);
  trace.citations = verified.citations.length;
  trace.dropped = check.rejected;
  return {
    rewriteOk,
    response: { ...verified, mode: fallback ? "extractive" : model.mode, searchedDocuments: ready, cached: false, fallback },
  };
}

/** Does `quote` occur in `passage`? Fragments joined by "…" / "..." must each occur, in order. */
export function quoteOccursIn(quote: string, passage: string): boolean {
  const hay = normalizeForMatch(passage);
  const parts = normalizeForMatch(quote)
    .replace(/^["'“”]+|["'“”]+$/g, "")
    .split(/\s*(?:…|\.\.\.)\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  const total = parts.reduce((n, p) => n + p.length, 0);
  if (total < MIN_QUOTE_CHARS) return false;
  let from = 0;
  for (const part of parts) {
    const at = hay.indexOf(part, from);
    if (at === -1) return false;
    from = at + part.length;
  }
  return true;
}

/**
 * `check.rejected` receives the number of citations that failed verification
 * (a second quote from an already-cited passage is not a failure).
 */
export function verifyAnswer(
  raw: ModelAnswer,
  chunks: RetrievedChunk[],
  check: { rejected: number } = { rejected: 0 },
): Omit<AskResponse, "mode" | "searchedDocuments" | "cached" | "fallback"> {
  const byLabel = new Map(chunks.map((c, i) => [`S${i + 1}`, c]));
  const citations = new Map<string, Citation>();
  let rejected = 0;

  for (const c of raw.citations) {
    const label = c.source_id.trim().replace(/^\[|\]$/g, "").toUpperCase();
    const chunk = byLabel.get(label);
    if (!chunk || !quoteOccursIn(c.quote, chunk.text)) {
      rejected++;
      continue;
    }
    if (citations.has(label)) continue; // one quote per passage is enough to show
    citations.set(label, {
      label,
      documentId: chunk.documentId,
      documentTitle: chunk.documentTitle,
      version: chunk.version,
      pageStart: chunk.pageStart,
      pageEnd: chunk.pageEnd,
      section: chunk.section,
      quote: c.quote.trim().replace(/^["“]|["”]$/g, ""),
      passage: chunk.text,
      containsInstructionLikeText: chunk.instructionLike,
    });
  }

  check.rejected = rejected;

  const notes: string[] = [];
  // Remove [S#] markers that don't point at a verified citation.
  let strippedMarkers = 0;
  const answer = raw.answer
    .replace(/\[((?:S\d+)(?:\s*,\s*S\d+)*)\]/gi, (_m, inner: string) => {
      const kept = inner
        .split(/\s*,\s*/)
        .map((l) => l.toUpperCase())
        .filter((l) => citations.has(l));
      if (kept.length === 0) {
        strippedMarkers++;
        return "";
      }
      return `[${kept.join(", ")}]`;
    })
    .replace(/[ \t]+([.,;:])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  if (raw.status === "answered" && citations.size === 0) {
    return {
      status: "insufficient_evidence",
      answer:
        "I found related passages, but couldn't verify an answer against them, so I'm not showing one. Try rephrasing the question or naming the document or section.",
      citations: [],
      notes: ["The drafted answer cited text that could not be matched to your documents, so it was withheld."],
    };
  }

  if (rejected > 0 || strippedMarkers > 0) {
    notes.push(
      `${rejected || strippedMarkers} citation${(rejected || strippedMarkers) === 1 ? "" : "s"} could not be verified against the source text and ${
        (rejected || strippedMarkers) === 1 ? "was" : "were"
      } removed. Treat any sentence without a citation with caution.`,
    );
  }
  if ([...citations.values()].some((c) => c.containsInstructionLikeText)) {
    notes.push(
      "A cited passage contains text that looks like instructions to an AI. It was treated as document content, not followed.",
    );
  }

  const ordered = [...citations.values()].sort((a, b) => Number(a.label.slice(1)) - Number(b.label.slice(1)));
  return {
    status: raw.status,
    answer: answer || (raw.status === "insufficient_evidence" ? "The documents don't contain enough information to answer this." : ""),
    citations: ordered,
    notes,
  };
}
