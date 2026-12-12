import { logEvent } from "./log.ts";
import cookieParser from "cookie-parser";
import express from "express";
import helmet from "helmet";
import type { HealthResponse } from "@papertrail/shared";
import type { Config } from "./config.ts";
import type { DB } from "./db.ts";
import { SUPPORTED_EXTENSIONS } from "./extract/index.ts";
import { errorHandler, HttpError } from "./http.ts";
import type { IngestQueue } from "./ingest.ts";
import type { AnswerModel } from "./llm/types.ts";
import { type GoogleOAuth, googleOAuth } from "./auth/google.ts";
import { type Mailer, smtpMailer } from "./auth/mailer.ts";
import { authRouter, loadSession } from "./routes/auth.ts";
import { chatRouter } from "./routes/chat.ts";
import { documentsRouter } from "./routes/documents.ts";

export interface AppDeps {
  db: DB;
  config: Config;
  queue: IngestQueue;
  model: AnswerModel;
  /** Disable rate limits in tests. */
  rateLimit?: boolean;
  /** Defaults to SMTP from config (or none). Tests pass a fake that records messages. */
  mailer?: Mailer | null;
  /** Defaults to Google OAuth from config (or none). Tests pass a fake. */
  google?: GoogleOAuth | null;
}

export function createApp({ db, config, queue, model, rateLimit = true, ...deps }: AppDeps) {
  const mailer = deps.mailer !== undefined ? deps.mailer : config.smtp ? smtpMailer(config.smtp) : null;
  const google = deps.google !== undefined ? deps.google : googleOAuth(config);
  const app = express();
  app.disable("x-powered-by");
  // Requests arrive via the Next.js proxy on localhost (plus a hosting proxy when deployed).
  app.set("trust proxy", config.trustProxy);
  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } } }));
  app.use(express.json({ limit: "64kb" }));
  app.use(cookieParser());

  // Request log (src/log.ts): every change, plus any read that failed or was slow.
  // Routine polling of the document list stays out of the way. Path only: no query, no body.
  app.use((req, res, next) => {
    const started = Date.now();
    res.on("finish", () => {
      const ms = Date.now() - started;
      if (req.method === "GET" && res.statusCode < 400 && ms < 1000) return;
      // originalUrl: req.path is rewritten inside routers. Query strings dropped.
      logEvent("http", { method: req.method, path: req.originalUrl.split("?")[0], status: res.statusCode, time: `${(ms / 1000).toFixed(2)}s` });
    });
    next();
  });

  // CSRF defence in depth (cookies are already SameSite=Lax): reject
  // state-changing requests whose Origin is a different site.
  app.use((req, _res, next) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
      const origin = req.get("origin");
      const host = req.get("x-forwarded-host") ?? req.get("host");
      if (origin && host && new URL(origin).host !== host) {
        throw new HttpError(403, "bad_origin", "Cross-site requests are not allowed.");
      }
    }
    next();
  });

  app.use(loadSession(db));

  const api = express.Router();
  api.get("/health", (_req, res) => {
    res.json({
      ok: true,
      mode: model.mode,
      maxUploadMb: Math.round(config.maxUploadBytes / 1024 / 1024),
      supportedTypes: SUPPORTED_EXTENSIONS,
      auth: { google: google !== null, passwordReset: mailer !== null },
    } satisfies HealthResponse);
  });
  api.use("/auth", authRouter(db, config, { rateLimit, mailer, google }));
  api.use("/documents", documentsRouter(db, config, queue));
  api.use("/chat", chatRouter(db, model, { rateLimit }));
  api.use((_req, _res) => {
    throw new HttpError(404, "not_found", "Not found.");
  });

  app.use("/api", api);
  app.use(errorHandler);
  return app;
}
