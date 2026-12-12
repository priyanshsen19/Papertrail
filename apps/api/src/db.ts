import { answerCache } from "./answerCache.ts";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

export type DB = Database.Database;

/**
 * Data model
 *
 *   users ─< sessions
 *   users ─< password_resets
 *   users ─< documents ─< document_versions ─< chunks  (+ chunks_fts index)
 *
 * Every table that holds user data carries user_id directly, so every query
 * can (and does) filter on it without relying on a join being written right.
 *
 * Retrieval invariant: a chunk is searchable only if its version is the
 * document's *current* (newest) version AND that version's status is 'ready'.
 * That rule lives in retrieval.ts and is what makes replacement safe even
 * before old chunks are physically deleted.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,             -- bcrypt; '' = no password (Google-only account)
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,           -- sha256 of the emailed token; raw tokens are never stored
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS password_resets_user ON password_resets(user_id);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,           -- sha256 of the cookie value; raw tokens are never stored
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS documents (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title              TEXT NOT NULL,
  current_version_id TEXT,               -- newest upload; the only version ever searched
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS documents_user ON documents(user_id);

CREATE TABLE IF NOT EXISTS document_versions (
  id                TEXT PRIMARY KEY,
  document_id       TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version_number    INTEGER NOT NULL,
  original_filename TEXT NOT NULL,
  mime_type         TEXT NOT NULL,
  size_bytes        INTEGER NOT NULL,
  sha256            TEXT NOT NULL,
  storage_path      TEXT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('processing','ready','failed')),
  error             TEXT,
  page_count        INTEGER,
  warnings          TEXT NOT NULL DEFAULT '[]',   -- JSON array of strings
  created_at        TEXT NOT NULL,
  processed_at      TEXT,
  UNIQUE (document_id, version_number)
);
CREATE INDEX IF NOT EXISTS versions_user ON document_versions(user_id);

CREATE TABLE IF NOT EXISTS chunks (
  id          INTEGER PRIMARY KEY,
  version_id  TEXT NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ordinal     INTEGER NOT NULL,
  page_start  INTEGER,
  page_end    INTEGER,
  section     TEXT,
  text        TEXT NOT NULL,
  has_table   INTEGER NOT NULL DEFAULT 0,
  instruction_like INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS chunks_version ON chunks(version_id);
CREATE INDEX IF NOT EXISTS chunks_user ON chunks(user_id);

-- Full-text index (BM25). Not an external-content table: it stores its own
-- copy of the text, so deletes are explicit (see deleteVersionData) and
-- FTS5 'secure-delete' is enabled so removed terms are purged from the index.
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  text,
  chunk_id UNINDEXED,
  user_id UNINDEXED,
  version_id UNINDEXED,
  tokenize = 'porter unicode61 remove_diacritics 2'
);
`;

export function openDatabase(dataDir: string): DB {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new Database(path.join(dataDir, "papertrail.db"));
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  // Overwrite deleted content with zeros instead of leaving it in free pages.
  db.pragma("secure_delete = ON");
  db.pragma("busy_timeout = 5000");
  db.exec(SCHEMA);
  migrate(db);
  db.prepare("INSERT INTO chunks_fts(chunks_fts, rank) VALUES('secure-delete', 1)").run();
  return db;
}

/** Additive changes for databases created by earlier versions. */
function migrate(db: DB): void {
  const userColumns = db.prepare("PRAGMA table_info(users)").all() as { name: string }[];
  if (!userColumns.some((c) => c.name === "google_sub")) {
    // Google's stable account id ("sub"); set once the account signs in with Google.
    db.exec("ALTER TABLE users ADD COLUMN google_sub TEXT");
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL");
  if (!userColumns.some((c) => c.name === "recovery_hash")) {
    // sha256 of the account's recovery code (auth/recovery.ts); null = none made yet.
    db.exec("ALTER TABLE users ADD COLUMN recovery_hash TEXT");
  }
}

export const now = () => new Date().toISOString();

/**
 * Remove everything derived from one version: index rows, chunks, and the
 * version row itself. The caller deletes the stored file after the
 * transaction commits.
 */
export function deleteVersionData(db: DB, userId: string, versionId: string): void {
  db.prepare("DELETE FROM chunks_fts WHERE version_id = ? AND user_id = ?").run(versionId, userId);
  db.prepare("DELETE FROM chunks WHERE version_id = ? AND user_id = ?").run(versionId, userId);
  db.prepare("DELETE FROM document_versions WHERE id = ? AND user_id = ?").run(versionId, userId);
  // Cached answers quote document text: they go with the data they came from.
  answerCache.purgeUser(userId);
}

/**
 * Remove every document of one user and everything derived from it (index
 * rows, chunks, versions, cached answers). Run inside a transaction; returns
 * the stored files for the caller to delete once it commits.
 */
export function deleteUserDocuments(db: DB, userId: string): { files: string[]; deleted: number } {
  const versions = db
    .prepare<[string], { id: string; storage_path: string }>("SELECT id, storage_path FROM document_versions WHERE user_id = ?")
    .all(userId);
  for (const v of versions) deleteVersionData(db, userId, v.id);
  const deleted = db.prepare("DELETE FROM documents WHERE user_id = ?").run(userId).changes;
  answerCache.purgeUser(userId);
  return { files: versions.map((v) => v.storage_path), deleted };
}

/**
 * After deletions, fold the write-ahead log back into the main file and
 * truncate it, so deleted text does not linger in the -wal file.
 */
export function checkpoint(db: DB): void {
  db.pragma("wal_checkpoint(TRUNCATE)");
}
