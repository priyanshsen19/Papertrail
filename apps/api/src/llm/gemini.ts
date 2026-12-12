/**
 * Gemini via Google's official SDK (@google/genai), behind the same
 * AnswerModel boundary as Claude. Same prompts, same JSON shape; the server
 * still verifies every citation, so provider choice doesn't change what can
 * reach the user.
 */
import { ApiError, GoogleGenAI } from "@google/genai";
import { z } from "zod";
import {
  ANSWER_SYSTEM_PROMPT,
  REWRITE_SYSTEM_PROMPT,
  buildAnswerUserMessage,
  buildRewriteUserMessage,
} from "./prompt.ts";
import { AnswerSchema, RewriteSchema } from "./schemas.ts";
import { logEvent, secondsSince } from "../log.ts";
import { MODEL_TIMEOUTS, type ModelTimeouts, withTimeout } from "./timeouts.ts";
import { type AnswerModel, type ModelAnswer, ModelError, type PromptSource, type QueryRewrite } from "./types.ts";

/** The subset of the SDK client we use; lets tests substitute a fake. */
export interface GeminiClient {
  models: {
    generateContent(params: {
      model: string;
      contents: string;
      config: Record<string, unknown> & { abortSignal?: AbortSignal };
    }): Promise<{ text?: string; candidates?: { finishReason?: string }[]; promptFeedback?: { blockReason?: string } }>;
  };
}

function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest;
}
const ANSWER_JSON_SCHEMA = jsonSchema(AnswerSchema);
const REWRITE_JSON_SCHEMA = jsonSchema(RewriteSchema);

export type ThinkingLevel = "MINIMAL" | "LOW" | "MEDIUM" | "HIGH";

export class GeminiModel implements AnswerModel {
  readonly mode = "llm" as const;
  private client: GeminiClient;
  /** Thinking levels this model rejected; not sent again. */
  private rejectedLevels = new Set<ThinkingLevel>();
  private rateLimitedUntil = 0;
  /** Google said the daily quota is used up: until then, calls fail at once instead of waiting to be refused. */
  private dailyLimit: { until: number; error: ModelError } | null = null;

  constructor(
    apiKey: string,
    private readonly answerModel: string,
    private readonly queryModel: string,
    client?: GeminiClient,
    private readonly timeouts: ModelTimeouts = MODEL_TIMEOUTS,
    /**
     * Gemini 3 models think before answering, by default at length; for
     * quoting passages back that mostly adds latency. null sends nothing.
     */
    private readonly thinkingLevel: ThinkingLevel | null = "LOW",
    /** Which key of a pool this is ("2/3"), for log lines; never the key itself. */
    private readonly keyLabel?: string,
  ) {
    // The SDK's default (5 attempts, waits up to 60 s) can retry a rate limit
    // for minutes. Keep retries short; withTimeout bounds the total anyway.
    this.client =
      client ??
      (new GoogleGenAI({ apiKey, httpOptions: { retryOptions: { attempts: 3, maxDelay: 4 }, fetch: loggedFetch } }) as unknown as GeminiClient);
  }

  /** Throws the daily-limit error without calling Google while that limit is known to be used up. */
  private checkDailyLimit(model: string, phase: string): void {
    if (!this.dailyLimit) return;
    if (Date.now() >= this.dailyLimit.until) {
      this.dailyLimit = null;
      return;
    }
    logEvent("llm", { provider: "gemini", key: this.keyLabel, model, phase, time: "0.0s", outcome: "skipped", reason: "daily-limit" });
    throw this.dailyLimit.error;
  }

  async rewriteQuery(question: string, previousQuestions: string[]): Promise<QueryRewrite> {
    this.checkDailyLimit(this.queryModel, "rewrite");
    // Rate-limited recently: the rewrite is optional (retrieval falls back to the
    // raw question), so leave the remaining quota for the answer itself.
    if (Date.now() < this.rateLimitedUntil) {
      logEvent("llm", { provider: "gemini", key: this.keyLabel, model: this.queryModel, phase: "rewrite", time: "0.0s", outcome: "skipped", reason: "rate-limited" });
      throw new ModelError("The answer service is rate-limited right now. Wait a moment and try again.", 503, true);
    }
    const out = await this.generate(this.queryModel, REWRITE_SYSTEM_PROMPT, buildRewriteUserMessage(question, previousQuestions), REWRITE_JSON_SCHEMA, RewriteSchema, 2000, this.timeouts.rewriteMs);
    return { query: out.query, keywords: out.keywords.slice(0, 10) };
  }

