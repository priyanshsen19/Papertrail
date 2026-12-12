import type { Config } from "../config.ts";
import { AnthropicModel } from "./anthropic.ts";
import { ExtractiveModel } from "./extractive.ts";
import { GeminiModel } from "./gemini.ts";
import { KeyPool } from "./pool.ts";
import { MODEL_TIMEOUTS } from "./timeouts.ts";
import type { AnswerModel } from "./types.ts";

/** Pick the answer model from configuration. Keys never leave the server. */
export function selectModel(config: Config): { model: AnswerModel; label: string } {
  if (config.provider === "gemini" && config.geminiApiKeys.length > 0) {
    const keys = config.geminiApiKeys;
    const models = keys.map(
      (key, i) =>
        new GeminiModel(
          key,
          config.geminiModel,
          config.geminiQueryModel,
          undefined,
          MODEL_TIMEOUTS,
          config.geminiThinkingLevel,
          keys.length > 1 ? `${i + 1}/${keys.length}` : undefined,
        ),
    );
    const base = `Gemini (${config.geminiModel}, thinking ${config.geminiThinkingLevel?.toLowerCase() ?? "default"}`;
    return keys.length === 1
      ? { model: models[0]!, label: `${base})` }
      : { model: new KeyPool(models), label: `${base}, ${keys.length} keys with failover)` };
  }
  if (config.provider === "anthropic" && config.anthropicApiKey) {
    return {
      model: new AnthropicModel(config.anthropicApiKey, config.answerModel, config.queryModel),
      label: `Claude (${config.answerModel})`,
    };
  }
  return { model: new ExtractiveModel(), label: "extractive (no API key set)" };
}
