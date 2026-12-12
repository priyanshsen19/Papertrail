/**
 * Groq (OpenAI-compatible chat completions), default model openai/gpt-oss-120b.
 *
 * Why it's here: measured on the same kind of request, Groq answered in 1–4 s
 * while Gemini's free tier queued for 25–76 s and often returned 503 "high
 * load". So Groq goes first and Gemini is the fallback (llm/chain.ts).
 *
 * Same contract as every provider: the trusted rules in the system message,
 * document text only in the user message (prompt.ts), the same output schema
 * (schemas.ts), validated with zod, then verified like any answer. Plain
 * fetch, no SDK; the key is sent only to api.groq.com and never logged.
 */
import { z } from "zod";
import { logEvent, secondsSince } from "../log.ts";
import {
  ANSWER_SYSTEM_PROMPT,
  REWRITE_SYSTEM_PROMPT,
  buildAnswerUserMessage,
  buildRewriteUserMessage,
} from "./prompt.ts";
import { AnswerSchema, RewriteSchema } from "./schemas.ts";
import { type ModelTimeouts, withTimeout } from "./timeouts.ts";
import { type AnswerModel, type ModelAnswer, ModelError, type PromptSource, type QueryRewrite } from "./types.ts";

export const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";

/**
 * Shorter than Gemini's budgets: Groq normally answers in seconds, and when it
 * doesn't, Gemini still needs its own budget before the proxies give up
 * (6 + 12 s and 20 + 48 s stay under a tunnel's 100 s; see timeouts.ts).
 */
export const GROQ_TIMEOUTS: ModelTimeouts = { rewriteMs: 6_000, answerMs: 20_000 };

export type ReasoningEffort = "low" | "medium" | "high";

function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest;
}
const ANSWER_JSON_SCHEMA = jsonSchema(AnswerSchema);
const REWRITE_JSON_SCHEMA = jsonSchema(RewriteSchema);

interface CompletionBody {
  choices?: { message?: { content?: string | null }; finish_reason?: string }[];
  error?: { message?: string; code?: string; type?: string };
}

