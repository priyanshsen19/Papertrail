import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    testTimeout: 30_000,
    // Each test file gets its own temp DATA_DIR; run files one at a time so
    // the in-process ingestion queue in one file never races another.
    fileParallelism: false,
  },
});
