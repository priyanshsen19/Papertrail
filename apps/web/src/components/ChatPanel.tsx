"use client";

import { useEffect, useRef, useState } from "react";
import type { AskRequest, AskResponse, DocumentSummary } from "@papertrail/shared";
import { ApiRequestError, api } from "@/lib/api";
import { AnswerView } from "./Answer";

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
];

export function ChatPanel({ documents, docsById }: { documents: DocumentSummary[]; docsById: Map<string, DocumentSummary> }) {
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
    <section aria-labelledby="chat-heading" className="flex min-h-0 flex-1 flex-col rounded-xl border border-stone-200 bg-white">
      <h2 id="chat-heading" className="sr-only">
        Ask your documents
      </h2>
      <div ref={listRef} data-scroll-container className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6" aria-live="polite">
        {turns.length === 0 ? (
          <div className="mx-auto max-w-lg py-10 text-center">
            <p className="text-lg font-semibold">Ask a question about your documents</p>
            <p className="mt-2 text-sm text-stone-600">
              Answers use only what your documents say, cite the page they came from, and say so when the documents don’t
              contain the answer.
            </p>
            {ready.length === 0 ? (
              <p className="mt-6 rounded-lg bg-stone-100 p-3 text-sm text-stone-600">
                {processing.length
                  ? "Your documents are still processing. You can ask once one shows Ready."
                  : "Upload a document to get started."}
              </p>
            ) : (
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                {EXAMPLES.map((e) => (
                  <button
                    key={e}
                    type="button"
                    onClick={() => setQuestion(e)}
                    className="rounded-full border border-stone-300 px-3 py-1 text-xs text-stone-700 hover:border-accent hover:text-accent"
                  >
                    {e}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <ol className="space-y-8">
            {turns.map((t) => (
              <li key={t.id}>
                <div className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-accent px-4 py-2 text-sm text-white">
                    <p className="whitespace-pre-wrap">{t.question}</p>
                    {t.scopeLabel && <p className="mt-1 text-xs opacity-80">in “{t.scopeLabel}”</p>}
                  </div>
                </div>
                <div className="mt-3">
                  {t.state === "loading" && (
                    <p className="flex items-center gap-2 text-sm text-stone-500" role="status">
                      <span aria-hidden="true" className="h-3 w-3 animate-spin rounded-full border-2 border-stone-300 border-t-accent" />
                      Searching your documents and checking sources…
                    </p>
                  )}
                  {t.state === "error" && (
                    <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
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
        className="border-t border-stone-200 p-3 sm:p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(question);
        }}
      >
        <div className="mb-2 flex items-center gap-2 text-xs">
          <label htmlFor="scope" className="text-stone-500">
            Search in
          </label>
          <select
            id="scope"
            value={scope}
            onChange={(e) => setScope(e.target.value)}
            className="max-w-[16rem] truncate rounded-md border border-stone-300 bg-white px-2 py-1"
          >
            <option value="all">All ready documents ({ready.length})</option>
            {ready.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-end gap-2">
          <label htmlFor="question" className="sr-only">
            Your question
          </label>
          <textarea
            id="question"
            ref={inputRef}
            rows={2}
            maxLength={2000}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void ask(question);
              }
            }}
            placeholder={ready.length ? "Ask a question… (Enter to send, Shift+Enter for a new line)" : "Upload a document first"}
            className="min-h-[2.75rem] flex-1 resize-none rounded-lg border border-stone-300 px-3 py-2 text-sm"
          />
          <button
            type="submit"
            disabled={busy || question.trim().length < 3}
            className="rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
          >
            Ask
          </button>
        </div>
      </form>
    </section>
  );
}
