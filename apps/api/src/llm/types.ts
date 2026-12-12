/** A retrieved passage as presented to the model. */
export interface PromptSource {
  label: string; // "S1"
  documentTitle: string;
  page: number | null;
  section: string | null;
  text: string;
}

export interface ModelCitation {
  source_id: string;
  quote: string;
}

export interface ModelAnswer {
  status: "answered" | "insufficient_evidence";
  answer: string;
  citations: ModelCitation[];
}

export interface QueryRewrite {
  /** Standalone version of the question (resolves follow-ups). */
  query: string;
  /** Extra search terms: synonyms, likely document wording. */
  keywords: string[];
}

/**
 * The only boundary between the app and a language model. Everything
 * provider-specific (SDK, model ids, API keys) stays behind it, on the server.
 */
export interface AnswerModel {
  readonly mode: "llm" | "extractive";
  rewriteQuery(question: string, previousQuestions: string[]): Promise<QueryRewrite>;
  answer(question: string, sources: PromptSource[]): Promise<ModelAnswer>;
}

/** A model failure with a message that is safe to show the user. */
export class ModelError extends Error {
  constructor(
    message: string,
    public readonly status = 502,
    /**
     * The failure belongs to the API key, not the request: rate-limited, daily
     * quota used up, or key rejected. Another key may succeed (llm/pool.ts).
     */
    public readonly keyProblem = false,
  ) {
    super(message);
  }
}
