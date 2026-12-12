/**
 * Background processing of uploaded versions: extract → chunk → index.
 *
 * Runs in-process with a FIFO queue (one document at a time). Versions left
 * in 'processing' by a restart are re-queued on boot, because the uploaded
 * file is already on disk.
 *
 * Replacement rule: when a version becomes ready AND is still its document's
 * current version, every older version of that document (file, chunks, index
 * rows, metadata) is deleted in the same transaction that publishes the new
 * chunks. Older versions were already unsearchable from the moment the new
 * upload was accepted (see retrieval.ts); this step removes them physically.
 */
import { logEvent, secondsSince } from "./log.ts";
import fs from "node:fs/promises";
import path from "node:path";
import { chunkExtraction } from "./chunking.ts";
import { type DB, checkpoint, deleteVersionData, now } from "./db.ts";
import { ExtractionError, detectKind, extract } from "./extract/index.ts";

interface VersionRow {
  id: string;
  document_id: string;
  user_id: string;
  original_filename: string;
  storage_path: string;
  status: string;
}

export class IngestQueue {
  private queue: string[] = [];
  private running = false;
  private idleWaiters: (() => void)[] = [];

  constructor(
    private readonly db: DB,
    private readonly dataDir: string,
  ) {}

  /** Re-queue anything interrupted by a restart. */
  resume(): void {
    const rows = this.db
      .prepare<[], { id: string }>("SELECT id FROM document_versions WHERE status = 'processing' ORDER BY created_at")
      .all();
    for (const r of rows) this.enqueue(r.id);
  }

  enqueue(versionId: string): void {
    this.queue.push(versionId);
    void this.drain();
  }

  /** Resolves when the queue is empty (used by tests and graceful shutdown). */
  onIdle(): Promise<void> {
    if (!this.running && this.queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length) {
        const id = this.queue.shift()!;
        try {
          await this.process(id);
        } catch (err) {
          logEvent("ingest", { version: id.slice(0, 8), status: "failed", reason: "unexpected", error: err instanceof Error ? err.name : "unknown" });
          this.fail(id, "Processing failed unexpectedly. Please try uploading the file again.");
        }
      }
    } finally {
      this.running = false;
      for (const w of this.idleWaiters.splice(0)) w();
    }
  }

  private async process(versionId: string): Promise<void> {
    const started = Date.now();
    const version = this.db
      .prepare<[string], VersionRow>(
        "SELECT id, document_id, user_id, original_filename, storage_path, status FROM document_versions WHERE id = ?",
      )
      .get(versionId);
    if (!version || version.status !== "processing") return; // deleted or already handled

    let extraction;
    let chunks;
    try {
      const data = new Uint8Array(await fs.readFile(path.join(this.dataDir, version.storage_path)));
      const { kind } = detectKind(version.original_filename, data);
      extraction = await extract(kind, data);
      chunks = chunkExtraction(extraction);
      if (chunks.length === 0) throw new ExtractionError("No readable text was found in this file.");
    } catch (err) {
      if (err instanceof ExtractionError) {
        this.fail(versionId, err.message);
        logEvent("ingest", { doc: version.document_id.slice(0, 8), version: versionId.slice(0, 8), status: "failed", reason: "extraction", time: secondsSince(started) });
        return;
      }
      throw err;
    }

    const title = this.db
      .prepare<[string], { title: string }>("SELECT title FROM documents WHERE id = ?")
      .get(version.document_id)?.title;

    const filesToDelete: string[] = [];
    const publish = this.db.transaction(() => {
      // Re-check inside the transaction: the user may have deleted the
      // document, or uploaded a newer replacement, while we were extracting.
      const still = this.db
        .prepare<[string], { status: string }>("SELECT status FROM document_versions WHERE id = ?")
        .get(versionId);
      if (!still || still.status !== "processing") return false;

      const insertChunk = this.db.prepare(
        `INSERT INTO chunks (version_id, document_id, user_id, ordinal, page_start, page_end, section, text, has_table, instruction_like)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insertFts = this.db.prepare(
        "INSERT INTO chunks_fts (text, chunk_id, user_id, version_id) VALUES (?, ?, ?, ?)",
      );
      chunks.forEach((c, i) => {
        const info = insertChunk.run(
          versionId,
          version.document_id,
          version.user_id,
          i,
          c.pageStart,
          c.pageEnd,
          c.section,
          c.text,
          c.hasTable ? 1 : 0,
          c.instructionLike ? 1 : 0,
        );
        // Index the document title and section alongside the text so questions
        // that name them still match ("what does the HR policy say about…").
        const indexed = [title, c.section, c.text].filter(Boolean).join("\n");
        insertFts.run(indexed, Number(info.lastInsertRowid), version.user_id, versionId);
      });

      this.db
        .prepare(
          "UPDATE document_versions SET status = 'ready', page_count = ?, warnings = ?, processed_at = ?, error = NULL WHERE id = ?",
        )
        .run(extraction.pageCount, JSON.stringify(extraction.warnings), now(), versionId);

      const doc = this.db
        .prepare<[string], { current_version_id: string | null }>("SELECT current_version_id FROM documents WHERE id = ?")
        .get(version.document_id);
      if (doc?.current_version_id === versionId) {
        // This version is live: remove every older version for good.
        const older = this.db
          .prepare<[string, string], { id: string; storage_path: string }>(
            "SELECT id, storage_path FROM document_versions WHERE document_id = ? AND id != ?",
          )
          .all(version.document_id, versionId);
        for (const o of older) {
          deleteVersionData(this.db, version.user_id, o.id);
          filesToDelete.push(o.storage_path);
        }
      }
      this.db.prepare("UPDATE documents SET updated_at = ? WHERE id = ?").run(now(), version.document_id);
      return true;
    });

    const published = publish();
    logEvent("ingest", {
      doc: version.document_id.slice(0, 8),
      version: versionId.slice(0, 8),
      status: published ? "ready" : "discarded",
      pages: extraction.pageCount,
      passages: chunks.length,
      warnings: extraction.warnings.length,
      time: secondsSince(started),
    });
    if (!published) return;
    await removeFiles(this.dataDir, filesToDelete);
    if (filesToDelete.length) checkpoint(this.db);
  }

  private fail(versionId: string, message: string): void {
    this.db
      .prepare("UPDATE document_versions SET status = 'failed', error = ?, processed_at = ? WHERE id = ? AND status = 'processing'")
      .run(message, now(), versionId);
  }
}

export async function removeFiles(dataDir: string, relPaths: string[]): Promise<void> {
  for (const rel of relPaths) {
    await fs.rm(path.join(dataDir, rel), { force: true });
  }
}
