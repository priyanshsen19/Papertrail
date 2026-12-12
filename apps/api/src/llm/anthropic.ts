import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import {
  ANSWER_SYSTEM_PROMPT,
  REWRITE_SYSTEM_PROMPT,
  buildAnswerUserMessage,
  buildRewriteUserMessage,
} from "./prompt.ts";
import { AnswerSchema, RewriteSchema } from "./schemas.ts";
import { logEvent } from "../log.ts";
import { MODEL_TIMEOUTS, withTimeout } from "./timeouts.ts";
import { type AnswerModel, type ModelAnswer, ModelError, type PromptSource, type QueryRewrite } from "./types.ts";

/** Claude via the Anthropic SDK, using structured outputs for both calls. */
export class AnthropicModel implements AnswerModel {
  readonly mode = "llm" as const;
  private client: Anthropic;

  constructor(
    apiKey: string,
    private readonly answerModel: string,
    private readonly queryModel: string,
  ) {
    // withTimeout bounds each call, retries included (see timeouts.ts).
    this.client = new Anthropic({ apiKey, maxRetries: 2 });
  }

  async rewriteQuery(question: string, previousQuestions: string[]): Promise<QueryRewrite> {
    const res = await withTimeout(MODEL_TIMEOUTS.rewriteMs, (signal) =>
      this.client.beta.messages.parse(
        {
          model: this.queryModel,
          max_tokens: 2000,
          system: REWRITE_SYSTEM_PROMPT,
          messages: [{ role: "user", content: buildRewriteUserMessage(question, previousQuestions) }],
          output_config: { effort: "low", format: betaZodOutputFormat(RewriteSchema) },
        },
        { signal },
      ),
    );
    if (res.stop_reason === "refusal" || !res.parsed_output) throw new ModelError("Query rewrite unavailable.");
    return { query: res.parsed_output.query, keywords: res.parsed_output.keywords.slice(0, 10) };
  }

  async answer(question: string, sources: PromptSource[]): Promise<ModelAnswer> {
    try {
      const res = await withTimeout(MODEL_TIMEOUTS.answerMs, (signal) =>
        this.client.beta.messages.parse(
          {
            model: this.answerModel,
            max_tokens: 16000,
            system: ANSWER_SYSTEM_PROMPT,
            messages: [{ role: "user", content: buildAnswerUserMessage(question, sources) }],
            output_config: { effort: "medium", format: betaZodOutputFormat(AnswerSchema) },
            // If the model declines on policy grounds, let the API retry on its
            // default fallback model instead of failing the request outright.
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
          },
          { signal },
        ),
      );
      if (res.stop_reason === "refusal") {
        throw new ModelError("The model declined to answer this question.", 422);
      }
      if (res.stop_reason === "max_tokens" || !res.parsed_output) {
        throw new ModelError("The model's answer was incomplete. Try a narrower question.");
      }
      return res.parsed_output;
    } catch (err) {
      throw toModelError(err);
    }
  }
}

function toModelError(err: unknown): ModelError {
  if (err instanceof ModelError) return err;
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new ModelError("The answer service rejected the server's API key. Check ANTHROPIC_API_KEY in .env.", 503);
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new ModelError("The answer service is rate-limited right now. Wait a moment and try again.", 503);
  }
  if (err instanceof Anthropic.NotFoundError) {
    return new ModelError("The configured model isn't available. Check ANTHROPIC_MODEL in .env.", 503);
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new ModelError("Couldn't reach the answer service. Check the server's network connection and try again.", 503);
  }
  if (err instanceof Anthropic.APIError) {
    return new ModelError("The answer service returned an error. Please try again.", 502);
  }
  logEvent("llm-error", { provider: "anthropic", kind: err instanceof Error ? err.name : "unknown" });
  return new ModelError("Something went wrong while writing the answer. Please try again.", 502);
}
