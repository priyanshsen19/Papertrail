/**
 * Lexical retrieval with SQLite FTS5 (BM25 ranking, Porter stemming).
 *
 * Two rules are enforced inside the SQL, not in application code:
 *   1. Isolation: only the caller's rows (user_id on the index, the chunk,
 *      the document and the version).
 *   2. Freshness: only chunks of a document's CURRENT version, and only when
 *      that version is 'ready'. A replaced version stops matching the moment
 *      the new upload is accepted, even before its rows are deleted.
 *
 * Section expansion (retrieveContext) starts only from searchChunks results and
 * fetches the rest of a section with the same user and current-version joins.
 */
import type { DB } from "./db.ts";
import { contentTokens } from "./textutil.ts";

export interface RetrievedChunk {
  id: number;
  versionId: string;
  ordinal: number;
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
 * Acronyms the user typed in capitals ("CS/IT", "HR", "BHEL"). The plain
 * tokenizer loses them: "IT" is a stopword and "CS" doesn't match "CSE". So
 * each is kept as a term even if it's a stopword, and a short one that isn't
 * a stopword also matches as a prefix ("cs" finds "CSE"). Skipped when the
 * text is mostly capitals (someone typing in caps lock), where every word
 * would look like an acronym.
 */
function acronyms(text: string): { term: string; prefix: boolean }[] {
  const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
  const caps = words.filter((w) => /^\p{Lu}{2,5}$/u.test(w));
  if (caps.length === 0 || caps.length * 2 > words.length) return [];
  return caps.map((w) => {
    const term = w.toLowerCase();
    return { term, prefix: term.length <= 3 && contentTokens(term).length > 0 };
  });
}

/**
 * Build an FTS5 query from free text. Every term is double-quoted, so user
 * input can never inject FTS operators (NEAR, column filters, etc.); the only
 * operator we add is `*` after a closing quote, for acronym prefixes.
 * Terms are OR-ed; BM25 rewards chunks that match more (and rarer) terms.
 */
export function buildFtsQuery(question: string, extra: string[] = []): string | null {
  const terms: string[] = [];
  const add = (t: string, prefix = false) => {
    const clean = t.replace(/"/g, "").trim();
    if (!clean) return;
    const term = `"${clean}"${prefix ? "*" : ""}`;
    if (!terms.includes(term)) terms.push(term);
  };
  for (const t of contentTokens(question)) add(t);
  for (const a of acronyms(question)) {
    add(a.term);
    if (a.prefix) add(a.term, true);
  }
  for (const phrase of extra) {
    const toks = contentTokens(phrase);
    for (const t of toks) add(t);
    // Multi-word keywords also go in as a phrase, which ranks exact wording higher.
    if (toks.length > 1 && toks.length <= 4) add(toks.join(" "));
  }
  if (!terms.length) return null;
  return terms.slice(0, MAX_TERMS).join(" OR ");
}

interface ChunkRow {
  id: number;
  version_id: string;
  ordinal: number;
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

const CHUNK_COLUMNS = `c.id, c.version_id, c.ordinal, c.document_id, d.title, v.version_number, c.page_start, c.page_end,
       c.section, c.text, c.instruction_like`;

// Isolation and freshness joins, shared by every query that returns chunks.
const SCOPED_JOINS = `JOIN documents d         ON d.id = c.document_id AND d.user_id = ? AND d.current_version_id = c.version_id
       JOIN document_versions v ON v.id = c.version_id AND v.user_id = ? AND v.status = 'ready'`;

function toChunk(r: ChunkRow): RetrievedChunk {
  return {
    id: r.id,
    versionId: r.version_id,
    ordinal: r.ordinal,
    documentId: r.document_id,
    documentTitle: r.title,
    version: r.version_number,
    pageStart: r.page_start,
    pageEnd: r.page_end,
    section: r.section,
    text: r.text,
    instructionLike: r.instruction_like === 1,
    score: r.score,
  };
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
    .prepare<(string | number)[], ChunkRow>(
      `SELECT ${CHUNK_COLUMNS}, bm25(chunks_fts) AS score
       FROM chunks_fts
       JOIN chunks c            ON c.id = chunks_fts.chunk_id AND c.user_id = ?
       ${SCOPED_JOINS}
       WHERE chunks_fts MATCH ? AND chunks_fts.user_id = ?${scope}
       ORDER BY score
       LIMIT ?`,
    )
    .all(...params);
  return rows.map(toChunk);
}

/** Every chunk of one section of one of the caller's current, ready versions, in document order. */
export function sectionChunks(db: DB, userId: string, versionId: string, section: string): RetrievedChunk[] {
  return db
    .prepare<string[], ChunkRow>(
      `SELECT ${CHUNK_COLUMNS}, 0 AS score
       FROM chunks c
       ${SCOPED_JOINS}
       WHERE c.user_id = ? AND c.version_id = ? AND c.section = ?
       ORDER BY c.ordinal`,
    )
    .all(userId, userId, userId, versionId, section)
    .map(toChunk);
}

/** Chunks of one of the caller's current, ready versions with ordinal in [from, to], in document order. */
export function chunkRange(db: DB, userId: string, versionId: string, from: number, to: number): RetrievedChunk[] {
  return db
    .prepare<(string | number)[], ChunkRow>(
      `SELECT ${CHUNK_COLUMNS}, 0 AS score
       FROM chunks c
       ${SCOPED_JOINS}
       WHERE c.user_id = ? AND c.version_id = ? AND c.ordinal BETWEEN ? AND ?
       ORDER BY c.ordinal`,
    )
    .all(userId, userId, userId, versionId, from, to)
    .map(toChunk);
}

export const CONTEXT = {
  /** Candidates retrieved before expansion. */
  candidates: 30,
  /** Only the strongest few passages may pull in their surroundings. */
  expandFrom: 3,
  /** Distinct sections or runs added at most. */
  expansions: 2,
  /** A section is included whole only if it is this small. */
  maxSectionChunks: 14,
  maxSectionChars: 16_000,
  /** A passage alone in its section (a heading followed by sub-headings) brings this many following passages. */
  followingChunks: 4,
  /** Best individual passages always included (the pre-expansion behaviour). */
  topPassages: 8,
  /** Overall budget for what the model sees. */
  maxChunks: 24,
  maxChars: 30_000,
};

/**
 * What the model sees for a question. "What's the syllabus for CSE?" needs a
 * whole section, but the top passages by BM25 cover only part of it and
 * compete with every other document. So each of the strongest few passages
 * brings its whole section (in document order) when the section is small
 * enough; a passage that is alone in its section, typically a heading whose
 * body was split under sub-headings, brings the passages that follow it. The
 * rest of the budget goes to the best individual passages, as before.
 */
export function retrieveContext(
  db: DB,
  userId: string,
  ftsQuery: string,
  opts: { documentIds?: string[]; stats?: { candidates: number; expanded: number } } = {},
): RetrievedChunk[] {
  const candidates = searchChunks(db, userId, ftsQuery, { documentIds: opts.documentIds, limit: CONTEXT.candidates });
  if (opts.stats) opts.stats.candidates = candidates.length;
  if (!candidates.length) return [];
  const scores = new Map(candidates.map((c) => [c.id, c.score]));

  const out: RetrievedChunk[] = [];
  const seen = new Set<number>();
  let chars = 0;
  const add = (c: RetrievedChunk): boolean => {
    if (seen.has(c.id) || out.length >= CONTEXT.maxChunks || chars + c.text.length > CONTEXT.maxChars) return false;
    seen.add(c.id);
    out.push({ ...c, score: scores.get(c.id) ?? 0 });
    chars += c.text.length;
    return true;
  };

  let expansions = 0;
  for (const hit of candidates.slice(0, CONTEXT.expandFrom)) {
    if (expansions >= CONTEXT.expansions) break;
    if (seen.has(hit.id)) continue; // already inside an earlier expansion
    let unit = hit.section ? sectionChunks(db, userId, hit.versionId, hit.section) : [];
    const size = unit.reduce((n, c) => n + c.text.length, 0);
    if (unit.length > CONTEXT.maxSectionChunks || size > CONTEXT.maxSectionChars) {
      unit = [hit]; // too big to include whole: keep just the passage
    } else if (unit.length <= 1) {
      unit = chunkRange(db, userId, hit.versionId, hit.ordinal, hit.ordinal + CONTEXT.followingChunks);
    }
    let added = 0;
    for (const c of unit) if (add(c)) added++;
    if (added > 1) expansions++;
  }
  for (const c of candidates.slice(0, CONTEXT.topPassages)) add(c);
  if (opts.stats) opts.stats.expanded = expansions;
  return out;
}

/** Current, ready version ids of the caller's documents (optionally within a scope). Part of the answer-cache key. */
export function searchableVersionIds(db: DB, userId: string, documentIds?: string[]): string[] {
  let scope = "";
  const params: string[] = [userId];
  if (documentIds?.length) {
    scope = ` AND d.id IN (${documentIds.map(() => "?").join(",")})`;
    params.push(...documentIds);
  }
  return db
    .prepare<string[], { id: string }>(
      `SELECT v.id FROM documents d
       JOIN document_versions v ON v.id = d.current_version_id AND v.user_id = d.user_id AND v.status = 'ready'
       WHERE d.user_id = ?${scope}`,
    )
    .all(...params)
    .map((r) => r.id);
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
