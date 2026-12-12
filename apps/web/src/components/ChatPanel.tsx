"use client";

import { useEffect, useRef, useState } from "react";
import type { AskRequest, AskResponse, DocumentSummary } from "@papertrail/shared";
import { ApiRequestError, api } from "@/lib/api";
import { AnswerView } from "./Answer";
import { LogoMark } from "./Logo";

interface Turn {
  id: number;
  question: string;
  scopeLabel: string | null;
  state: "loading" | "done" | "error";
  response?: AskResponse;
  error?: string;
}

const EXAMPLES = [
  "What are the termination conditions?",
  "Summarise the pricing table.",
  "Who has to approve this, and above what amount?",
  'Find "termination for convenience"',
];

export function ChatPanel({
  documents,
  docsById,
  onUpload,
}: {
  documents: DocumentSummary[];
  docsById: Map<string, DocumentSummary>;
  /** Opens the file picker (and, on phones, shows the library). */
  onUpload: () => void;
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState("");
  const [scope, setScope] = useState<string>("all");
  const nextId = useRef(1);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const ready = documents.filter((d) => d.status === "ready");
  const processing = documents.filter((d) => d.status === "processing");
  const busy = turns.some((t) => t.state === "loading");

  // If the scoped document disappears, fall back to all documents.
  useEffect(() => {
    if (scope !== "all" && !docsById.has(scope)) setScope("all");
  }, [scope, docsById]);

  useEffect(() => {
    // After layout, so the newly rendered answer is fully in view. Scroll only
    // the chat list: scrollIntoView would also scroll the page itself in Safari.
    requestAnimationFrame(() => {
      const list = listRef.current;
      if (list) list.scrollTop = list.scrollHeight;
    });
  }, [turns]);

  async function ask(q: string) {
    const text = q.trim();
    if (text.length < 3 || busy) return;
    const id = nextId.current++;
    const scopeDoc = scope === "all" ? null : docsById.get(scope);
    setTurns((t) => [...t, { id, question: text, scopeLabel: scopeDoc?.title ?? null, state: "loading" }]);
    setQuestion("");
    const body: AskRequest = {
      question: text,
      documentIds: scopeDoc ? [scopeDoc.id] : undefined,
      previousQuestions: turns.slice(-3).map((t) => t.question),
    };
    try {
      const response = await api<AskResponse>("/chat/ask", { method: "POST", json: body });
      setTurns((t) => t.map((x) => (x.id === id ? { ...x, state: "done", response } : x)));
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) {
        window.location.href = "/login";
        return;
      }
      const error = err instanceof ApiRequestError ? err.message : "Something went wrong. Please try again.";
      setTurns((t) => t.map((x) => (x.id === id ? { ...x, state: "error", error } : x)));
    } finally {
      inputRef.current?.focus();
    }
  }

  return (
    <section
      aria-labelledby="chat-heading"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-white sm:rounded-2xl sm:border sm:border-stone-200 sm:shadow-[0_12px_40px_-24px_rgb(29_59_51/0.3)]"
    >
      <h2 id="chat-heading" className="sr-only">
        Ask your documents
      </h2>
      <div ref={listRef} data-scroll-container className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5 sm:px-8 sm:py-6" aria-live="polite">
        {turns.length === 0 ? (
          <div className="rise mx-auto flex min-h-full max-w-xl flex-col items-center justify-center py-6 text-center sm:py-10">
            <div className="relative">
              <div aria-hidden="true" className="absolute inset-0 -z-10 scale-150 rounded-full bg-accent-soft blur-xl" />
              <LogoMark className="h-12 w-12 sm:h-14 sm:w-14" />
            </div>
            <p className="mt-5 font-serif text-[1.75rem] font-semibold leading-tight sm:mt-6 sm:text-3xl tracking-tight text-ink">
              What would you like to <span className="marker">know</span>?
            </p>
            <p className="mt-3 text-sm leading-relaxed text-stone-600">
              Answers come only from your documents, with the page each one came from. When your documents don’t say,
              you’ll hear that instead of a guess.
            </p>
            {ready.length === 0 ? (
              processing.length ? (
                <p className="mt-6 flex items-center gap-2 rounded-xl bg-stone-100 px-4 py-3 text-sm text-stone-600" role="status">
                  <span aria-hidden="true" className="h-2 w-2 animate-pulse rounded-full bg-accent" />
                  Reading your documents… You can ask as soon as one shows Ready.
                </p>
              ) : (
                <div className="mt-7 flex w-full flex-col items-center">
                  <button
                    type="button"
                    onClick={onUpload}
                    className="inline-flex w-full max-w-xs items-center justify-center gap-2 rounded-xl bg-accent px-5 py-3.5 text-base font-semibold text-white shadow-sm transition-colors hover:bg-accent-deep sm:w-auto sm:text-sm"
                  >
                    <svg viewBox="0 0 20 20" className="h-5 w-5" aria-hidden="true">
                      <path d="M10 13V4m0 0L6.5 7.5M10 4l3.5 3.5M4 13.5V15a1 1 0 001 1h10a1 1 0 001-1v-1.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    {documents.length ? "Upload a document" : "Upload your first document"}
                  </button>
                  <p className="mt-2.5 text-xs text-stone-500">PDF, Markdown or text. Then ask anything about it.</p>
                </div>
              )
            ) : (
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                {EXAMPLES.map((e) => (
                  <button
                    key={e}
                    type="button"
                    onClick={() => setQuestion(e)}
                    className="rounded-full border border-stone-200 bg-white px-3.5 py-1.5 text-xs text-stone-700 shadow-xs transition-colors hover:border-accent hover:bg-accent-soft hover:text-accent"
                  >
                    {e}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <ol className="mx-auto max-w-3xl space-y-10">
            {turns.map((t) => (
              <li key={t.id} className="rise">
                <div className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-br-md bg-accent px-4 py-2.5 text-sm text-white shadow-sm">
                    <p className="whitespace-pre-wrap">{t.question}</p>
                    {t.scopeLabel && <p className="mt-1 text-xs opacity-80">in “{t.scopeLabel}”</p>}
                  </div>
                </div>
                <div className="mt-4">
                  {t.state === "loading" && (
                    <div className="flex items-center gap-3 text-sm text-stone-500" role="status">
                      <span aria-hidden="true" className="flex gap-1">
                        {[0, 1, 2].map((i) => (
                          <span
                            key={i}
                            className="h-1.5 w-1.5 animate-bounce rounded-full bg-accent"
                            style={{ animationDelay: `${i * 120}ms` }}
                          />
                        ))}
                      </span>
                      Following the trail through your documents and checking every source…
                    </div>
                  )}
                  {t.state === "error" && (
                    <div role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800 ring-1 ring-red-100">
                      <p>{t.error}</p>
                      <button type="button" onClick={() => ask(t.question)} className="mt-1 text-xs font-medium underline">
                        Try again
                      </button>
                    </div>
                  )}
                  {t.state === "done" && t.response && <AnswerView response={t.response} docsById={docsById} />}
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>

      <form
        className="pb-safe border-t border-stone-100 bg-stone-50/60 px-3 pt-2.5 sm:px-6 sm:pb-5"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(question);
        }}
      >
        <div className="mx-auto max-w-3xl">
          <div className="mb-2 flex items-center gap-2 text-xs">
            <label htmlFor="scope" className="text-stone-500">
              Searching
            </label>
            <select
              id="scope"
              value={scope}
              onChange={(e) => setScope(e.target.value)}
              className="min-w-0 max-w-[18rem] flex-1 truncate rounded-full border border-stone-200 bg-white px-3 py-1 text-base font-medium text-stone-700 sm:flex-none sm:text-xs"
            >
              <option value="all">All ready documents ({ready.length})</option>
              {ready.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end gap-2 rounded-2xl border border-stone-300 bg-white p-1.5 pl-4 shadow-xs transition-colors focus-within:border-accent">
            <label htmlFor="question" className="sr-only">
              Your question
            </label>
            <textarea
              id="question"
              ref={inputRef}
              rows={1}
              maxLength={2000}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void ask(question);
                }
              }}
              placeholder={ready.length ? "Ask anything about your documents…" : "Upload a document first"}
              className="min-h-[2.75rem] min-w-0 flex-1 resize-none bg-transparent py-2 text-base outline-none focus-visible:outline-none sm:text-sm"
            />
            <button
              type="submit"
              disabled={busy || question.trim().length < 3}
              aria-label="Ask"
              className="flex h-10 items-center gap-1.5 rounded-xl bg-accent px-4 text-sm font-semibold text-white transition-colors hover:bg-accent-deep disabled:bg-stone-300"
            >
              Ask
              <svg viewBox="0 0 20 20" className="h-4 w-4" aria-hidden="true">
                <path d="M4 10h11m0 0l-4.5-4.5M15 10l-4.5 4.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
          <p className="mt-1.5 hidden text-center text-[11px] text-stone-400 sm:block">
            Enter to send · Shift+Enter for a new line · Put exact text in &quot;quotes&quot; to find where it appears, instantly
          </p>
        </div>
      </form>
    </section>
  );
}
