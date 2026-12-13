import type { Config, LlmProvider } from "../config.ts";
import { AnthropicModel } from "./anthropic.ts";
import { type ChainEntry, ProviderChain } from "./chain.ts";
import { ExtractiveModel } from "./extractive.ts";
import { GeminiModel } from "./gemini.ts";
import { GroqModel } from "./groq.ts";
import { KeyPool } from "./pool.ts";
import { FALLBACK_TIMEOUTS, MODEL_TIMEOUTS } from "./timeouts.ts";
import type { AnswerModel } from "./types.ts";

/** `fallback`: this provider is asked only after an earlier one failed (shorter time limits). */
function build(config: Config, provider: LlmProvider, fallback: boolean): { model: AnswerModel; label: string } {
  if (provider === "groq") {
    return {
      model: new GroqModel(config.groqApiKey!, config.groqModel, config.groqReasoningEffort),
      label: `Groq (${config.groqModel}, reasoning ${config.groqReasoningEffort ?? "default"})`,
    };
  }
  if (provider === "gemini") {
    const keys = config.geminiApiKeys;
    const models = keys.map(
      (key, i) =>
        new GeminiModel(
          key,
          config.geminiModel,
          config.geminiQueryModel,
          undefined,
          fallback ? FALLBACK_TIMEOUTS : MODEL_TIMEOUTS,
          config.geminiThinkingLevel,
          keys.length > 1 ? `${i + 1}/${keys.length}` : undefined,
        ),
    );
    const limit = fallback ? `, ${FALLBACK_TIMEOUTS.answerMs / 1000} s limit as fallback` : "";
    const base = `Gemini (${config.geminiModel}, thinking ${config.geminiThinkingLevel?.toLowerCase() ?? "default"}${limit}`;
    return keys.length === 1
      ? { model: models[0]!, label: `${base})` }
      : { model: new KeyPool(models), label: `${base}, ${keys.length} keys with failover)` };
  }
  return {
    model: new AnthropicModel(config.anthropicApiKey!, config.answerModel, config.queryModel),
    label: `Claude (${config.answerModel})`,
  };
}

/** Pick the answer model from configuration. Keys never leave the server. */
export function selectModel(config: Config): { model: AnswerModel; label: string } {
  const built = config.providers.map((p, i) => ({ name: p, ...build(config, p, i > 0) }));
  if (built.length === 0) return { model: new ExtractiveModel(), label: "extractive (no API key set)" };
  if (built.length === 1) return built[0]!;
  const entries: ChainEntry[] = built.map((b) => ({ name: b.name, model: b.model }));
  return { model: new ProviderChain(entries), label: built.map((b) => b.label).join(" → then ") };
}