export class GroqModel implements AnswerModel {
  readonly mode = "llm" as const;
  /** Set if Groq refuses strict JSON-schema output for this model: JSON mode is used instead. */
  private schemaRejected = false;

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    /**
     * gpt-oss reasons before answering, and that reasoning is billed against
     * the same token budget as the answer. "low" keeps it short: quoting
     * passages back gains little from long deliberation.
     */
    private readonly reasoningEffort: ReasoningEffort | null = "low",
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeouts: ModelTimeouts = GROQ_TIMEOUTS,
  ) {}

  async rewriteQuery(question: string, previousQuestions: string[]): Promise<QueryRewrite> {
    const out = await this.generate("rewrite", REWRITE_SYSTEM_PROMPT, buildRewriteUserMessage(question, previousQuestions), REWRITE_JSON_SCHEMA, RewriteSchema, 1_000, this.timeouts.rewriteMs);
    return { query: out.query, keywords: out.keywords.slice(0, 10) };
  }

  async answer(question: string, sources: PromptSource[]): Promise<ModelAnswer> {
    return this.generate("answer", ANSWER_SYSTEM_PROMPT, buildAnswerUserMessage(question, sources), ANSWER_JSON_SCHEMA, AnswerSchema, 4_096, this.timeouts.answerMs);
  }

  private async generate<T extends z.ZodType>(
    phase: "rewrite" | "answer",
    system: string,
    user: string,
    schema: Record<string, unknown>,
    validator: T,
    maxTokens: number,
    timeoutMs: number,
  ): Promise<z.infer<T>> {
    const started = Date.now();
    const fail = (e: ModelError, reason: string): never => {
      logEvent("llm", { provider: "groq", model: this.model, phase, time: secondsSince(started), outcome: e.status === 504 ? "timeout" : `error-${e.status}`, reason });
      throw e;
    };

    let body: CompletionBody | null = null;
    for (const strict of this.schemaRejected ? [false] : [true, false]) {
      const request = {
        model: this.model,
        messages: [
          // JSON mode has no schema parameter, so the (trusted) schema goes in the instructions.
          { role: "system", content: strict ? system : `${system}\n\nRespond with only a JSON object matching this JSON schema:\n${JSON.stringify(schema)}` },
          { role: "user", content: user },
        ],
        temperature: 0,
        max_completion_tokens: maxTokens,
        response_format: strict
          ? { type: "json_schema", json_schema: { name: phase, schema, strict: true } }
          : { type: "json_object" },
        ...(this.reasoningEffort ? { reasoning_effort: this.reasoningEffort } : {}),
      };
      let res: Response;
      try {
        res = await withTimeout(timeoutMs - (Date.now() - started), async (signal) => {
          const callStarted = Date.now();
          try {
            const r = await this.fetchImpl(GROQ_URL, {
              method: "POST",
              headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
              body: JSON.stringify(request),
              signal,
            });
            logEvent("llm-http", { provider: "groq", model: this.model, status: r.status, time: secondsSince(callStarted) });
            return r;
          } catch (err) {
            const aborted = err instanceof Error && err.name === "AbortError";
            logEvent("llm-http", { provider: "groq", model: this.model, status: aborted ? "aborted" : "network-error", time: secondsSince(callStarted) });
            throw err;
          }
        });
        body = (await res.json().catch(() => null)) as CompletionBody | null;
      } catch (err) {
        if (err instanceof ModelError) return fail(err, "time-limit");
        return fail(new ModelError("Couldn't reach the answer service. Check the server's network connection and try again.", 503), "network");
      }

      if (res.ok) break;
      const message = body?.error?.message ?? "";
      // Not every model supports strict schemas: fall back to JSON mode once, and remember.
      if (strict && res.status === 400 && /response_format|json_schema|structured/i.test(message) && !/json_validate_failed/i.test(body?.error?.code ?? "")) {
        this.schemaRejected = true;
        logEvent("llm-warning", { provider: "groq", model: this.model, phase, issue: "json-schema-rejected" });
        continue;
      }
      return fail(toModelError(res.status, body), `http-${res.status}`);
    }

    const choice = body?.choices?.[0];
    if (!choice) return fail(new ModelError("The answer service returned an error. Please try again."), "no-choice");
    const finish = choice.finish_reason;
    if (finish === "length") return fail(new ModelError("The model's answer was incomplete. Try a narrower question."), "length");
    if (finish === "content_filter") return fail(new ModelError("The model declined to answer this question.", 422), "content-filter");

    let parsed: unknown;
    try {
      parsed = JSON.parse(choice.message?.content ?? "");
    } catch {
      return fail(new ModelError("The model returned an answer in an unexpected format. Please try again."), "bad-json");
    }
    const result = validator.safeParse(parsed);
    if (!result.success) return fail(new ModelError("The model returned an answer in an unexpected format. Please try again."), "bad-shape");
    logEvent("llm", { provider: "groq", model: this.model, phase, time: secondsSince(started), outcome: "ok", finish, schema: this.schemaRejected ? "json-mode" : "strict" });
    return result.data;
  }
}

/** HTTP failure → a message the user can act on. The provider's own message is never shown or logged. */
function toModelError(status: number, body: CompletionBody | null): ModelError {
  if (status === 401 || status === 403) {
    return new ModelError("The answer service rejected the server's API key. Check GROQ_API_KEY in .env.", 503, true);
  }
  if (status === 404) return new ModelError("The configured model isn't available. Check GROQ_MODEL in .env.", 503);
  if (status === 429) return new ModelError("The answer service is rate-limited right now. Wait a moment and try again.", 503, true);
  // Groq's free tier refuses a request bigger than the per-minute token allowance outright.
  if (status === 413) return new ModelError("This question needs more text than the answer service allows at once. Try a narrower question.", 503, true);
  if (status === 400 && /json_validate_failed/i.test(body?.error?.code ?? "")) {
    return new ModelError("The model returned an answer in an unexpected format. Please try again.");
  }
  if (status >= 500) return new ModelError("The answer service is overloaded right now. Please try again.", 503);
  return new ModelError("The answer service returned an error. Please try again.", 502);
}
