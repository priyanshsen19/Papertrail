import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDatabase } from "./db.ts";
import { IngestQueue } from "./ingest.ts";
import { AnthropicModel } from "./llm/anthropic.ts";
import { ExtractiveModel } from "./llm/extractive.ts";
import type { AnswerModel } from "./llm/types.ts";

const config = loadConfig();
const db = openDatabase(config.dataDir);
const queue = new IngestQueue(db, config.dataDir);
const model: AnswerModel = config.anthropicApiKey
  ? new AnthropicModel(config.anthropicApiKey, config.answerModel, config.queryModel)
  : new ExtractiveModel();

queue.resume();
const app = createApp({ db, config, queue, model });
const server = app.listen(config.port, "127.0.0.1", () => {
  console.log(`[api] listening on http://127.0.0.1:${config.port}`);
  console.log(
    model.mode === "llm"
      ? `[api] answers: Claude (${config.answerModel}), verified against retrieved passages`
      : "[api] answers: EXTRACTIVE mode (no ANTHROPIC_API_KEY set) — verbatim passages only",
  );
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
