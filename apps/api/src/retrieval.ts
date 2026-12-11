/**
 * Lexical retrieval with SQLite FTS5 (BM25 ranking, Porter stemming).
 *
 * Two rules are enforced inside the SQL, not in application code:
 *   1. Isolation: only the caller's rows (user_id on the index, the chunk,
 *      the document and the version).
 *   2. Freshness: only chunks of a document's CURRENT version, and only when
 *      that version is 'ready'. A replaced version stops matching the moment
 *      the new upload is accepted, even before its rows are deleted.
 */
import type { DB } from "./db.ts";
import { contentTokens } from "./textutil.ts";

export interface RetrievedChunk {
  id: number;
  documentId: string;
  documentTitle: string;
  version: number;
  pageStart: number | null;
  pageEnd: number | null;
  section: string | null;
  text: string;
  instructionLike: boolean;
  score: number;
}

const MAX_TERMS = 32;

/**
 * Build an FTS5 query from free text. Every term is double-quoted, so user
 * input can never inject FTS operators (NEAR, column filters, etc.).
 * Terms are OR-ed; BM25 rewards chunks that match more (and rarer) terms.
 */
export function buildFtsQuery(question: string, extra: string[] = []): string | null {
  const terms: string[] = [];
  const add = (t: string) => {
    const clean = t.replace(/"/g, "").trim();
    if (clean && !terms.includes(clean)) terms.push(clean);
  };
  for (const t of contentTokens(question)) add(t);
  for (const phrase of extra) {
    const toks = contentTokens(phrase);
    for (const t of toks) add(t);
    // Multi-word keywords also go in as a phrase, which ranks exact wording higher.
    if (toks.length > 1 && toks.length <= 4) add(toks.join(" "));
  }
  if (!terms.length) return null;
  return terms
    .slice(0, MAX_TERMS)
    .map((t) => `"${t}"`)
    .join(" OR ");
}

export function searchChunks(
  db: DB,
  userId: string,
  ftsQuery: string,
  opts: { documentIds?: string[]; limit: number },
): RetrievedChunk[] {
  const params: (string | number)[] = [userId, userId, userId, ftsQuery, userId];
  let scope = "";
  if (opts.documentIds?.length) {
    scope = ` AND c.document_id IN (${opts.documentIds.map(() => "?").join(",")})`;
    params.push(...opts.documentIds);
  }
  params.push(opts.limit);
  const rows = db
    .prepare<
      (string | number)[],
      {
        id: number;
        document_id: string;
        title: string;
        version_number: number;
        page_start: number | null;
        page_end: number | null;
        section: string | null;
        text: string;
        instruction_like: number;
        score: number;
      }
    >(
      `SELECT c.id, c.document_id, d.title, v.version_number, c.page_start, c.page_end, c.section, c.text,
              c.instruction_like, bm25(chunks_fts) AS score
       FROM chunks_fts
       JOIN chunks c            ON c.id = chunks_fts.chunk_id AND c.user_id = ?
       JOIN documents d         ON d.id = c.document_id AND d.user_id = ? AND d.current_version_id = c.version_id
       JOIN document_versions v ON v.id = c.version_id AND v.user_id = ? AND v.status = 'ready'
       WHERE chunks_fts MATCH ? AND chunks_fts.user_id = ?${scope}
       ORDER BY score
       LIMIT ?`,
    )
    .all(...params);
  return rows.map((r) => ({
    id: r.id,
    documentId: r.document_id,
    documentTitle: r.title,
    version: r.version_number,
    pageStart: r.page_start,
    pageEnd: r.page_end,
    section: r.section,
    text: r.text,
    instructionLike: r.instruction_like === 1,
    score: r.score,
  }));
}

/** Number of the caller's documents that are currently searchable (optionally within a scope). */
export function countSearchable(db: DB, userId: string, documentIds?: string[]): { ready: number; processing: number } {
  let scope = "";
  const params: string[] = [userId];
  if (documentIds?.length) {
    scope = ` AND d.id IN (${documentIds.map(() => "?").join(",")})`;
    params.push(...documentIds);
  }
  const rows = db
    .prepare<string[], { status: string; n: number }>(
      `SELECT v.status, COUNT(*) AS n FROM documents d
       JOIN document_versions v ON v.id = d.current_version_id AND v.user_id = d.user_id
       WHERE d.user_id = ?${scope} GROUP BY v.status`,
    )
    .all(...params);
  const get = (s: string) => rows.find((r) => r.status === s)?.n ?? 0;
  return { ready: get("ready"), processing: get("processing") };
}
