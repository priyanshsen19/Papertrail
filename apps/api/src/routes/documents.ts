import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Router, type Request } from "express";
import multer from "multer";
import type { DeleteAllResponse, DocumentListResponse, DocumentStatus, DocumentSummary } from "@papertrail/shared";
import type { Config } from "../config.ts";
import { type DB, checkpoint, deleteVersionData, now } from "../db.ts";
import { ExtractionError, detectKind } from "../extract/index.ts";
import { HttpError, notFound } from "../http.ts";
import { type IngestQueue, removeFiles } from "../ingest.ts";
import { currentUser, requireAuth } from "./auth.ts";

interface SummaryRow {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  version_id: string;
  version_number: number;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  status: DocumentStatus;
  error: string | null;
  page_count: number | null;
  warnings: string;
  chunk_count: number;
  prev_version_number: number | null;
  prev_filename: string | null;
}

// Every query below filters on d.user_id = ? — isolation is enforced here, on the server.
const SUMMARY_SQL = `
  SELECT d.id, d.title, d.created_at, d.updated_at,
         v.id AS version_id, v.version_number, v.original_filename, v.mime_type, v.size_bytes,
         v.status, v.error, v.page_count, v.warnings,
         (SELECT COUNT(*) FROM chunks c WHERE c.version_id = v.id AND c.user_id = d.user_id) AS chunk_count,
         p.version_number AS prev_version_number, p.original_filename AS prev_filename
  FROM documents d
  JOIN document_versions v ON v.id = d.current_version_id AND v.user_id = d.user_id
  LEFT JOIN document_versions p ON p.id = (
    SELECT id FROM document_versions
    WHERE document_id = d.id AND user_id = d.user_id AND status = 'ready' AND version_number < v.version_number
    ORDER BY version_number DESC LIMIT 1)
  WHERE d.user_id = ?`;

