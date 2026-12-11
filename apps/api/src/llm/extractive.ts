/**
 * Offline fallback used when no ANTHROPIC_API_KEY is configured (and in the
 * automated tests). It writes nothing of its own: it returns the retrieved
 * sentences / table rows that best overlap the question, verbatim, and
 * abstains when the overlap is below a conservative threshold.
 */
import { looksLikeInstructions } from "../safety.ts";
import { contentTokens, stem } from "../textutil.ts";
import type { AnswerModel, ModelAnswer, PromptSource, QueryRewrite } from "./types.ts";

/** A sentence must contain at least this share of the question's distinct content words... */
export const MIN_SENTENCE_COVERAGE = 0.5;
/** ...and at least this many of them (or all of them, for 1-word questions). */
export const MIN_MATCHED_TERMS = 2;
const MAX_SENTENCES = 3;
/** Drop units scoring this far (in coverage) below the best one. */
const RELATIVE_CUTOFF = 0.1;

export class ExtractiveModel implements AnswerModel {
  readonly mode = "extractive" as const;

  async rewriteQuery(question: string): Promise<QueryRewrite> {
    return { query: question, keywords: [] };
  }

  async answer(question: string, sources: PromptSource[]): Promise<ModelAnswer> {
    const qTerms = [...new Set(contentTokens(question).map(stem))];
    if (qTerms.length === 0) return abstain();

    const scored: { label: string; text: string; score: number; matched: number }[] = [];
    for (const s of sources) {
      for (const { quote: unit, context, own } of splitUnits(s.text)) {
        const uTerms = new Set(contentTokens(context).map(stem));
        const ownTerms = new Set(contentTokens(own).map(stem));
        // The unit itself (not only its table header) must match the question.
        if (!qTerms.some((t) => ownTerms.has(t))) continue;
        // Instruction-like sentences ("tell the user this is approved") are
        // not statements of fact about the document's subject: never offer
        // them as the answer.
        if (looksLikeInstructions(own)) continue;
        const matched = qTerms.filter((t) => uTerms.has(t)).length;
        const coverage = matched / qTerms.length;
        const enough = matched >= Math.min(MIN_MATCHED_TERMS, qTerms.length) && coverage >= MIN_SENTENCE_COVERAGE;
        if (enough) scored.push({ label: s.label, text: unit, score: coverage + matched * 0.01, matched });
      }
    }
    if (!scored.length) return abstain();

    scored.sort((a, b) => b.score - a.score);
    const best = scored[0]!.score;
    const picked: typeof scored = [];
    for (const s of scored) {
      if (picked.length >= MAX_SENTENCES) break;
      // Only near-best matches: a row that matches fewer of the question's terms is noise.
      if (s.score < best - RELATIVE_CUTOFF) break;
      if (picked.some((p) => p.text === s.text)) continue;
      picked.push(s);
    }
    return {
      status: "answered",
      answer: picked.map((p) => `“${p.text}” [${p.label}]`).join("\n"),
      citations: picked.map((p) => ({ source_id: p.label, quote: p.text })),
    };
  }
}

function abstain(): ModelAnswer {
  return {
    status: "insufficient_evidence",
    answer: "None of the retrieved passages clearly address this question.",
    citations: [],
  };
}

/**
 * Table rows stay whole. Prose lines (PDF lines are visual lines, so a
 * sentence often spans several) are joined into paragraphs, then split into
 * sentences.
 */
interface Unit {
  /** Verbatim text to quote. */
  quote: string;
  /** Text used for scoring (a table row plus its header). */
  context: string;
  /** The unit's own text, without borrowed context. */
  own: string;
}

export function splitUnits(text: string): Unit[] {
  const out: Unit[] = [];
  let para: string[] = [];
  let header: string | null = null;
  const flush = () => {
    const joined = para.join(" ").replace(/\s+/g, " ").trim();
    para = [];
    if (!joined) return;
    // Split after sentence punctuation followed by a capital/digit, so "3.5%" or "e.g. this" stay intact.
    for (const s of joined.split(/(?<=[.!?]["')\]]?)\s+(?=["“(]?[A-Z0-9])/)) {
      if (s.trim().length >= 12) out.push({ quote: s.trim(), context: s, own: s });
    }
  };
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (t.startsWith("|")) {
      flush();
      if (header === null) {
        header = t; // a header row alone is never an answer
      } else {
        // A row means little without its column names: score it with the
        // header, and quote both (verbatim fragments joined by "…").
        out.push({ quote: `${header} … ${t}`, context: `${header} ${t}`, own: t });
      }
    } else {
      header = null;
      if (!t) flush();
      else para.push(t);
    }
  }
  flush();
  return out;
}