  async answer(question: string, sources: PromptSource[]): Promise<ModelAnswer> {
    this.checkDailyLimit(this.answerModel, "answer");
    return this.generate(this.answerModel, ANSWER_SYSTEM_PROMPT, buildAnswerUserMessage(question, sources), ANSWER_JSON_SCHEMA, AnswerSchema, 16000, this.timeouts.answerMs);
  }

  private async generate<T extends z.ZodType>(
    model: string,
    system: string,
    user: string,
    responseJsonSchema: Record<string, unknown>,
    schema: T,
    maxOutputTokens: number,
    timeoutMs: number,
  ): Promise<z.infer<T>> {
    const started = Date.now();
    const phase = schema === (RewriteSchema as z.ZodType) ? "rewrite" : "answer";
    // The rewrite only returns a few search terms: it needs no deliberation.
    // Each phase tries its preferred levels, then no setting at all.
    const preferred: ThinkingLevel[] = !this.thinkingLevel ? [] : phase === "rewrite" ? ["MINIMAL", "LOW"] : [this.thinkingLevel];
    const levels: (ThinkingLevel | null)[] = [...preferred.filter((l) => !this.rejectedLevels.has(l)), null];
    const call = (level: ThinkingLevel | null) =>
      withTimeout(timeoutMs - (Date.now() - started), (abortSignal) =>
        this.client.models.generateContent({
          model,
          contents: user,
          config: {
            systemInstruction: system,
            responseMimeType: "application/json",
            responseJsonSchema,
            maxOutputTokens,
            abortSignal,
            ...(level ? { thinkingConfig: { thinkingLevel: level } } : {}),
          },
        }),
      );
    let res: Awaited<ReturnType<GeminiClient["models"]["generateContent"]>> | undefined;
    let used: ThinkingLevel | null = null;
    try {
      for (const level of levels) {
        try {
          res = await call(level);
          used = level;
          break;
        } catch (err) {
          // Not every model accepts every thinking level: drop that one and try the next.
          if (level && err instanceof ApiError && err.status === 400 && /thinking/i.test(err.message)) {
            this.rejectedLevels.add(level);
            logEvent("llm-warning", { provider: "gemini", key: this.keyLabel, model, phase, issue: "thinking-level-rejected", level });
            continue;
          }
          throw err;
        }
      }
    } catch (err) {
      const e = toModelError(err);
      const quota: { quota?: string; retry?: string } = err instanceof ApiError && err.status === 429 ? quotaInfo(err.message) : {};
      if (err instanceof ApiError && err.status === 429) {
        this.rateLimitedUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
        // Daily quotas are per model; the rewrite and answer may use different ones,
        // so only a used-up answer model's quota stops both calls.
        if (quota.quota === "per-day" && quota.retry && model === this.answerModel) {
          const seconds = Math.min(parseInt(quota.retry, 10), 24 * 3600);
          this.dailyLimit = { until: Date.now() + seconds * 1000, error: e };
        }
      }
      logEvent("llm", { provider: "gemini", key: this.keyLabel, model, phase, time: secondsSince(started), outcome: e.status === 504 ? "timeout" : `error-${e.status}`, reason: errorKind(err), ...quota });
      throw e;
    }
    if (!res) throw new ModelError("The answer service returned an error. Please try again.");
    logEvent("llm", {
      provider: "gemini",
      key: this.keyLabel,
      model,
      phase,
      time: secondsSince(started),
      outcome: "ok",
      finish: res.candidates?.[0]?.finishReason,
      thinking: used ? used.toLowerCase() : "default",
    });
    if (res.promptFeedback?.blockReason) {
      throw new ModelError("The model declined to answer this question.", 422);
    }
    const finish = res.candidates?.[0]?.finishReason;
    if (finish === "MAX_TOKENS") throw new ModelError("The model's answer was incomplete. Try a narrower question.");
    if (finish && finish !== "STOP") throw new ModelError("The model declined to answer this question.", 422);

    let parsed: unknown;
    try {
      parsed = JSON.parse(res.text ?? "");
    } catch {
      throw new ModelError("The model returned an answer in an unexpected format. Please try again.");
    }
    const result = schema.safeParse(parsed);
    if (!result.success) throw new ModelError("The model returned an answer in an unexpected format. Please try again.");
    return result.data;
  }
}