function toSummary(r: SummaryRow): DocumentSummary {
  return {
    id: r.id,
    title: r.title,
    status: r.status,
    version: r.version_number,
    filename: r.original_filename,
    mimeType: r.mime_type,
    sizeBytes: r.size_bytes,
    pageCount: r.page_count,
    chunkCount: r.chunk_count,
    warnings: JSON.parse(r.warnings) as string[],
    error: r.error,
    // Only offered when the newest version failed: that's when restoring makes sense.
    previousVersion:
      r.status === "failed" && r.prev_version_number !== null
        ? { version: r.prev_version_number, filename: r.prev_filename ?? "" }
        : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function cleanFilename(name: string): string {
  const base = path.basename(name.replace(/\\/g, "/"));
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_").trim().slice(0, 200);
  return cleaned || "document";
}

const titleFromFilename = (name: string) => name.replace(/\.[a-z0-9]{1,8}$/i, "").replace(/[_]+/g, " ").trim() || name;

export function documentsRouter(db: DB, config: Config, queue: IngestQueue) {
  const router = Router();
  router.use(requireAuth);

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.maxUploadBytes, files: 1, fields: 5 },
    defParamCharset: "utf8",
  });
  const parseFile = upload.single("file");
  // Reject oversized uploads from the Content-Length header before reading
  // the body, so the client gets a clear 413 immediately instead of a stall.
  const singleFile: typeof parseFile = (req, res, next) => {
    const declared = Number(req.get("content-length") ?? 0);
    if (declared > config.maxUploadBytes + 1024 * 1024) {
      // Drain (discard) the body rather than resetting the connection, so a
      // proxy in front of us can finish sending and relay this 413.
      req.resume();
      next(new HttpError(413, "too_large", `That file is larger than the ${Math.round(config.maxUploadBytes / 1048576)} MB upload limit.`));
      return;
    }
    parseFile(req, res, next);
  };

  const getSummary = (userId: string, docId: string) => {
    const row = db.prepare<[string, string], SummaryRow>(`${SUMMARY_SQL} AND d.id = ?`).get(userId, docId);
    return row ? toSummary(row) : null;
  };

  /** Validate and store an uploaded file as a new version row in 'processing'. */
  async function storeVersion(req: Request, userId: string, documentId: string, versionNumber: number) {
    const file = req.file;
    if (!file || file.size === 0) {
      throw new HttpError(400, "no_file", "Choose a file to upload.");
    }
    const filename = cleanFilename(file.originalname);
    const data = new Uint8Array(file.buffer);
    let mime: string;
    try {
      mime = detectKind(filename, data).mime;
    } catch (err) {
      if (err instanceof ExtractionError) throw new HttpError(415, "unsupported_type", err.message);
      throw err;
    }
    const versionId = crypto.randomUUID();
    const ext = path.extname(filename).toLowerCase().slice(0, 10) || ".bin";
    const rel = path.join("uploads", userId, `${versionId}${ext}`);
    await fs.mkdir(path.join(config.dataDir, "uploads", userId), { recursive: true });
    await fs.writeFile(path.join(config.dataDir, rel), file.buffer);
    return {
      versionId,
      filename,
      mime,
      rel,
      size: file.size,
      sha256: crypto.createHash("sha256").update(file.buffer).digest("hex"),
      versionNumber,
    };
  }

  const insertVersion = db.prepare(
    `INSERT INTO document_versions
       (id, document_id, user_id, version_number, original_filename, mime_type, size_bytes, sha256, storage_path, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'processing', ?)`,
  );

  router.get("/", (req, res) => {
    const user = currentUser(req);
    const rows = db.prepare<[string], SummaryRow>(`${SUMMARY_SQL} ORDER BY d.updated_at DESC`).all(user.id);
    res.json({ documents: rows.map(toSummary) } satisfies DocumentListResponse);
  });

  router.post("/", singleFile, async (req, res) => {
    const user = currentUser(req);
    const v = await storeVersion(req, user.id, "", 1);
    const docId = crypto.randomUUID();
    const ts = now();
    db.transaction(() => {
      db.prepare(
        "INSERT INTO documents (id, user_id, title, current_version_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(docId, user.id, titleFromFilename(v.filename).slice(0, 200), v.versionId, ts, ts);
      insertVersion.run(v.versionId, docId, user.id, 1, v.filename, v.mime, v.size, v.sha256, v.rel, ts);
    })();
    queue.enqueue(v.versionId);
    res.status(202).json({ document: getSummary(user.id, docId) });
  });

  router.get("/:id", (req, res) => {
    const user = currentUser(req);
    const summary = getSummary(user.id, req.params.id);
    if (!summary) throw notFound();
    res.json({ document: summary });
  });

  /**
   * Replace: upload a newer version. From this moment the old version is no
   * longer searchable (retrieval only reads the current version, and only
   * when it is ready). It is deleted once the new one is ready; if the new one
   * fails, the old one is kept (unsearchable) so the user can restore it.
   */
  router.post("/:id/versions", async (req, res) => {
    const user = currentUser(req);
    const docId = req.params.id;
    const current = db
      .prepare<[string, string], { status: string; version_number: number; sha256: string }>(
        `SELECT v.status, v.version_number, v.sha256 FROM documents d
         JOIN document_versions v ON v.id = d.current_version_id
         WHERE d.id = ? AND d.user_id = ?`,
      )
      .get(docId, user.id);
    // Check ownership before accepting the file body at all.
    if (!current) throw notFound();
    if (current.status === "processing") {
      throw new HttpError(409, "busy", "This document is still processing. Wait for it to finish, then upload the new version.");
    }
    await new Promise<void>((resolve, reject) => singleFile(req, res, (err) => (err ? reject(err) : resolve())));

    const v = await storeVersion(req, user.id, docId, current.version_number + 1);
    if (v.sha256 === current.sha256 && current.status === "ready") {
      await removeFiles(config.dataDir, [v.rel]);
      throw new HttpError(409, "identical", "This file is identical to the current version, so nothing changed.");
    }
    const filesToDelete: string[] = [];
    db.transaction(() => {
      // Failed or other non-ready older versions are useless; keep at most the
      // newest ready one for restore.
      const older = db
        .prepare<[string, string], { id: string; status: string; storage_path: string }>(
          "SELECT id, status, storage_path FROM document_versions WHERE document_id = ? AND user_id = ? ORDER BY version_number DESC",
        )
        .all(docId, user.id);
      let keptReady = false;
      for (const o of older) {
        if (o.status === "ready" && !keptReady) {
          keptReady = true;
          continue;
        }
        deleteVersionData(db, user.id, o.id);
        filesToDelete.push(o.storage_path);
      }
      insertVersion.run(v.versionId, docId, user.id, v.versionNumber, v.filename, v.mime, v.size, v.sha256, v.rel, now());
      db.prepare("UPDATE documents SET current_version_id = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(
        v.versionId,
        now(),
        docId,
        user.id,
      );
    })();
    await removeFiles(config.dataDir, filesToDelete);
    queue.enqueue(v.versionId);
    res.status(202).json({ document: getSummary(user.id, docId) });
  });

  /** After a failed replacement: discard the failed version and make the previous one live again. */
  router.post("/:id/restore", async (req, res) => {
    const user = currentUser(req);
    const docId = req.params.id;
    const summary = getSummary(user.id, docId);
    if (!summary) throw notFound();
    if (summary.status !== "failed" || !summary.previousVersion) {
      throw new HttpError(409, "nothing_to_restore", "There is no previous version to restore.");
    }
    const filesToDelete: string[] = [];
    db.transaction(() => {
      const rows = db
        .prepare<[string, string], { id: string; status: string; storage_path: string }>(
          "SELECT id, status, storage_path FROM document_versions WHERE document_id = ? AND user_id = ? ORDER BY version_number DESC",
        )
        .all(docId, user.id);
      const target = rows.find((r) => r.status === "ready");
      if (!target) throw new HttpError(409, "nothing_to_restore", "There is no previous version to restore.");
      for (const r of rows) {
        if (r.id === target.id) continue;
        deleteVersionData(db, user.id, r.id);
        filesToDelete.push(r.storage_path);
      }
      db.prepare("UPDATE documents SET current_version_id = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(
        target.id,
        now(),
        docId,
        user.id,
      );
    })();
    await removeFiles(config.dataDir, filesToDelete);
    checkpoint(db);
    res.json({ document: getSummary(user.id, docId) });
  });

  /**
   * Delete all of the user's documents at once: the same clean-up as deleting
   * each one (files, versions, chunks, index rows, cached answers), in one
   * transaction, scoped to this user only.
   */
  router.delete("/", async (req, res) => {
    const user = currentUser(req);
    const files = db
      .prepare<[string, string], { id: string; storage_path: string }>(
        `SELECT v.id, v.storage_path FROM document_versions v JOIN documents d ON d.id = v.document_id
         WHERE d.user_id = ? AND v.user_id = ?`,
      )
      .all(user.id, user.id);
    const deleted = db.transaction(() => {
      for (const f of files) deleteVersionData(db, user.id, f.id);
      return db.prepare("DELETE FROM documents WHERE user_id = ?").run(user.id).changes;
    })();
    await removeFiles(
      config.dataDir,
      files.map((f) => f.storage_path),
    );
    checkpoint(db);
    res.json({ deleted } satisfies DeleteAllResponse);
  });

  /** Delete the document: every version's file, chunks, index rows and metadata. */
  router.delete("/:id", async (req, res) => {
    const user = currentUser(req);
    const docId = req.params.id;
    const files = db
      .prepare<[string, string, string], { id: string; storage_path: string }>(
        `SELECT v.id, v.storage_path FROM document_versions v JOIN documents d ON d.id = v.document_id
         WHERE d.id = ? AND d.user_id = ? AND v.user_id = ?`,
      )
      .all(docId, user.id, user.id);
    const deleted = db.transaction(() => {
      for (const f of files) deleteVersionData(db, user.id, f.id);
      return db.prepare("DELETE FROM documents WHERE id = ? AND user_id = ?").run(docId, user.id).changes;
    })();
    if (!deleted) throw notFound();
    await removeFiles(
      config.dataDir,
      files.map((f) => f.storage_path),
    );
    checkpoint(db);
    res.status(204).end();
  });

  /** Download / view the current version's original file. */
  router.get("/:id/file", async (req, res) => {
    const user = currentUser(req);
    const row = db
      .prepare<[string, string], { storage_path: string; original_filename: string; mime_type: string }>(
        `SELECT v.storage_path, v.original_filename, v.mime_type FROM documents d
         JOIN document_versions v ON v.id = d.current_version_id AND v.user_id = d.user_id
         WHERE d.id = ? AND d.user_id = ?`,
      )
      .get(req.params.id, user.id);
    if (!row) throw notFound();
    const isPdf = row.mime_type === "application/pdf";
    res.setHeader("Content-Type", isPdf ? "application/pdf" : "text/plain; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `${isPdf ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(row.original_filename)}`,
    );
    res.setHeader("Cache-Control", "private, no-store");
    // Browsers' built-in PDF viewers refuse to render under the API's strict
    // CSP (object-src 'none'), so it is dropped for this one response.
    // Text files are sent as attachments with nosniff, so they never render as HTML.
    if (isPdf) res.removeHeader("Content-Security-Policy");
    res.sendFile(path.join(config.dataDir, row.storage_path));
  });

  return router;
}
