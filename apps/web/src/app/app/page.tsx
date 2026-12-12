"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { DocumentListResponse, DocumentSummary, HealthResponse, User } from "@papertrail/shared";
import { ChatPanel } from "@/components/ChatPanel";
import { DocumentsPanel } from "@/components/DocumentsPanel";
import { Logo } from "@/components/Logo";
import { ApiRequestError, api } from "@/lib/api";

export default function Workspace() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<"docs" | "chat">("chat");

  const refresh = useCallback(async () => {
    try {
      const res = await api<DocumentListResponse>("/documents");
      setDocuments(res.documents);
      setLoaded(true);
      setLoadError(null);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) router.replace("/login");
      else setLoadError(err instanceof ApiRequestError ? err.message : "Couldn't load your documents.");
    }
  }, [router]);

  useEffect(() => {
    api<{ user: User }>("/auth/me")
      .then((r) => {
        setUser(r.user);
        void refresh();
      })
      .catch((err) => {
        if (err instanceof ApiRequestError && err.status === 401) router.replace("/login");
        else setLoadError(err instanceof ApiRequestError ? err.message : "Couldn't reach the server.");
      });
    api<HealthResponse>("/health").then(setHealth).catch(() => {});
  }, [refresh, router]);

  // Poll while anything is processing.
  const anyProcessing = documents.some((d) => d.status === "processing");
  useEffect(() => {
    if (!anyProcessing) return;
    const t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  }, [anyProcessing, refresh]);

  const docsById = useMemo(() => new Map(documents.map((d) => [d.id, d])), [documents]);

  function onChanged(doc?: DocumentSummary, removedId?: string) {
    if (doc) setDocuments((ds) => [doc, ...ds.filter((d) => d.id !== doc.id)]);
    if (removedId) setDocuments((ds) => ds.filter((d) => d.id !== removedId));
    void refresh();
  }

  async function logout() {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    router.replace("/login");
  }

  if (!user) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6 text-sm text-stone-500">
        {loadError ? (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-800">
            {loadError}
          </p>
        ) : (
          "Loading…"
        )}
      </main>
    );
  }

  return (
    // The page itself never scrolls (overflow: clip also blocks programmatic
    // scrolling); only the document list and the chat scroll, inside their panels.
    <div className="flex h-dvh flex-col overflow-clip">
      <header className="flex items-center justify-between gap-3 border-b border-stone-200 bg-white px-4 py-3">
        <Logo small />
        <div className="flex items-center gap-3 text-sm">
          <span className="hidden truncate text-stone-600 sm:inline" title={user.email}>
            {user.email}
          </span>
          <button type="button" onClick={logout} className="rounded-md px-2 py-1 font-medium text-stone-700 hover:bg-stone-100">
            Sign out
          </button>
        </div>
      </header>

      {health?.mode === "extractive" && (
        <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900" role="note">
          <strong>Extractive mode:</strong> no AI model is configured on the server, so answers are the closest matching
          passages quoted verbatim. Set <code>GEMINI_API_KEY</code> or <code>ANTHROPIC_API_KEY</code> to get written answers (still citation-checked).
        </div>
      )}
      {loadError && (
        <div role="alert" className="border-b border-red-200 bg-red-50 px-4 py-2 text-xs text-red-800">
          {loadError}{" "}
          <button type="button" className="underline" onClick={refresh}>
            Retry
          </button>
        </div>
      )}

      {/* Mobile: switch between documents and chat. */}
      <div className="flex border-b border-stone-200 bg-white lg:hidden" role="tablist" aria-label="View">
        {(["chat", "docs"] as const).map((t) => (
          <button
            key={t}
            role="tab"
            type="button"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`flex-1 py-2 text-sm font-medium ${tab === t ? "border-b-2 border-accent text-accent" : "text-stone-500"}`}
          >
            {t === "chat" ? "Ask" : `Documents (${documents.length})`}
          </button>
        ))}
      </div>

      <main className="flex min-h-0 flex-1 gap-4 p-4 lg:grid lg:grid-cols-[22rem_1fr] lg:grid-rows-[minmax(0,1fr)]">
        <div className={`${tab === "docs" ? "flex" : "hidden"} min-h-0 w-full flex-col lg:flex`}>
          <DocumentsPanel documents={documents} loaded={loaded} maxUploadMb={health?.maxUploadMb ?? 25} onChanged={onChanged} />
        </div>
        <div className={`${tab === "chat" ? "flex" : "hidden"} min-h-0 w-full flex-col lg:flex`}>
          <ChatPanel documents={documents} docsById={docsById} />
        </div>
      </main>
    </div>
  );
}
