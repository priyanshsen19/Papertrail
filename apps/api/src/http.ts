import type { NextFunction, Request, Response } from "express";
import type { z } from "zod";
import type { ApiError } from "@papertrail/shared";

/** An error whose message is safe and useful to show the user. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly fields?: Record<string, string>,
  ) {
    super(message);
  }
}

export const notFound = (what = "Document") =>
  // 404 (not 403) for other users' resources, so IDs don't leak existence.
  new HttpError(404, "not_found", `${what} not found.`);

export function parseBody<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body ?? {});
  if (!result.success) {
    const fields: Record<string, string> = {};
    for (const issue of result.error.issues) {
      const key = issue.path.join(".") || "body";
      fields[key] ??= issue.message;
    }
    const first = Object.values(fields)[0] ?? "Invalid request.";
    throw new HttpError(400, "invalid_request", first, fields);
  }
  return result.data;
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) {
    const body: ApiError = { error: { code: err.code, message: err.message, fields: err.fields } };
    res.status(err.status).json(body);
    return;
  }
  // Body-parser / multer errors carry a status; keep their message generic.
  const status = (err as { status?: number })?.status;
  if (status === 413 || (err as { code?: string })?.code === "LIMIT_FILE_SIZE") {
    res.status(413).json({ error: { code: "too_large", message: "That file is larger than the upload limit." } });
    return;
  }
  if ((err as { code?: string })?.code === "ECONNABORTED" || (err as Error)?.message === "Request aborted") {
    // The client went away mid-upload; nothing to report.
    if (!res.headersSent) res.status(400).json({ error: { code: "aborted", message: "The upload was interrupted. Please try again." } });
    return;
  }
  if (status === 400) {
    res.status(400).json({ error: { code: "bad_request", message: "The request could not be read." } });
    return;
  }
  // Never echo internal errors (they can contain paths or document text).
  // The stack helps debugging and holds code paths, not user content.
  console.error("unhandled-error", err instanceof Error ? err.stack : err);
  res.status(500).json({ error: { code: "internal", message: "Something went wrong on our side. Please try again." } });
}
