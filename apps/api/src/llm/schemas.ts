import { z } from "zod";

/** Structured output both providers must return. Validated again after parsing. */
export const AnswerSchema = z.object({
  status: z.enum(["answered", "insufficient_evidence"]),
  answer: z.string(),
  citations: z.array(z.object({ source_id: z.string(), quote: z.string() })),
});

export const RewriteSchema = z.object({
  query: z.string(),
  keywords: z.array(z.string()),
});
