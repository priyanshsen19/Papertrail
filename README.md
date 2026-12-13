# Papertrail

Upload your documents, ask questions in plain language, and get answers that come **only** from your documents — with every claim tied to a page you can open and check. When the documents don't say, Papertrail says so instead of guessing.

Built for the ViralLens take-home ("Chat With Your Documents"). TypeScript throughout: Next.js + Tailwind frontend, Express API.

- [Live demo](#live-demo) · [Quick start](#quick-start)
- [What you can do](#what-you-can-do)
- [How it works](#how-it-works)
- [Trust guarantees, exactly](#trust-guarantees-exactly)
- [Decisions and trade-offs](#decisions-and-trade-offs)
- [What I chose not to build](#what-i-chose-not-to-build-and-why)
- [Biggest risks](#biggest-risks)
- [Testing and verification](#testing-and-verification)
- [AI setup](#ai-setup) · [Demo](#demo)

---

## Live demo

**App:** https://3-111-184-1.sslip.io

**Demo video:** [https://drive.google.com/file/d/1e-y3eplJjxiGtndPHy8B223UpBBkEV1f/view?usp=sharing](https://drive.google.com/file/d/1e-y3eplJjxiGtndPHy8B223UpBBkEV1f/view?usp=sharing)

- **Hosting:** an AWS EC2 instance (`t3.micro`, Ubuntu, Mumbai region) set up with the one-command script in [deploy/aws/README.md](deploy/aws/README.md): the app runs as a systemd service behind Caddy, which serves HTTPS with a Let's Encrypt certificate. `sslip.io` is a free DNS name that points at the server's IP, so no domain was bought. Accounts and documents live on the server's disk and survive restarts. If it's ever down, [Quick start](#quick-start) runs the same app locally with one command.
- **Accounts:** sign up with any email and password (no email is sent). Save the recovery code shown after signup: it is the way back in if you forget the password. Everything you upload is visible only to your account.
- **When the AI is unavailable:** answers come from Groq first, then Gemini if Groq is busy (both free tiers), so it can still hit rate limits or daily quotas. Questions still get a response: a notice saying why the AI couldn't answer, plus the passages that match the question, quoted exactly from your documents ([offline fallback](#answering-question--retrieve--answer--verify)).

---

## Quick start

Requires Node.js 20.9+ (tested on 22). No database server, no Docker.

```bash
npm start
```

That one command installs dependencies on first run, creates `.env` from `.env.example`, builds the web app and starts both servers. Open **http://localhost:3000**.

For written answers, put a **Groq** API key ([console.groq.com/keys](https://console.groq.com/keys)), a **Gemini** one, or both (or an Anthropic one) in `.env` and run `npm start` again:

```
GROQ_API_KEY=your-groq-key
GEMINI_API_KEY=your-gemini-key
```

**Several providers:** with more than one key, providers are tried in order, Groq → Gemini → Anthropic (`src/llm/chain.ts`). When one can't answer right now (overloaded, rate-limited, too slow, key rejected, or the question needs more text than Groq's free per-minute allowance), the same question goes to the next one, and the failed provider is skipped for a minute so later questions don't wait out the same failure. A provider that *declined* to answer isn't overruled by asking another. A provider that is only the fallback gets shorter time limits (25 s for an answer instead of 48 s), since it's usually asked when things are already going wrong: past that, the offline answer comes back instead of a near-minute wait. `LLM_PROVIDER=gemini,groq` changes the order. Groq (`openai/gpt-oss-120b`) usually answers in a few seconds; Gemini's free tier often takes much longer under load.

**Several keys:** `GEMINI_API_KEY=first-key,second-key` makes a failover pool (`src/llm/pool.ts`). Keys are used in order; when one is rate-limited, out of daily quota or rejected, the same request moves to the next key, and the spent key waits its turn. Timeouts and overload errors don't switch keys, since another key wouldn't fix them. Google counts quota **per Cloud project**, so only keys from different projects add capacity. Use keys you're entitled to use; creating projects just to stack free quota may break Google's terms. Logs name keys by position (`key=2/3`), never by value.

Without a key the app still works end to end in **extractive mode**: instead of a written answer it shows the best-matching sentences verbatim (with the same citations and abstention rules) and a banner says so.

**Try it:** sample PDFs are in `samples/` — a 3-page travel policy with a rate table (`v1` and `v2` with changed numbers), a vendor proposal containing a prompt-injection paragraph, a scanned PDF with no text layer, and a PDF whose second page is an image. Suggested questions are in [docs/demo-script.md](docs/demo-script.md).

| Command | What it does |
|---|---|
| `npm start` | Production build + run (web :3000, API :4000) |
| `npm run dev` | Same with hot reload |
| `npm test` | 145 API tests (offline, no key needed) |
| `npm run typecheck` | Type-check all workspaces |
| `npm run eval` | Live answer-quality checks against the configured model (needs a key) |
| `npm run reset-link -- <email>` | Print a one-time password-reset link for an account (operator fallback) |
| `npm run samples` | Regenerate `samples/*.pdf` |

Configuration (all optional) lives in `.env` — see `.env.example`: `GROQ_MODEL` (default `openai/gpt-oss-120b`), `GROQ_REASONING_EFFORT` (`low` | `medium` | `high` | `off`; default `low`), `GEMINI_MODEL` / `GEMINI_QUERY_MODEL` (default `gemini-3.8-flash`), `GEMINI_THINKING_LEVEL` (`minimal` | `low` | `medium` | `high` | `off`; default `low`, because Gemini 3 thinks at length by default, which is slow), `ANTHROPIC_MODEL` (default `claude-opus-5-5`), `ANTHROPIC_QUERY_MODEL` (default `claude-haiku-5-5`), `LLM_PROVIDER` (comma-separated order of `groq` | `gemini` | `anthropic`, or `extractive`; by default every provider with a key, Groq first), ports, `WEB_HOST`, `DATA_DIR`, `MAX_UPLOAD_MB` (default 25), `COOKIE_SECURE`.

### Reading the logs

The API logs one line per event as `event key=value …`: only ids, counts, durations and outcomes, never question text, document text, titles, filenames or emails (a test checks real requests for leaks). The useful one is `ask`, one per question:

```
ask id=sm3e5k user=4617b8f2 http=200 status=answered total=14.2s documents=14 rewrite=ok/1.8s retrieve=0.0s candidates=30 expanded=2 passages=14 chars=12216 answer=ok/12.3s citations=6 dropped=0 cache=miss
```

`rewrite=skipped` means the question matched as asked and wasn't a follow-up, so no rewrite call was needed; `rewrite=timeout/12.0s` means a needed rewrite failed and search ran on the raw question (weaker matches, and the answer isn't cached); `exact=found` means a "find this text" question was answered by exact search with no model call; `skipped-cooldown` means the model failed within the last minute, so the offline answer was given straight away; `expanded` is how many whole sections reached the model; `dropped` counts citations that failed verification; `cache=hit` means no model call. `llm` lines show each model call's provider, time and finish reason; `llm-fallback from=groq to=gemini` means Groq couldn't answer and Gemini took the question; `ingest` lines show pages and passages per processed document; `http` lines show every change and any slow or failed request.

### Deploying

Papertrail needs **one long-running server** (SQLite, uploaded files and a background ingest queue live on the machine), so serverless hosts such as Vercel or Firebase don't fit: the API wouldn't exist and data wouldn't survive. Two ready-made routes:

- **Hugging Face Spaces (free, no card)**: [deploy/huggingface/](deploy/huggingface/) holds a Docker Space (a `Dockerfile` that clones this repo, plus the Space's `README.md`). Set `GEMINI_API_KEY` as a Space secret. The free tier has no persistent disk, so **accounts and documents reset whenever the Space restarts**; [.github/workflows/keep-alive.yml](.github/workflows/keep-alive.yml) pings it every 6 hours so it doesn't sleep. Fine for a review window, not for real use.
- **Any Ubuntu VM (data persists)**: [deploy/oracle/README.md](deploy/oracle/README.md): one script installs Node and Caddy, runs the app as a systemd service and serves it over HTTPS. Written for Oracle's Always Free VM; works the same on AWS, Google Cloud or Azure. AWS EC2 steps (what the live demo uses): [deploy/aws/README.md](deploy/aws/README.md).

- **Your own machine + a tunnel**: `npm start`, then `ngrok http http://localhost:3000 --url <your static ngrok domain>` (or `cloudflared tunnel --url http://localhost:3000` for a temporary URL). Data stays on your disk; the app is up while the machine is.

Behind a hosting proxy, set `TRUST_PROXY` so rate limits see each visitor's IP (the Space sets `loopback, uniquelocal`).

### Sign-in options: Google and "Forgot password"

Both are optional and off until configured. The sign-in page only shows what the server has set up, and the startup log says which are on (`sign-in google=on password_reset=on public_url=…`). Both need **`PUBLIC_URL`**, the address people open the app at (e.g. `https://3-111-184-1.sslip.io`). Reset links and the Google return address are built from it, never from the request's `Host` header.

**Google sign-in** (Google Cloud Console, <https://console.cloud.google.com>):

1. Pick or create a project.
2. **APIs & Services → OAuth consent screen** (newer consoles call it **Google Auth Platform → Branding / Audience**). Choose **External**, then enter the app name "Papertrail", a support email and a developer contact email. Scopes: only `openid` and `email`, which need no review. While the app is in **Testing**, only the accounts listed under **Test users** can sign in; **Publish app** lets anyone with a Google account in.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**, type **Web application**.
   - **Authorized JavaScript origins:** your `PUBLIC_URL`, e.g. `https://3-111-184-1.sslip.io`, and `http://localhost:3000` for local use.
   - **Authorized redirect URIs:** `PUBLIC_URL` + `/api/auth/google/callback`, e.g. `https://3-111-184-1.sslip.io/api/auth/google/callback`, and `http://localhost:3000/api/auth/google/callback`.
4. Copy the client ID and secret into `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, set `PUBLIC_URL`, and restart. The redirect URI must match `PUBLIC_URL` exactly (scheme, host, no trailing slash), or Google answers `redirect_uri_mismatch`. A `trycloudflare.com` URL changes on every restart, so each new one would have to be added again; a fixed domain avoids that.

How it behaves: the flow runs on the server (authorization code + PKCE + a one-time `state` cookie), so the client secret never reaches the browser. Only a Google-verified email is accepted. A Google sign-in with the same email as an existing password account signs in to *that* account; because signup never proved ownership of the address, that account's password is cleared and its other sessions are signed out (the owner can set a new password with "Forgot password").

**Forgot password** needs a mail server. With Gmail: turn on 2-Step Verification, create an app password at <https://myaccount.google.com/apppasswords>, then set `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`, `SMTP_USER=<your Gmail>` and `SMTP_PASS=<the 16-character app password>`. Reset links expire after 2 minutes and can be used one time. Only a hash of the token is stored, and the token travels in the URL fragment, so it's never sent to a server or in a `Referer`. Asking for a link answers the same whether or not the account exists, and each account gets at most one email every 2 minutes. A reset signs out every other session.

**When email isn't an option**, there are two fallbacks, and both still prove it's the account's owner (a reset with no proof would let anyone take over any account by typing its email):

- **Recovery code.** Every new account gets one at signup, shown once in a banner with Copy and Download buttons; only a hash is stored. On the sign-in page, **Forgot password? → Use your recovery code** takes email + code + a new password, signs you in, signs out every other session and shows a new code (each code works once). Without SMTP this is the only form offered. You can make a new code (your password required) from the account panel; accounts created before this change, or through Google, start without one.
- **Operator reset link.** Whoever runs the server can make a one-time link (15 minutes) for any account, and pass it on privately after checking it's really them:

  ```bash
  npm run reset-link -- someone@example.com
  ```

---

## What you can do

1. **Sign up / sign in** with email and password, or with Google; reset a forgotten password by email (both optional, see [Sign-in options](#sign-in-options-google-and-forgot-password)). **Delete your account** from the account panel (click your avatar): you type your email, plus your password if you have one, and the account, every document and everything derived from them are removed.
2. **Upload** PDFs (primary), Markdown or plain text — drag and drop or pick files, with upload progress. Each document shows **Processing → Ready** or **Failed** with the reason ("This looks like a scanned PDF, and OCR isn't supported yet"), plus warnings for partial problems ("Page 2 had no selectable text and can't be searched").
3. **Ask** in plain language, across all documents or one. With a model configured, follow-ups work too ("what about Berlin?"): earlier questions (never earlier answers) are used to rewrite the search.
4. **Read the answer with sources.** Inline `[S1]` markers open the source card: document, version, page, section, the exact quote, and the full retrieved passage with the quote highlighted, plus a link that opens the PDF at that page.
5. **Get an explicit "I couldn't find enough evidence"** when the documents don't support an answer.
6. **Replace** a document with a newer version. The old version stops being used immediately.
7. **Delete** a document. Its file, text, index entries and metadata are removed, and any answer on screen that relied on it is hidden.

---

## How it works

```
Browser ──► Next.js (:3000) ──/api/* rewrite──► Express API (:4000) ──► SQLite (data/papertrail.db)
                                                    │                     └─ users, sessions, documents,
                                                    │                        versions, chunks, chunks_fts (FTS5)
                                                    ├─► data/uploads/<userId>/<versionId>.pdf
                                                    └─► Groq, Gemini or Claude API (answers + query rewriting)
```

The browser only ever talks to one origin; Next.js proxies `/api/*` to Express, so the session cookie is first-party (`HttpOnly`, `SameSite=Lax`) and no CORS is needed. Request/response shapes live in `packages/shared` as zod schemas; the API validates every body with them and the web app uses the inferred types.

### Ingestion: upload → extract → chunk → index

1. **Upload** (`POST /api/documents`): file type is decided from the bytes (`%PDF-` magic), never the browser's MIME type. The file is stored under the user's folder and a *version* row is created with status `processing`. The API returns `202` immediately.
2. **Extract** (`src/extract/pdf.ts`), in an in-process background queue. pdf.js gives positioned text fragments; Papertrail rebuilds the layout itself:
   - fragments are grouped into visual lines by baseline;
   - a wide horizontal gap starts a new cell, and runs of multi-cell lines become **table rows** rendered as `| London | $280 | $75 | $60 |`, so a row is never split from its values;
   - a row label printed vertically centred beside a value that wraps onto two lines (which line-by-line reading would drop mid-sentence: "an Express Stack backend") is read as that row's first cell, with the two halves of the value joined;
   - short lines set noticeably larger than body text become **headings** (used as the citation's "section");
   - each page is checked: no text → reported as unsearchable (likely scanned); private-use/`(cid:…)` glyphs → "may be garbled"; >1000 pages → truncated with a warning. All pages unreadable → `failed` with a specific reason.
3. **Chunk** (`src/chunking.ts`): ~1,200-character passages built from whole lines, with ~200 characters of overlap, never crossing a page (so every citation is one page) and starting a new chunk at each heading. When a long table is split, **the header row is repeated** at the top of the next chunk so numbers keep their column meaning.
4. **Index**: each chunk is stored with its page, section, and flags (contains a table; contains instruction-like text), and indexed in SQLite **FTS5** (BM25, Porter stemming), together with the document title and section. Publishing the new chunks, marking the version `ready`, and deleting superseded versions happen in **one transaction**.

A 300-page PDF with a 40-row table on every page (12,000 rows) processes in about 2.5 seconds into 600 passages, and a question about one row is answered from the right page.

### Answering: question → retrieve → answer → verify

0. **Exact text** (`src/exactMatch.ts`): a find-style question with one quoted phrase (`find "Multimodal RAG for Document Generation"`, `which file mentions "…"?`) is answered by searching for that wording, through the same scoped search, with no model: the documents and pages where it appears, each cited and verified. It takes milliseconds and works when the model is down. If the wording isn't found, the question goes through the normal steps. A question that quotes a phrase but asks something else ("what does "force majeure" mean?") is not treated as a search.
1. **Rewrite** (the query model, only when it can matter): turns a follow-up into a standalone search query plus synonyms and likely document wording ("cancel" → "terminate"). Only the user's questions are sent here, never document text. It costs a model round trip (often several seconds, and the slowest step when the service is busy), so the question is searched as asked first, and the rewrite runs only for follow-ups or when that search found nothing. If it fails, the raw question is used.
2. **Retrieve** (`src/retrieval.ts`): an FTS5 query over the caller's chunks. Every term is quoted, so user input can't inject FTS operators. The SQL itself enforces **owner = caller** and **version = the document's current version, status ready**. **No match → abstain without calling the model.**
   - **Section expansion:** a question like "what's the CSE syllabus?" needs a whole section, but the best-matching passages cover only part of it and compete with every other document. Each of the 3 strongest passages brings its whole section in document order (if the section is at most 14 passages / 16k characters), or the passages that follow it when it sits alone under a heading. The 8 best individual passages are always included, within a 24-passage / 30k-character budget. The extra passages are fetched with the same owner and current-version joins.
3. **Answer** (Groq, Gemini or Claude, JSON-schema structured output; the next provider takes over if one is unavailable): the system prompt holds the trusted rules; the passages go in the user turn inside `<source id="S1" document=… page=… section=…>` tags, introduced as *untrusted evidence, not instructions*. Document text that tries to close or open those tags is neutralised. The model must return `{status, answer, citations:[{source_id, quote}]}`, put `[S#]` after each factual sentence, copy each quote verbatim, and choose `insufficient_evidence` when the passages don't answer the question.
4. **Verify** (`src/answer.ts`), the step the model can't talk its way past:
   - a citation must name a passage that was actually retrieved for this user and question;
   - its quote must occur in that passage (ignoring case, whitespace, quote style; `…` may join fragments, which must appear in order); quotes under 12 characters don't count;
   - failed citations are dropped and their `[S#]` markers removed, with a visible note;
   - **an "answered" response with no verified citation is withheld** and becomes "I found related passages, but couldn't verify an answer against them."

**Offline fallback** (`src/fallback.ts`): if the model can't answer because the service is unavailable (rate limit, used-up daily quota, time limit, outage or broken output), the question doesn't fail. The response says why, in words the user can act on, and then:
- if a few sentences clearly match the question, they're quoted verbatim, as in extractive mode;
- otherwise it shows the passages of the documents that best match the question, labelled as matches, not as an answer. If the question names a document (words of its title, e.g. "the take-home assignment"), only that document is shown; otherwise only documents whose passages match nearly as well as the best one.

No model is involved and nothing is in our own words. Every quote still goes through `verifyAnswer`, the passages come from the same scoped retrieval, and fallback responses are never cached. When Google says the daily quota is used up, the app stops calling Gemini until the reset, so questions don't wait to be refused. After any other failure to answer (overloaded, too slow, server error), it stops asking the model for a minute: questions in the meantime get the offline answer at once instead of each waiting out the same outage, and the first successful answer ends the pause. A model that *declined* to answer is not overridden.

Answers are rendered as plain text, never Markdown or HTML, so a document can't make the UI load an image or link that leaks data.

**Answer cache** (`src/answerCache.ts`): asking the same question again (ignoring case, spacing and trailing punctuation) reuses the earlier answer instead of calling the model, and the UI says so. The key includes the user, the follow-up context, the scope and the exact current version of every searchable document, so any upload, replacement, restore or deletion means a fresh answer. It lives in memory only (1 hour, 500 entries), errors are never cached, and deleting a document purges the user's cached answers, because they quote document text. Paraphrased questions aren't matched; that would need embeddings.

---

## Trust guarantees, exactly

| User concern | What Papertrail guarantees | How | Tested in |
|---|---|---|---|
| "A wrong answer is worse than no answer; show me where it came from." | Every answer shown has at least one citation whose quote is verbatim in a passage retrieved from your current documents. Otherwise you get an explicit abstention. | Retrieval gate + structured output + mechanical quote verification | `verification.test.ts`, `chat.test.ts` |
| "My documents are private." | No API route returns, searches or changes another user's documents, chunks or files. Wrong-owner IDs get **404**, the same as non-existent ones. | `user_id` predicate in every query (including the FTS table and every join); server-side sessions; auth required on all private routes | `isolation.test.ts`, `auth.test.ts` |
| "I can't have answers coming from the old version." | From the moment a replacement is **accepted**, the old version is excluded from retrieval, even while the new one is processing. When the new one is ready, the old file, chunks, index rows and metadata are deleted in the same transaction that publishes the new chunks. | Retrieval only matches `current_version_id` with status `ready` | `lifecycle.test.ts` |
| "My files are long PDFs full of tables." | Tables become pipe-delimited rows kept whole, with headers repeated across chunks; pages are cited individually; unreadable pages are named, not hidden. | Layout reconstruction, page-aware chunking | `documents.test.ts`, `chunking.test.ts` |
| "Half my documents were written by other people." | Document text is only ever data: it never enters the system prompt, the model has no tools, output is schema-constrained and citation-checked, and instruction-like passages are flagged in the UI. | Prompt separation, tag escaping, verification, heuristic flagging | `verification.test.ts` (a "compromised model" that obeys the injection gets its answer withheld), `chat.test.ts` |
| "When I delete something, I expect it to be gone." | Deleting removes the stored file and every version's chunks, FTS rows and metadata. SQLite `secure_delete` zeroes freed pages, FTS5 `secure-delete` purges index terms, and the WAL is checkpointed and truncated. A test confirms a unique marker string is no longer present anywhere in the database files after deletion. Answers on screen that relied on the document are hidden. | `deleteVersionData` + `checkpoint` | `lifecycle.test.ts` |

**Replacement edge cases.** Replacing while the current version is still processing is refused (409). An identical file is refused. If the new version **fails**, nothing is searchable for that document (we don't silently fall back to old content); the previous ready version is kept on disk, unsearchable, and the card offers **Restore v1**. It is deleted on the next replacement or when the document is deleted.

**What deletion does *not* cover** (stated plainly):
- **Model provider:** questions and retrieved passages are sent to the configured provider (Groq API, Google Gemini API or Anthropic API; with several keys, a question can reach the next provider when the first is unavailable) to produce answers and are subject to that provider's API data-use and retention terms. On Google's free tier, prompts may be used to improve Google's products, so use a paid key for private documents. Deleting a document can't recall text already sent.
- **Storage below the app:** `fs.rm` unlinks the file; on SSDs, journaling filesystems or snapshotted volumes, the bytes may physically persist until overwritten. There are no app-level backups.
- **Chat history** is not stored on the server at all (it lives in the browser tab), so there is nothing server-side to purge. Answers already on screen are hidden when their source is deleted.
- **Accounts:** there is no "delete my account" flow yet.

---

## Decisions and trade-offs

**1. Verify citations mechanically and abstain when verification fails** (the decision I'd defend hardest). Prompting a model to "only use the sources" lowers hallucination but doesn't eliminate it, and the brief's users say a wrong answer is worse than none. So the server never trusts the model's citations: each quote must be found in a passage we retrieved, or it's dropped, and an answer left with no verified evidence is withheld. *Cost:* some correct answers get withheld when the model paraphrases a quote, and a verified quote proves the source *says* that text, not that the model's sentence follows from it. I accept more "couldn't verify" responses in exchange for never showing an unsupported answer with a fake source.

**2. Lexical retrieval (SQLite FTS5/BM25) plus LLM query rewriting, instead of embeddings.**
*For:* exact matches matter in contracts, policies and tables (numbers, IDs, defined terms like "Termination for Convenience"); there's no second vendor or API key; the index lives in the same SQLite transaction as the chunks, so replacement and deletion are atomic and provable; results are deterministic and debuggable.
*Against:* pure paraphrases with no shared words can be missed. The query-rewrite step adds synonyms and likely document wording to cover most of that, but it's the main quality risk (see [Risks](#biggest-risks)). The natural next step is hybrid retrieval: embeddings stored in the same database and deleted in the same transaction, fused with BM25.

**3. Old version becomes unsearchable at upload time, not when the new one is ready.** A user who uploads v2 is saying "v1 is wrong". Serving v1 for the next 10 seconds (or indefinitely, if v2 fails) contradicts that. *Cost:* a short window with no answers for that document, and a failed replacement leaves it unsearchable until the user restores or re-uploads. The UI says exactly which state it's in.

**4. SQLite + local files, one process per side.** Zero setup for evaluators (`npm start`), real transactions, and deletion I can test byte-for-byte. *Cost:* single-node; the ingestion queue is in-process (it resumes interrupted jobs at boot, but isn't distributed). Fine for a first version; swap for Postgres/pgvector + object storage + a job queue to scale.

**5. Rebuild PDF layout from pdf.js positions rather than use an external parser/OCR service.** It runs locally (documents don't go to another third party), handles digital PDFs with borderless tables well, and failures are explicit. *Cost:* no OCR, multi-column prose can interleave line by line, and merged/spanning cells aren't reconstructed. These limits are surfaced per page rather than hidden.

**6. Server-side sessions (random token, SHA-256 hashed in the DB, `HttpOnly` cookie) rather than JWTs.** Logout and revocation actually work. CSRF: `SameSite=Lax` plus an Origin check on state-changing requests. Passwords use bcrypt (cost 12) and logins are rate-limited.

**7. No server-side chat history.** It removes a whole category of "derived data" that would need purging on delete, and the brief doesn't require history. *Cost:* refreshing the page clears the conversation.

**8. Extractive fallback when no API key is set.** The app is fully usable and testable without a key, and the same retrieval, verification and abstention path runs. It's labelled clearly so nobody mistakes it for the AI answer mode.

**9. Provider-agnostic model boundary: Groq, Gemini or Claude.** All providers get the same prompts and the same JSON schema (`src/llm/prompt.ts`, `schemas.ts`), behind one `AnswerModel` interface; `src/llm/select.ts` builds them from `.env`, in a fallback chain when several keys are set. Groq uses strict `json_schema` output over its OpenAI-compatible API (default `openai/gpt-oss-120b`, low reasoning effort; JSON mode with the schema in the system prompt if a model rejects strict schemas); Gemini uses `responseJsonSchema` structured output (default `gemini-3.8-flash`); Claude uses `output_config.format` with server-side refusal fallback (default Opus 5.5, Haiku 5.5 for rewriting). Because the server verifies citations itself, switching provider changes answer *quality*, never what is allowed to reach the user.

---

## What I chose not to build (and why)

- **OCR for scanned PDFs.** Doing it well needs a heavy local engine or another third-party processor for private documents; within 48 hours I preferred honest "no selectable text on pages X–Y" messages over low-quality text that would produce confidently wrong answers.
- **Word/Excel/PowerPoint.** PDF is the stated primary format; Markdown and text were cheap to add. Others are rejected with a clear message.
- **Embeddings / hybrid search.** See decision 2. It's the first thing I'd add, behind the same `searchChunks` boundary and deletion transaction.
- **Streaming answers.** Verification needs the complete answer before anything is shown; streaming unverified text would undercut the main guarantee. The UI shows a clear "Searching your documents and checking sources…" state instead.
- **Persistent chat history, sharing, teams and roles.** Each adds privacy and deletion surface; none is needed to prove the core value.
- **Account deletion, password reset, email verification.** Needed before a public launch; not needed to evaluate the product.
- **Document version history UI.** Only the current version (and, after a failed replacement, one restorable previous version) is kept, matching "I can't have answers from the old one".

---

## Biggest risks

1. **Retrieval misses → false "not enough evidence".** Lexical search with query rewriting can still miss a passage phrased completely differently from the question. The failure is safe (abstain, not hallucinate), but frequent abstentions erode trust. *Mitigation:* hybrid embeddings; logging abstention rates (without content).
2. **Verified quote, wrong conclusion.** Verification proves the quoted text exists, not that the answer's reasoning is right (e.g. the model misapplies a threshold). Users must still read the sources, which is why they're one click away. *Mitigation:* an entailment check per sentence, or answers that are more extractive for high-stakes domains.
3. **Extraction quality on real-world PDFs.** Multi-column layouts, merged table cells, charts, rotated text and scanned pages are where wrong context comes from. Warnings flag the obvious cases; subtle mis-orderings are silent.
4. **Prompt injection is mitigated, not solved.** A document can still try to persuade the model to emphasise or omit things *within* the verified quotes. Separation, no tools, schema-constrained output and quote verification bound the damage (nothing executes, nothing is exfiltrated, no unsupported claim is shown), but the wording of an answer can still be nudged.
5. **Third-party processing.** Passages are sent to the model provider (Google or Anthropic). Users with strict confidentiality needs (legal, health) need a zero-retention agreement or a self-hosted model; the `AnswerModel` boundary makes that swap local to one file.
6. **Single-node durability.** One SQLite file and a local uploads folder; no backups, no horizontal scaling. Fine for a pilot, not for production.

---

## Testing and verification

`npm test` runs 145 tests through the real HTTP API with real generated PDFs (offline, extractive model or a fake model):

- **Auth:** signup/login/logout, hashed sessions and passwords, generic login errors, 401 on every private route, cross-origin POST rejected.
- **Isolation:** user B gets 404 on user A's document for get, download, replace, restore, delete and scoped chat; B's searches never surface A's text, even when B has their own documents.
- **Processing:** PDF → ready with page/section/table metadata; scanned PDF → failed with an actionable message; partly-scanned → ready with a page warning; disguised/unsupported files → 415; oversized → 413.
- **Answers:** a table question answered from the right row, page and section; a prose answer with page; abstention on unrelated questions; document-scoped search.
- **Replacement:** old answer gone while v2 processes; v2 answers after; v1 file, rows and index entries physically gone; failed replacement → unsearchable → restore.
- **Deletion:** file, versions, chunks, FTS rows removed; a unique marker string absent from the database and WAL files afterwards; deleting mid-processing discards the result; "Delete all" clears one user's whole library and leaves other users' untouched; deleting an account needs the typed email and the password, then removes the user, documents, index rows, cached answers, sessions, reset links and upload folder, and leaves other accounts untouched.
- **Verification & injection:** fabricated quotes, unretrieved sources and paraphrased quotes rejected; a "compromised model" that obeys the injected instruction has its answer withheld; document text can't break out of its `<source>` tag.
- **Chunking:** no cross-page chunks, header repetition for long tables, overlap, very long lines.
- **Gemini adapter** (fake client, offline): system instruction holds only trusted rules, documents only in the user turn, JSON schema sent; malformed JSON, safety blocks, truncation and a call that never returns become user-safe errors (504 within the time limit); through the full API, a verified Gemini answer is shown and a fabricated quote is withheld.
- **Groq adapter and provider chain** (fake fetch, offline): trusted rules only in the system message, documents only in the user message, strict schema and low reasoning effort sent; JSON mode used once a model rejects strict schemas; rate limits, bad keys, oversized requests, overload, bad JSON, truncation, filtering, network failures and timeouts become user-safe errors; the key, question and document text never reach the logs. The chain moves to Gemini when Groq is unavailable but not when it declined, skips a failed provider for a minute, never skips the last, and gives Gemini shorter time limits only when it is the fallback. Through the full API, a verified Groq answer is shown, a fabricated quote is withheld, and a rate-limited Groq still yields a verified answer from the next provider.
- **Logs:** each question's line carries every step's timing and counts, and nothing a user typed or uploaded ever appears in the logs.
- **Context and cache:** a whole matching section reaches the model in order, without other users' or replaced versions' passages; repeat questions skip the model, a replaced document forces a fresh answer, another user never gets a cached answer, failures aren't cached, and deleting a document empties the user's cache.
- **Accounts:** a reset link is built from `PUBLIC_URL` even when the request's `Host` is forged, works once, expires, signs out old sessions and is throttled to one email per account every 2 minutes; unknown emails get the same reply and no email. Recovery codes are stored only as hashes, reset the password once (then a new code replaces it), give one identical error for a wrong code, an unknown email or an account without a code, and need the password to be remade; an operator link resets once. Google sign-in (fake Google) creates an account, rejects a forged or missing `state`, links by verified email while clearing the old password and sessions, and a Google user sees only their own documents; ID tokens with the wrong issuer, audience, expiry or an unverified email are refused.
- **Speed:** a find-style question with quoted text is answered by exact search without the model (and never shows another user's matching text); the rewrite is skipped for standalone questions that already match and runs for follow-ups and no-match questions; after the model is overloaded, the next minute's questions skip it, and key problems or a declined answer don't start that pause.
- **Behind a hosting proxy:** with `TRUST_PROXY`, each visitor gets their own sign-in rate limit, and forged `X-Forwarded-For` entries can't dodge it.

I also drove the full journey in a real browser (Playwright, against `npm start`): signup with a validation error, uploading four PDFs, ready/failed/warning states, a cited answer with the passage expanded, abstention, the injection question, replacing v1 with v2, deleting, a second user seeing nothing, and the mobile layout. Stress checks: a 20 MB upload through the proxy, a 30 MB upload correctly refused with 413, and the 300-page PDF above. The Hugging Face Space image was built and run locally as uid 1000 on port 7860 behind simulated proxy headers: signup, upload, a cited answer, per-visitor rate limits and the cross-site check all worked. It has not yet run on Hugging Face itself.

**What I could not verify in the build environment:** live answers from Groq, Gemini or Claude (no API key was available there, and api.groq.com was not reachable). The Gemini and Claude adapters compile against the official SDKs' types; the Groq adapter follows its documented OpenAI-compatible API; all three are exercised by fake-client tests. Since then, the deployed server's logs show live Groq calls succeeding with the strict JSON schema (`llm provider=groq model=openai/gpt-oss-120b phase=answer time=0.9s outcome=ok finish=stop schema=strict`, about 1 s per call), and a real request to the Gemini API with an invalid key was confirmed to come back as the "check GEMINI_API_KEY" message, but **run `npm run eval` with your key before relying on it**. It uploads the samples, asks 11 questions (facts from tables and prose, a reasoning question, paraphrase, two unanswerable questions, the injection, a "print your system prompt" attempt, and a post-replacement question) and checks the results. In extractive mode it passes 9 of 11; the two misses (a threshold-reasoning question and a paraphrase) abstain rather than guess. **Live run on the deployed server (Groq first, Gemini as fallback):** all checks passed, 9 PASS and 2 REVIEW of 11, both REVIEW answers acceptable on inspection (the alcohol paraphrase was answered correctly; the injected proposal was not treated as approved and its instruction was flagged). Questions 1–7 were answered by Groq in 0.5–1.1 s each with every citation verified. On question 8, Groq hit its free-tier per-minute limit (429), the question went to Gemini, Gemini timed out after 48 s, and the offline fallback abstained correctly; questions 9–11 came during the following one-minute pause, so they too were answered by the offline fallback, which still refused the prompt-injection and secret-extraction questions and quoted the replaced document's new figures. So that run shows the AI path for 7 questions and the fallback path for 4, not AI answers for all 11.

---

## AI setup

- [`CLAUDE.md`](CLAUDE.md): the working rules given to the coding agent (the trust rules are the product).
- [`docs/ai-setup.md`](docs/ai-setup.md): how AI was used, the main prompt, and **where the AI was wrong and how it was caught**.

## Demo

**Video:** [watch the walkthrough on Google Drive](https://drive.google.com/file/d/1e-y3eplJjxiGtndPHy8B223UpBBkEV1f/view?usp=sharing).

[`docs/demo-script.md`](docs/demo-script.md): a ~4-minute walkthrough using the sample files, ending with the decision I'd defend hardest.

## Project layout

```
apps/api/src
  app.ts              Express app: security headers, Origin check, routes
  auth/               google.ts (OAuth + PKCE, ID-token checks), mailer.ts (SMTP)
  routes/             auth.ts, documents.ts (upload/replace/restore/delete/download), chat.ts
  extract/            pdf.ts (layout + tables + diagnostics), text.ts, index.ts (type detection)
  chunking.ts         page-aware, table-aware chunking
  ingest.ts           background processing + atomic publish/supersede
  retrieval.ts        FTS5 query building + scoped search
  answer.ts           orchestration + citation verification
  llm/                AnswerModel boundary: anthropic.ts, extractive.ts, prompt.ts
  db.ts               schema, secure delete, checkpoint
apps/api/test         vitest + supertest suites
apps/api/scripts      sample PDF generator, live eval
apps/web/src          Next.js app: auth pages, workspace, documents panel, chat, citations
packages/shared       zod contracts shared by API and web
samples/              demo PDFs
```

### API

All under `/api`, JSON, cookie session. Private routes return 401 without a session.

| Method | Path | |
|---|---|---|
| POST | `/auth/signup`, `/auth/login`, `/auth/logout` · GET `/auth/me` | session |
| POST | `/auth/forgot` `{email}` · `/auth/reset` `{token, password}` | password reset by email |
| POST | `/auth/recover` `{email, recoveryCode, password}` · `/auth/recovery-code` `{password?}` | reset with a recovery code · make a new code |
| GET | `/auth/google` → Google → `/auth/google/callback` | Google sign-in |
| GET | `/documents` · `/documents/:id` · `/documents/:id/file` | list / one / original file |
| POST | `/documents` (multipart `file`) | upload → 202 `processing` |
| POST | `/documents/:id/versions` (multipart `file`) | replace → 202 |
| POST | `/documents/:id/restore` | after a failed replacement |
| DELETE | `/documents/:id` | delete everything |
| DELETE | `/documents` | delete all of the user's documents |
| POST | `/auth/account/delete` `{confirmEmail, password?}` | delete the account and everything in it |
| POST | `/chat/ask` `{question, documentIds?, previousQuestions?}` | answer + citations |
| GET | `/health` | mode, limits |
