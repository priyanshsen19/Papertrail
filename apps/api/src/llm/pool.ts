/**
 * Several API keys behind one AnswerModel, for failover.
 *
 * Keys are tried in the order configured. When a key fails for a reason that
 * belongs to the key (rate-limited, daily quota used up, key rejected:
 * ModelError.keyProblem), the same call is retried with the next key, and the
 * failed key goes to the back of the line for a while. Any other failure
 * (time limit, overload, a declined or malformed answer) is returned as is:
 * another key wouldn't change it, and trying would only make the user wait.
 *
 * Providers count quota per project, not per key: keys from one Google Cloud
 * project share a single quota, so only keys from different projects help.
 * Logs name keys by position ("2/3"), never by value.
 */
import { logEvent } from "../log.ts";
import { type AnswerModel, ModelError, type ModelAnswer, type PromptSource, type QueryRewrite } from "./types.ts";

/** How long a key that failed is tried last. */
export const KEY_COOLDOWN_MS = 60_000;

export class KeyPool implements AnswerModel {
  readonly mode = "llm" as const;
  private coolingUntil: number[];

  constructor(private readonly models: AnswerModel[]) {
    if (models.length === 0) throw new Error("KeyPool needs at least one model");
    this.coolingUntil = models.map(() => 0);
  }

  get size(): number {
    return this.models.length;
  }

  rewriteQuery(question: string, previousQuestions: string[]): Promise<QueryRewrite> {
    return this.run("rewrite", (m) => m.rewriteQuery(question, previousQuestions));
  }

  answer(question: string, sources: PromptSource[]): Promise<ModelAnswer> {
    return this.run("answer", (m) => m.answer(question, sources));
  }

  /** Keys not cooling down first (in configured order), then the rest, soonest available first. */
  private order(): number[] {
    const now = Date.now();
    const idx = this.models.map((_, i) => i);
    const ready = idx.filter((i) => this.coolingUntil[i]! <= now);
    const cooling = idx.filter((i) => this.coolingUntil[i]! > now).sort((a, b) => this.coolingUntil[a]! - this.coolingUntil[b]!);
    return [...ready, ...cooling];
  }

  private async run<T>(phase: string, call: (m: AnswerModel) => Promise<T>): Promise<T> {
    let lastError: unknown;
    const order = this.order();
    for (const [n, i] of order.entries()) {
      try {
        return await call(this.models[i]!);
      } catch (err) {
        if (!(err instanceof ModelError) || !err.keyProblem) throw err;
        this.coolingUntil[i] = Date.now() + KEY_COOLDOWN_MS;
        lastError = err;
        const next = order[n + 1];
        if (next !== undefined) {
          logEvent("llm-failover", { phase, from: `${i + 1}/${this.models.length}`, to: `${next + 1}/${this.models.length}`, status: err.status });
        }
      }
    }
    throw lastError;
  }
}
