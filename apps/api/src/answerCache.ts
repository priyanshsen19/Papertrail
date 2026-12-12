/**
 * Short-lived, in-memory cache of answers, so asking the same question again
 * doesn't cost another model call (seconds of waiting, and free-tier rate limits).
 *
 * The key holds everything an answer depends on: the user, the normalised
 * question and follow-up context, the scope, the exact current version of every
 * searchable document in that scope, and the model. Any upload, replacement,
 * restore or deletion changes that version set, so a stale answer is never
 * served. Cached answers quote document text, so they are derived data:
 * deleteVersionData purges the user's entries (CLAUDE.md rule 3). Nothing is
 * written to disk; entries expire after an hour and the oldest are evicted first.
 *
 * "Same question" means the same after normalising case, spacing and trailing
 * punctuation. Matching paraphrases would need embeddings; not done.
 */
import { createHash } from "node:crypto";
import type { AskResponse } from "@papertrail/shared";

export const CACHE_TTL_MS = 60 * 60 * 1000;
export const CACHE_MAX_ENTRIES = 500;

interface Entry {
  userId: string;
  value: AskResponse;
  expires: number;
}

export function normalizeQuestion(q: string): string {
  return q
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s?.!。？！]+$/u, "");
}

export class AnswerCache {
  private entries = new Map<string, Entry>();

  key(parts: {
    userId: string;
    question: string;
    previousQuestions: string[];
    documentIds: string[] | undefined;
    versionIds: string[];
    mode: string;
  }): string {
    const material = JSON.stringify([
      parts.userId,
      normalizeQuestion(parts.question),
      parts.previousQuestions.map(normalizeQuestion),
      parts.documentIds ? [...parts.documentIds].sort() : null,
      [...parts.versionIds].sort(),
      parts.mode,
    ]);
    return createHash("sha256").update(material).digest("hex");
  }

  get(key: string): AskResponse | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expires <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    // Refresh recency (Map keeps insertion order; oldest first).
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, userId: string, value: AskResponse): void {
    this.entries.delete(key);
    this.entries.set(key, { userId, value, expires: Date.now() + CACHE_TTL_MS });
    while (this.entries.size > CACHE_MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  /** Drop every cached answer of one user (their documents changed or were deleted). */
  purgeUser(userId: string): void {
    for (const [key, entry] of this.entries) if (entry.userId === userId) this.entries.delete(key);
  }

  /** Tests that script different model replies to the same question. */
  clear(): void {
    this.entries.clear();
  }

  countFor(userId: string): number {
    let n = 0;
    for (const entry of this.entries.values()) if (entry.userId === userId) n++;
    return n;
  }
}

/** One cache per API process. */
export const answerCache = new AnswerCache();
