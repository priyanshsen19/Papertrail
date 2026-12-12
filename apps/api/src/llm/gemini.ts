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
  /** Set once the model rejects a thinking level, so we stop sending one. */
  private thinkingUnsupported = false;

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
  ) {
    // The SDK's default (5 attempts, waits up to 60 s) can retry a rate limit
    // for minutes. Keep retries short; withTimeout bounds the total anyway.
    this.client =
      client ??
      (new GoogleGenAI({ apiKey, httpOptions: { retryOptions: { attempts: 3, maxDelay: 4 } } }) as unknown as GeminiClient);
  }

  async rewriteQuery(question: string, previousQuestions: string[]): Promise<QueryRewrite> {
    const out = await this.generate(this.queryModel, REWRITE_SYSTEM_PROMPT, buildRewriteUserMessage(question, previousQuestions), REWRITE_JSON_SCHEMA, RewriteSchema, 2000, this.timeouts.rewriteMs);
    return { query: out.query, keywords: out.keywords.slice(0, 10) };
  }

  async answer(question: string, sources: PromptSource[]): Promise<ModelAnswer> {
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
    const call = (withThinking: boolean) =>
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
            ...(withThinking && this.thinkingLevel ? { thinkingConfig: { thinkingLevel: this.thinkingLevel } } : {}),
          },
        }),
      );
    let res;
    try {
      try {
        res = await call(!this.thinkingUnsupported);
      } catch (err) {
        // Not every model accepts a thinking level; retry once without and remember.
        if (!this.thinkingUnsupported && this.thinkingLevel && err instanceof ApiError && err.status === 400 && /thinking/i.test(err.message)) {
          this.thinkingUnsupported = true;
          console.warn(`[llm] ${model} rejected thinkingLevel ${this.thinkingLevel}; continuing without it`);
          res = await call(false);
        } else {
          throw err;
        }
      }
    } catch (err) {
      const e = toModelError(err);
      logCall(phase, model, started, `failed (${e.status})`);
      throw e;
    }
    logCall(phase, model, started, res.candidates?.[0]?.finishReason ?? "no finish reason");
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

// Timing only: never the question, document text or key (CLAUDE.md rule 7).
function logCall(phase: string, model: string, started: number, outcome: string) {
  console.log(`[llm] gemini ${phase} ${model}: ${((Date.now() - started) / 1000).toFixed(1)}s, ${outcome}`);
}

function toModelError(err: unknown): ModelError {
  if (err instanceof ModelError) return err;
  if (err instanceof ApiError) {
    if (err.status === 400 && /api key/i.test(err.message)) {
      return new ModelError("The answer service rejected the server's API key. Check GEMINI_API_KEY in .env.", 503);
    }
    if (err.status === 401 || err.status === 403) {
      return new ModelError("The answer service rejected the server's API key. Check GEMINI_API_KEY in .env.", 503);
    }
    if (err.status === 404) return new ModelError("The configured model isn't available. Check GEMINI_MODEL in .env.", 503);
    if (err.status === 429) return new ModelError("The answer service is rate-limited right now. Wait a moment and try again.", 503);
    return new ModelError("The answer service returned an error. Please try again.", 502);
  }
  if (err instanceof TypeError) {
    return new ModelError("Couldn't reach the answer service. Check the server's network connection and try again.", 503);
  }
  console.error("[llm] unexpected error", err instanceof Error ? err.message : err);
  return new ModelError("Something went wrong while writing the answer. Please try again.", 502);
}
