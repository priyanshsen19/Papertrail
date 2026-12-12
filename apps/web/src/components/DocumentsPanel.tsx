"use client";

import { useRef, useState } from "react";
import type { DeleteAllResponse, DocumentSummary } from "@papertrail/shared";
import { ApiRequestError, api, formatBytes, uploadFile } from "@/lib/api";
import { ConfirmDialog } from "./ConfirmDialog";

interface PendingUpload {
  key: string;
  name: string;
  progress: number;
  error: string | null;
}

const ACCEPT = ".pdf,.md,.markdown,.txt,application/pdf,text/markdown,text/plain";

export function DocumentsPanel({
  documents,
  loaded,
  maxUploadMb,
  onChanged,
}: {
  documents: DocumentSummary[];
  loaded: boolean;
  maxUploadMb: number;
  onChanged: (doc?: DocumentSummary, removedId?: string) => void;
}) {
  const [pending, setPending] = useState<PendingUpload[]>([]);
  const [dragging, setDragging] = useState(false);
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const [deletingAll, setDeletingAll] = useState(false);
  const [deleteAllError, setDeleteAllError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function deleteAll() {
    setConfirmDeleteAll(false);
    setDeletingAll(true);
    setDeleteAllError(null);
    try {
      await api<DeleteAllResponse>("/documents", { method: "DELETE" });
      onChanged();
    } catch (err) {
      setDeleteAllError(err instanceof ApiRequestError ? err.message : "Couldn't delete your documents. Please try again.");
    } finally {
      setDeletingAll(false);
    }
  }

  function precheck(file: File): string | null {
    if (!/\.(pdf|md|markdown|txt)$/i.test(file.name)) {
      return "Unsupported file type. Upload a PDF, Markdown (.md) or text (.txt) file.";
    }
    if (file.size > maxUploadMb * 1024 * 1024) return `This file is over the ${maxUploadMb} MB limit.`;
    if (file.size === 0) return "This file is empty.";
    return null;
  }

  async function startUpload(file: File, replaceId?: string) {
    const key = `${file.name}-${Date.now()}-${Math.random()}`;
    const problem = precheck(file);
    setPending((p) => [...p, { key, name: file.name, progress: 0, error: problem }]);
    if (problem) return;
    try {
      const res = await uploadFile<{ document: DocumentSummary }>(
        replaceId ? `/documents/${replaceId}/versions` : "/documents",
        file,
        (f) => setPending((p) => p.map((u) => (u.key === key ? { ...u, progress: f } : u))),
      );
      setPending((p) => p.filter((u) => u.key !== key));
      onChanged(res.document);
    } catch (err) {
      const message = err instanceof ApiRequestError ? err.message : "Upload failed. Please try again.";
      setPending((p) => p.map((u) => (u.key === key ? { ...u, error: message } : u)));
    }
  }

  function onFiles(files: FileList | null) {
    if (!files) return;
    for (const f of Array.from(files)) void startUpload(f);
  }

  return (
    <section aria-labelledby="docs-heading" className="flex min-h-0 flex-col">
      <div className="flex items-baseline justify-between">
        <h2 id="docs-heading" className="font-serif text-xl font-semibold text-ink">
          Your library
        </h2>
        <div className="flex items-center gap-1.5">
          <span className="rounded-full bg-stone-200/70 px-2 py-0.5 text-xs font-medium text-stone-600">
            {documents.length ? `${documents.length} document${documents.length === 1 ? "" : "s"}` : "Empty"}
          </span>
          {documents.length > 0 && (
            <button
              type="button"
              onClick={() => setConfirmDeleteAll(true)}
              disabled={deletingAll}
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium text-red-700 transition-colors hover:bg-red-50 disabled:opacity-60"
            >
              <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" aria-hidden="true">
                <path d="M4 6h12M8 6V4.5A1 1 0 019 3.5h2a1 1 0 011 1V6m-6.5 0l.7 9.1a1.5 1.5 0 001.5 1.4h4.6a1.5 1.5 0 001.5-1.4L15.5 6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {deletingAll ? "Deleting…" : "Delete all"}
            </button>
          )}
        </div>
      </div>
      {deleteAllError && (
        <p role="alert" className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">
          {deleteAllError}
        </p>
      )}
      <ConfirmDialog
        open={confirmDeleteAll}
        title={`Delete all ${documents.length} document${documents.length === 1 ? "" : "s"}?`}
        confirmLabel="Delete all permanently"
        destructive
        onConfirm={deleteAll}
        onCancel={() => setConfirmDeleteAll(false)}
      >
        Every file in your library, with its extracted text and search index, is removed from the server immediately and will no
        longer be used to answer questions. This can&apos;t be undone.
      </ConfirmDialog>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          onFiles(e.dataTransfer.files);
        }}
        className={`group mt-3 rounded-2xl border-2 border-dashed p-4 text-center transition-colors ${
          dragging ? "border-accent bg-accent-soft" : "border-stone-300 bg-white/70 hover:border-accent/50"
        }`}
      >
        <input
          ref={inputRef}
          id="upload-input"
          type="file"
          accept={ACCEPT}
          multiple
          className="sr-only"
          onChange={(e) => {
            onFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="inline-flex items-center gap-2 rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-accent-deep"
        >
          <svg viewBox="0 0 20 20" className="h-4 w-4" aria-hidden="true">
            <path d="M10 13V4m0 0L6.5 7.5M10 4l3.5 3.5M4 13.5V15a1 1 0 001 1h10a1 1 0 001-1v-1.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Upload documents
        </button>
        <p className="mt-2 text-xs text-stone-500">
          or drop files here · PDF, Markdown, text · up to {maxUploadMb} MB
        </p>
      </div>

      {pending.length > 0 && (
        <ul className="mt-3 space-y-2" aria-label="Uploads in progress">
          {pending.map((u) => (
            <li key={u.key} className="rise rounded-xl border border-stone-200 bg-white p-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-medium">{u.name}</span>
                {u.error && (
                  <button
                    type="button"
                    className="text-xs text-stone-500 underline"
                    onClick={() => setPending((p) => p.filter((x) => x.key !== u.key))}
                  >
                    Dismiss
                  </button>
                )}
              </div>
              {u.error ? (
                <p role="alert" className="mt-1 text-xs text-red-700">
                  {u.error}
                </p>
              ) : (
                <div className="mt-2">
                  <div
                    className="h-1.5 overflow-hidden rounded bg-stone-100"
                    role="progressbar"
                    aria-label={`Uploading ${u.name}`}
                    aria-valuenow={Math.round(u.progress * 100)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <div className="h-full bg-accent transition-all" style={{ width: `${u.progress * 100}%` }} />
                  </div>
                  <p className="mt-1 text-xs text-stone-500">Uploading… {Math.round(u.progress * 100)}%</p>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3 min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1">
        {!loaded ? (
          <p className="py-6 text-center text-sm text-stone-500">Loading documents…</p>
        ) : documents.length === 0 ? (
          <div className="rounded-2xl border border-stone-200 bg-white p-5 text-sm text-stone-600">
            <p className="font-serif text-lg font-semibold text-ink">Start your library</p>
            <p className="mt-1">
              Upload a contract, policy, manual or report. When it shows <strong>Ready</strong>, ask questions about it
              on the right.
            </p>
          </div>
        ) : (
          <ul className="space-y-3">
            {documents.map((d) => (
              <DocumentCard key={d.id} doc={d} onReplace={(f) => startUpload(f, d.id)} onChanged={onChanged} />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** A small file-type tile: PDF, MD or TXT. */
function FileIcon({ filename }: { filename: string }) {
  const ext = (/\.(pdf|md|markdown|txt)$/i.exec(filename)?.[1] ?? "doc").toLowerCase();
  const label = ext === "markdown" ? "MD" : ext.toUpperCase();
  const tone = ext === "pdf" ? "bg-rose-50 text-rose-700 ring-rose-100" : "bg-sky-50 text-sky-700 ring-sky-100";
  return (
    <span aria-hidden="true" className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[10px] font-bold tracking-wide ring-1 ${tone}`}>
      {label}
    </span>
  );
}

function StatusBadge({ status }: { status: DocumentSummary["status"] }) {
  const styles = {
    processing: "bg-amber-50 text-amber-800 ring-amber-200",
    ready: "bg-emerald-50 text-emerald-800 ring-emerald-200",
    failed: "bg-red-50 text-red-800 ring-red-200",
  }[status];
  const label = { processing: "Processing", ready: "Ready", failed: "Failed" }[status];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${styles}`}>
      {status === "processing" && (
        <span aria-hidden="true" className="h-2 w-2 animate-pulse rounded-full bg-amber-500" />
      )}
      {label}
    </span>
  );
}

function DocumentCard({
  doc,
  onReplace,
  onChanged,
}: {
  doc: DocumentSummary;
  onReplace: (file: File) => void;
  onChanged: (doc?: DocumentSummary, removedId?: string) => void;
}) {
  const replaceRef = useRef<HTMLInputElement>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setConfirmDelete(false);
    setBusy(true);
    setError(null);
    try {
      await api(`/documents/${doc.id}`, { method: "DELETE" });
      onChanged(undefined, doc.id);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : "Delete failed. Please try again.");
      setBusy(false);
    }
  }

  async function restore() {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ document: DocumentSummary }>(`/documents/${doc.id}/restore`, { method: "POST" });
      onChanged(res.document);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : "Restore failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const meta = [
    `v${doc.version}`,
    doc.pageCount ? `${doc.pageCount} page${doc.pageCount === 1 ? "" : "s"}` : null,
    formatBytes(doc.sizeBytes),
    doc.status === "ready" ? `${doc.chunkCount} passages` : null,
  ].filter(Boolean);

  return (
    <li
      className="rise rounded-2xl border border-stone-200 bg-white p-4 shadow-xs transition-shadow hover:shadow-[0_8px_24px_-12px_rgb(29_59_51/0.25)]"
      aria-busy={busy}
    >
      <div className="flex items-start justify-between gap-3">
        <FileIcon filename={doc.filename} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-semibold text-ink" title={doc.title}>
            {doc.title}
          </h3>
          <p className="mt-0.5 truncate text-xs text-stone-500" title={doc.filename}>
            {doc.filename}
          </p>
        </div>
        <StatusBadge status={doc.status} />
      </div>
      <p className="mt-2 pl-12 text-xs text-stone-500">{meta.join(" · ")}</p>

      <div aria-live="polite">
        {doc.status === "processing" && (
          <p className="mt-2 text-xs text-stone-600">
            Extracting and indexing text. {doc.version > 1 ? "The previous version is no longer used for answers. " : ""}
            This usually takes a few seconds.
          </p>
        )}
        {doc.status === "failed" && (
          <div className="mt-2 rounded-md bg-red-50 p-2 text-xs text-red-800">
            <p>{doc.error ?? "Processing failed."}</p>
            <p className="mt-1 text-red-700">
              {doc.previousVersion
                ? `Not searchable. Version ${doc.previousVersion.version} (${doc.previousVersion.filename}) is kept but is not used for answers until you restore it.`
                : "This document isn't searchable. Upload a different file with Replace, or delete it."}
            </p>
          </div>
        )}
      </div>
      {doc.warnings.length > 0 && (
        <ul className="mt-2 space-y-1 rounded-md bg-amber-50 p-2 text-xs text-amber-900">
          {doc.warnings.map((w) => (
            <li key={w}>⚠ {w}</li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-red-700">
          {error}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-1 border-t border-stone-100 pt-2.5 text-xs font-medium">
        <input
          ref={replaceRef}
          type="file"
          accept={ACCEPT}
          className="sr-only"
          aria-label={`Choose a new version of ${doc.title}`}
          tabIndex={-1}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) onReplace(f);
          }}
        />
        <button
          type="button"
          disabled={busy || doc.status === "processing"}
          onClick={() => replaceRef.current?.click()}
          className="rounded-lg px-2 py-1 text-accent hover:bg-accent-soft disabled:text-stone-400 disabled:hover:bg-transparent"
          aria-label={`Upload a new version of ${doc.title}`}
        >
          Replace
        </button>
        {doc.status === "ready" && (
          <a
            href={`/api/documents/${doc.id}/file`}
            target="_blank"
            rel="noopener"
            className="rounded-lg px-2 py-1 text-accent hover:bg-accent-soft"
            aria-label={`Open ${doc.title}`}
          >
            Open
          </a>
        )}
        {doc.previousVersion && (
          <button
            type="button"
            disabled={busy}
            onClick={restore}
            className="rounded-lg px-2 py-1 text-accent hover:bg-accent-soft"
          >
            Restore v{doc.previousVersion.version}
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => setConfirmDelete(true)}
          className="ml-auto rounded-lg px-2 py-1 text-stone-500 hover:bg-red-50 hover:text-red-700"
          aria-label={`Delete ${doc.title}`}
        >
          Delete
        </button>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        title={`Delete “${doc.title}”?`}
        confirmLabel="Delete permanently"
        destructive
        onConfirm={remove}
        onCancel={() => setConfirmDelete(false)}
      >
        The file, its extracted text and its search index are removed from the server immediately, and it will no longer be used
        to answer questions. This can't be undone.
      </ConfirmDialog>
    </li>
  );
}
