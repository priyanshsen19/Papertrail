import { logEvent } from "./log.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDatabase } from "./db.ts";
import { IngestQueue } from "./ingest.ts";
import { selectModel } from "./llm/select.ts";

const config = loadConfig();
const db = openDatabase(config.dataDir);
const queue = new IngestQueue(db, config.dataDir);
const { model, label } = selectModel(config);

queue.resume();
const app = createApp({ db, config, queue, model });
const server = app.listen(config.port, "127.0.0.1", () => {
  logEvent("ready", { url: `http://127.0.0.1:${config.port}`, data: config.dataDir });
  logEvent("answers", {
    by: model.mode === "llm" ? label : "extractive (no GEMINI_API_KEY or ANTHROPIC_API_KEY set): verbatim passages only",
    verified: true,
  });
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
