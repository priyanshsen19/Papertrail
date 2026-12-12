/**
 * Several providers, tried in order (LLM_PROVIDER, default groq → gemini →
 * anthropic, whichever have keys): when one can't answer right now, the next
 * one answers the same question. A slow or overloaded provider is then a
 * slower answer, not a failed one.
 *
 * Moves on only when the provider is unavailable (ModelError 5xx: overloaded,
 * timed out, rate-limited, key rejected, request too large). A provider that
 * declined to answer (422) is not overridden by asking another one. A provider
 * that failed is skipped for a minute, so later questions don't wait out the
 * same failure first; the last provider is never skipped.
 */
import { logEvent } from "../log.ts";
import { type AnswerModel, type ModelAnswer, ModelError, type PromptSource, type QueryRewrite } from "./types.ts";

export const PROVIDER_SKIP_MS = 60_000;

export interface ChainEntry {
  name: string;
  model: AnswerModel;
}

export class ProviderChain implements AnswerModel {
  readonly mode = "llm" as const;
  private skipUntil: number[];

  constructor(private readonly entries: ChainEntry[]) {
    if (entries.length === 0) throw new Error("ProviderChain needs at least one provider");
    this.skipUntil = entries.map(() => 0);
  }

  rewriteQuery(question: string, previousQuestions: string[]): Promise<QueryRewrite> {
    return this.run("rewrite", (m) => m.rewriteQuery(question, previousQuestions));
  }

  answer(question: string, sources: PromptSource[]): Promise<ModelAnswer> {
    return this.run("answer", (m) => m.answer(question, sources));
  }

  private async run<T>(phase: string, call: (m: AnswerModel) => Promise<T>): Promise<T> {
    const now = Date.now();
    const usable = this.entries.map((_, i) => i).filter((i) => i === this.entries.length - 1 || this.skipUntil[i]! <= now);
    let last: unknown;
    for (const [n, i] of usable.entries()) {
      try {
        const out = await call(this.entries[i]!.model);
        this.skipUntil[i] = 0;
        return out;
      } catch (err) {
        last = err;
        if (!(err instanceof ModelError) || err.status < 500) throw err;
        this.skipUntil[i] = Date.now() + PROVIDER_SKIP_MS;
        const next = usable[n + 1];
        if (next === undefined) break;
        logEvent("llm-fallback", { phase, from: this.entries[i]!.name, to: this.entries[next]!.name, status: err.status });
      }
    }
    throw last;
  }
}
