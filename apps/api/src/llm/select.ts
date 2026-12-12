import type { Config } from "../config.ts";
import { AnthropicModel } from "./anthropic.ts";
import { ExtractiveModel } from "./extractive.ts";
import { GeminiModel } from "./gemini.ts";
import { MODEL_TIMEOUTS } from "./timeouts.ts";
import type { AnswerModel } from "./types.ts";

/** Pick the answer model from configuration. Keys never leave the server. */
export function selectModel(config: Config): { model: AnswerModel; label: string } {
  if (config.provider === "gemini" && config.geminiApiKey) {
    return {
      model: new GeminiModel(
        config.geminiApiKey,
        config.geminiModel,
        config.geminiQueryModel,
        undefined,
        MODEL_TIMEOUTS,
        config.geminiThinkingLevel,
      ),
      label: `Gemini (${config.geminiModel}, thinking ${config.geminiThinkingLevel?.toLowerCase() ?? "default"})`,
    };
  }
  if (config.provider === "anthropic" && config.anthropicApiKey) {
    return {
      model: new AnthropicModel(config.anthropicApiKey, config.answerModel, config.queryModel),
      label: `Claude (${config.answerModel})`,
    };
  }
  return { model: new ExtractiveModel(), label: "extractive (no API key set)" };
}
