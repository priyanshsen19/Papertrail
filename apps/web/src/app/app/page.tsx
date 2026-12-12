"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { DocumentListResponse, DocumentSummary, HealthResponse, MeResponse, User } from "@papertrail/shared";
import { AccountDialog } from "@/components/AccountDialog";
import { NewRecoveryCodeBanner } from "@/components/RecoveryCode";
import { ChatPanel } from "@/components/ChatPanel";
import { DocumentsPanel } from "@/components/DocumentsPanel";
import { Logo, LogoMark } from "@/components/Logo";
import { ApiRequestError, api } from "@/lib/api";

export default function Workspace() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [hasPassword, setHasPassword] = useState(true);
  const [hasRecoveryCode, setHasRecoveryCode] = useState(true);
  const [accountOpen, setAccountOpen] = useState(false);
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
    api<MeResponse>("/auth/me")
      .then((r) => {
        setUser(r.user);
        setHasPassword(r.hasPassword);
        setHasRecoveryCode(r.hasRecoveryCode);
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

  // The empty chat's "Upload" button: show the library (on phones it's a
  // separate tab) and open its file picker, in the same tap so the browser
  // allows the picker. flushSync renders the tab before the click.
  // Once something they uploaded this way is ready, take them back to Ask.
  const returnToChat = useRef(false);
  const anyReady = documents.some((d) => d.status === "ready");
  useEffect(() => {
    if (anyReady && returnToChat.current) {
      returnToChat.current = false;
      setTab("chat");
    }
  }, [anyReady]);

  function startUpload() {
    returnToChat.current = true;
    flushSync(() => setTab("docs"));
    document.getElementById("upload-input")?.click();
  }

  async function logout() {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    router.replace("/login");
  }

  if (!user) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-4 p-6 text-sm text-stone-500">
        <LogoMark className="h-10 w-10 animate-pulse" />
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
    // A fixed frame (see .app-frame in globals.css): the page never scrolls;
    // only the document list and the chat scroll, inside their panels.
    <div className="app-frame flex flex-col overflow-clip">
      <header className="flex items-center justify-between gap-3 border-b border-stone-200/80 bg-white/80 px-4 pb-2.5 pt-[max(0.625rem,env(safe-area-inset-top))] backdrop-blur sm:px-6">
        <Link href="/" aria-label="Papertrail home">
          <Logo small />
        </Link>
        <div className="flex items-center gap-1 text-sm sm:gap-2">
          <button
            type="button"
            onClick={() => setAccountOpen(true)}
            title="Your account"
            aria-label="Your account"
            className="inline-flex items-center gap-2 rounded-full border border-transparent p-1 transition-colors hover:border-stone-200 hover:bg-white sm:border-stone-200 sm:bg-white sm:pr-3"
          >
            <span aria-hidden="true" className="flex h-7 w-7 items-center justify-center rounded-full bg-accent text-xs font-semibold uppercase text-white sm:h-6 sm:w-6">
              {user.email.slice(0, 1)}
            </span>
            <span className="hidden max-w-[16rem] truncate text-stone-700 sm:inline">{user.email}</span>
          </button>
          <button type="button" onClick={logout} className="rounded-lg px-2.5 py-1.5 font-medium text-stone-600 hover:bg-stone-100 hover:text-ink">
            Sign out
          </button>
        </div>
      </header>

      <NewRecoveryCodeBanner email={user.email} />

      {health?.mode === "extractive" && (
        <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900" role="note">
          <strong>Extractive mode:</strong>{" "}
          <span className="sm:hidden">answers are matching passages quoted verbatim (no AI model configured).</span>
          <span className="hidden sm:inline">
            no AI model is configured on the server, so answers are the closest matching passages quoted verbatim. Set{" "}
            <code>GEMINI_API_KEY</code> or <code>ANTHROPIC_API_KEY</code> to get written answers (still citation-checked).
          </span>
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
      <div className="flex gap-1 border-b border-stone-200 bg-white px-3 py-2 lg:hidden" role="tablist" aria-label="View">
        {(["chat", "docs"] as const).map((t) => (
          <button
            key={t}
            role="tab"
            type="button"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`flex flex-1 items-center justify-center gap-2 rounded-lg py-2 text-sm font-semibold transition-colors ${
              tab === t ? "bg-accent-soft text-accent" : "text-stone-500 hover:bg-stone-100"
            }`}
          >
            {t === "chat" ? "Ask" : "Library"}
            {t === "docs" && (
              <span className={`rounded-full px-1.5 text-xs ${tab === t ? "bg-white text-accent" : "bg-stone-100 text-stone-600"}`}>
                {documents.length}
              </span>
            )}
          </button>
        ))}
      </div>

      <main className="flex min-h-0 flex-1 gap-5 sm:p-5 lg:grid lg:grid-cols-[22rem_1fr] lg:grid-rows-[minmax(0,1fr)]">
        <div className={`${tab === "docs" ? "flex" : "hidden"} min-h-0 w-full flex-col px-3 pt-3 sm:p-0 lg:flex`}>
          <DocumentsPanel documents={documents} loaded={loaded} maxUploadMb={health?.maxUploadMb ?? 25} onChanged={onChanged} />
        </div>
        <div className={`${tab === "chat" ? "flex" : "hidden"} min-h-0 w-full flex-col lg:flex`}>
          <ChatPanel documents={documents} docsById={docsById} onUpload={startUpload} />
        </div>
      </main>

      <AccountDialog
        open={accountOpen}
        user={user}
        hasPassword={hasPassword}
        hasRecoveryCode={hasRecoveryCode}
        onRecoveryCodeMade={() => setHasRecoveryCode(true)}
        documentCount={documents.length}
        onClose={() => setAccountOpen(false)}
        onSignOut={logout}
        onDeleted={() => router.replace("/?deleted=1")}
      />
    </div>
  );
}