/** A short, content-free label for a failure: HTTP status class or error type, never the message. */
/**
 * The SDK retries rate limits and overload errors on its own, invisibly: a
 * call that "timed out" may really have been three refused attempts. This
 * wraps fetch to log every HTTP attempt: model, status and time until the
 * response headers (for generateContent, roughly when generation finished).
 * The URL, headers and bodies are never logged.
 */
export const loggedFetch: typeof fetch = async (input, init) => {
  const started = Date.now();
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const model = /\/models\/([\w.-]+):/.exec(url)?.[1] ?? "-";
  try {
    const res = await fetch(input, init);
    logEvent("llm-http", { provider: "gemini", model, status: res.status, time: secondsSince(started) });
    return res;
  } catch (err) {
    const aborted = err instanceof Error && err.name === "AbortError";
    logEvent("llm-http", { provider: "gemini", model, status: aborted ? "aborted" : "network-error", time: secondsSince(started) });
    throw err;
  }
};

/** After a 429, how long the optional rewrite call is skipped. */
export const RATE_LIMIT_COOLDOWN_MS = 60_000;

/**
 * Which Gemini quota ran out, from the 429 body: per-minute limits pass in a
 * minute, per-day ones don't. Only Google's quota names and the suggested
 * delay are read from the message; nothing else of it is logged.
 */
export function quotaInfo(message: string): { quota?: string; retry?: string } {
  const out: { quota?: string; retry?: string } = {};
  const id = /PerDay|PerMinute|PerHour/.exec(message)?.[0];
  if (id) out.quota = id === "PerDay" ? "per-day" : id === "PerHour" ? "per-hour" : "per-minute";
  else if (/free.?tier/i.test(message)) out.quota = "free-tier";
  const retry = /retry(?:Delay)?[^0-9]{0,12}([0-9]+(?:\.[0-9]+)?)s/i.exec(message)?.[1];
  if (retry) out.retry = `${Math.round(Number(retry))}s`;
  return out;
}

function errorKind(err: unknown): string {
  if (err instanceof ApiError) return `http-${err.status}`;
  if (err instanceof ModelError) return err.status === 504 ? "time-limit" : `model-${err.status}`;
  return err instanceof Error ? err.name : "unknown";
}

function toModelError(err: unknown): ModelError {
  if (err instanceof ModelError) return err;
  if (err instanceof ApiError) {
    if (err.status === 400 && /api key/i.test(err.message)) {
      return new ModelError("The answer service rejected the server's API key. Check GEMINI_API_KEY in .env.", 503, true);
    }
    if (err.status === 401 || err.status === 403) {
      return new ModelError("The answer service rejected the server's API key. Check GEMINI_API_KEY in .env.", 503, true);
    }
    if (err.status === 404) return new ModelError("The configured model isn't available. Check GEMINI_MODEL in .env.", 503);
    if (err.status === 429) {
      const { quota, retry } = quotaInfo(err.message);
      if (quota === "per-day") {
        const hours = retry ? Math.max(1, Math.round(parseInt(retry, 10) / 3600)) : null;
        return new ModelError(
          `The answer service's daily limit for this app has been used up${hours ? `; it resets in about ${hours} hour${hours === 1 ? "" : "s"}` : " for today"}.`,
          503,
          true,
        );
      }
      return new ModelError("The answer service is rate-limited right now. Wait a moment and try again.", 503, true);
    }
    return new ModelError("The answer service returned an error. Please try again.", 502);
  }
  if (err instanceof TypeError) {
    return new ModelError("Couldn't reach the answer service. Check the server's network connection and try again.", 503);
  }
  logEvent("llm-error", { provider: "gemini", kind: errorKind(err) });
  return new ModelError("Something went wrong while writing the answer. Please try again.", 502);
}
