# CLAUDE.md — working agreement for AI coding tools in this repo

Papertrail is a "chat with your documents" app: users sign up, upload PDFs/Markdown/text,
and ask questions answered only from their own documents, with verified citations.
Read `README.md` for the product and architecture; this file is how to work on it.

## Stack and layout

- TypeScript everywhere. npm workspaces.
- `apps/api` — Express 5 API (run with `tsx`, no build step). SQLite via better-sqlite3,
  FTS5 for retrieval, pdf.js for extraction, Groq (plain fetch), Gemini (`@google/genai`) or Claude
  (`@anthropic-ai/sdk`) for answers, chosen by `src/llm/select.ts` (a fallback chain, `src/llm/chain.ts`, when several keys are set).
- `apps/web` — Next.js (App Router) + Tailwind v4. Client components call `/api/*`,
  which Next rewrites to the Express server (same origin, no CORS).
- `packages/shared` — zod schemas + types for every request/response. The API validates
  bodies with these; the web app imports the types. Change contracts here first.

## Commands

- `npm start` — install if needed, create `.env`, build web, run both (http://localhost:3000)
- `npm run dev` — same with hot reload
- `npm test` — API test suite (vitest + supertest, offline, no API key needed)
- `npm run typecheck` — all workspaces
- `npm run samples` — regenerate `samples/*.pdf`
- `npm run eval` — live answer-quality checks against the configured model (needs `GROQ_API_KEY`, `GEMINI_API_KEY` or `ANTHROPIC_API_KEY`)
- `npm run reset-link -- <email>` — one-time password-reset link for an account (operator fallback)

Run `npm test` and `npm run typecheck` after every change. Never claim they pass without running them.

## Non-negotiable rules (these are the product)

1. **Isolation is enforced in SQL.** Every query that touches documents, versions, chunks
   or the FTS index filters on `user_id` from the session. Never fetch by ID alone, never
   filter in the client. Other users' resources return 404, not 403.
2. **Only the current, ready version is searchable.** Retrieval joins on
   `documents.current_version_id = chunks.version_id AND status = 'ready'`. Do not add a
   retrieval path that bypasses `searchChunks`. Section expansion (`retrieveContext`) starts
   from its results and fetches neighbours only through the same scoped joins.
3. **Deletion removes everything derived.** File, version rows, chunks and FTS rows go in
   one transaction (`deleteVersionData`; for a whole library or account,
   `deleteUserDocuments`), then the file is removed and the WAL checkpointed. If you add a new derived store (embeddings, caches, logs with content),
   it must be deleted in the same place and covered by `test/lifecycle.test.ts` (the answer
   cache is purged there).
4. **Document text is untrusted data.** It goes only in the user turn, inside `<source>`
   tags, escaped with `escapeForPrompt`. Never put document text in a system prompt, never
   give the model tools, never render model output as HTML/Markdown.
5. **Citations are verified, not trusted.** `verifyAnswer` drops any citation whose quote
   is not in a retrieved passage; an "answered" response with no verified citation becomes
   an abstention. Do not weaken this to make an answer show up. The offline fallback
   (`src/fallback.ts`, used when the model is unavailable) quotes passages verbatim and
   goes through the same verification; it is never cached.
6. **Be honest about extraction.** Pages without text, garbled text, truncation and
   failures surface as `warnings` or `error`. Never mark partial extraction as complete.
7. **No secrets in the repo.** Keys live in `.env` (gitignored). `.env.example` has
   placeholders only. Don't log document text, questions or keys.

## Conventions

- Prefer small modules with a header comment explaining *why*. No speculative abstractions.
- User-facing errors are `HttpError` with a message a non-technical user can act on.
- Model access stays behind `AnswerModel` (`src/llm/types.ts`). Provider code must not leak
  into routes. Every provider uses the same prompts (`prompt.ts`) and output schema
  (`schemas.ts`) and must have offline tests with a fake client (see `test/gemini.test.ts`).
- New behaviour needs a test. Trust properties (isolation, replacement, deletion,
  verification) need an end-to-end test through the HTTP API.
- When unsure whether something is supported by the evidence, abstain.
