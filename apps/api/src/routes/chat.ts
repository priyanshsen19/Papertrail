import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { askRequestSchema } from "@papertrail/shared";
import { answerQuestion } from "../answer.ts";
import type { DB } from "../db.ts";
import { HttpError, parseBody } from "../http.ts";
import { ModelError, type AnswerModel } from "../llm/types.ts";
import { currentUser, requireAuth } from "./auth.ts";

export function chatRouter(db: DB, model: AnswerModel, opts: { rateLimit: boolean }) {
  const router = Router();
  router.use(requireAuth);
  const limiter = rateLimit({
    windowMs: 60 * 1000,
    limit: opts.rateLimit ? 20 : 10_000,
    keyGenerator: (req) => req.user?.id ?? "anon",
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: { code: "rate_limited", message: "You're asking questions very quickly. Wait a minute and try again." } },
  });

  router.post("/ask", limiter, async (req, res) => {
    const user = currentUser(req);
    const body = parseBody(askRequestSchema, req.body);
    const started = Date.now();
    // Timing and outcome only: never the question or the answer (CLAUDE.md rule 7).
    const log = (outcome: string) => console.log(`[api] ask: ${((Date.now() - started) / 1000).toFixed(1)}s, ${outcome}`);
    try {
      const answer = await answerQuestion(db, model, user.id, body);
      log(`${answer.status}${answer.cached ? " (cached)" : ""}`);
      res.json(answer);
    } catch (err) {
      log(`error ${err instanceof ModelError ? err.status : 500}`);
      if (err instanceof ModelError) throw new HttpError(err.status, "model_error", err.message);
      throw err;
    }
  });

  return router;
}
