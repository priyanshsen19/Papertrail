/**
 * Time limits for model calls.
 *
 * A question must be answered before the proxies in front of the API give up
 * (Cloudflare tunnels cut requests at 100 s, the Next.js proxy at 120 s). If a
 * proxy gives up first, the user gets a bare connection error instead of a
 * message they can act on. SDK retries (e.g. on rate limits) can silently run
 * for minutes, so each call gets one budget that covers its retries too:
 * 12 s + 48 s stays well under both (a first 15 s + 70 s budget still lost
 * to a proxy through a tunnel). A rewrite that runs out falls back to the raw
 * question (see answer.ts); an answer that runs out becomes a 504 with a message.
 */
import { ModelError } from "./types.ts";

export interface ModelTimeouts {
  rewriteMs: number;
  answerMs: number;
}

export const MODEL_TIMEOUTS: ModelTimeouts = { rewriteMs: 12_000, answerMs: 48_000 };

/**
 * For a provider that is only a fallback (llm/chain.ts): it is asked after the
 * first one already failed, often while it is itself overloaded, so waiting the
 * full 48 s mostly delays the offline answer. 25 s still fits a healthy Gemini
 * answer (observed 20–31 s on the free tier); past that, the user gets the
 * offline answer instead of a near-minute wait.
 */
export const FALLBACK_TIMEOUTS: ModelTimeouts = { rewriteMs: 8_000, answerMs: 25_000 };

export const TIMEOUT_MESSAGE =
  "The answer service took too long to respond. Please try again, or ask a narrower question.";

/** Run `call` with an abort signal; reject with a 504 ModelError after `ms`. */
export async function withTimeout<T>(ms: number, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // Settle with our message first, then cancel the request itself.
      reject(new ModelError(TIMEOUT_MESSAGE, 504));
      controller.abort();
    }, ms);
  });
  try {
    return await Promise.race([call(controller.signal), expired]);
  } finally {
    clearTimeout(timer);
  }
}
