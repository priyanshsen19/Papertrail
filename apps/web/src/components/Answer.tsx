"use client";

import { Fragment, useState } from "react";
import type { AskResponse, Citation, DocumentSummary } from "@papertrail/shared";
import { LogoMark } from "./Logo";

/** Render plain-text answer, turning [S1] / [S1, S2] markers into citation buttons. */
function AnswerText({ text, onCite }: { text: string; onCite: (label: string) => void }) {
  const parts = text.split(/(\[S\d+(?:,\s*S\d+)*\])/g);
  return (
    <p className="whitespace-pre-wrap leading-[1.75]">
      {parts.map((part, i) => {
        const m = part.match(/^\[(S\d+(?:,\s*S\d+)*)\]$/);
        if (!m) return <Fragment key={i}>{part}</Fragment>;
        return (
          <Fragment key={i}>
            {m[1]!.split(/,\s*/).map((label) => (
              <button
                key={label}
                type="button"
                onClick={() => onCite(label)}
                className="mx-0.5 inline-flex -translate-y-px items-center rounded-md bg-marker/70 px-1.5 text-[11px] font-bold text-ink ring-1 ring-marker-deep/40 transition-colors hover:bg-accent hover:text-white hover:ring-accent"
                aria-label={`Show source ${label}`}
              >
                {label}
              </button>
            ))}
          </Fragment>
        );
      })}
    </p>
  );
}

function location(c: Citation): string {
  const bits: string[] = [];
  if (c.pageStart !== null) bits.push(c.pageEnd && c.pageEnd !== c.pageStart ? `pp. ${c.pageStart}–${c.pageEnd}` : `p. ${c.pageStart}`);
  if (c.section) bits.push(`§ ${c.section}`);
  return bits.join(" · ");
}

/** The passage with the quoted fragments highlighted. */
function Highlighted({ passage, quote }: { passage: string; quote: string }) {
  const fragments = quote
    .split(/\s*(?:…|\.\.\.)\s*/)
    .map((f) => f.trim())
    .filter((f) => f.length >= 4);
  const ranges: [number, number][] = [];
  const lower = passage.toLowerCase().replace(/\s/g, " ");
  for (const f of fragments) {
    // Tolerate whitespace differences when locating the fragment.
    const pattern = f
      .toLowerCase()
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\s+/g, "\\s+");
    const m = new RegExp(pattern).exec(lower);
    if (m) ranges.push([m.index, m.index + m[0].length]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const out: React.ReactNode[] = [];
  let pos = 0;
  ranges.forEach(([s, e], i) => {
    if (s < pos) return;
    out.push(passage.slice(pos, s));
    out.push(
      <mark key={i} className="rounded-sm bg-marker px-0.5 text-ink">
        {passage.slice(s, e)}
      </mark>,
    );
    pos = e;
  });
  out.push(passage.slice(pos));
  return <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-stone-700">{out}</pre>;
}

function CitationCard({
  c,
  doc,
  open,
  onToggle,
}: {
  c: Citation;
  doc: DocumentSummary | undefined;
  open: boolean;
  onToggle: () => void;
}) {
  const deleted = !doc;
  const replaced = doc && doc.version !== c.version;
  const panelId = `cite-${c.label}-${c.documentId}`;
  return (
    <li
      id={`${panelId}-card`}
      className={`rounded-xl border bg-white transition-colors ${open ? "border-accent/40 shadow-sm" : "border-stone-200 hover:border-stone-300"}`}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={panelId}
        className="flex w-full items-start gap-3 p-3 text-left"
      >
        <span className="mt-0.5 rounded-md bg-marker/70 px-1.5 text-[11px] font-bold text-ink ring-1 ring-marker-deep/40">{c.label}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">
            {c.documentTitle} <span className="font-normal text-stone-500">v{c.version}</span>
          </span>
          <span className="block text-xs text-stone-500">{location(c) || "Location unknown"}</span>
          {deleted ? (
            <span className="mt-1 block text-xs italic text-stone-500">
              This document has been deleted, so its excerpt is no longer shown.
            </span>
          ) : (
            <span className="mt-1.5 block border-l-2 border-marker-deep pl-3 font-serif text-[0.95rem] italic leading-relaxed text-stone-800">
              “{c.quote}”
            </span>
          )}
        </span>
        <span aria-hidden="true" className="text-stone-400">
          {open ? "▴" : "▾"}
        </span>
      </button>
      {(replaced || c.containsInstructionLikeText) && !deleted && (
        <div className="space-y-1 px-3 pb-2 text-xs">
          {replaced && (
            <p className="rounded bg-amber-50 px-2 py-1 text-amber-900">
              This document has since been replaced (now v{doc.version}). Ask again for an answer from the current version.
            </p>
          )}
          {c.containsInstructionLikeText && (
            <p className="rounded bg-orange-50 px-2 py-1 text-orange-900">
              This passage contains text that looks like instructions to an AI. It was treated as document content and not
              followed.
            </p>
          )}
        </div>
      )}
      {open && !deleted && (
        <div id={panelId} className="rounded-b-xl border-t border-stone-100 bg-stone-50/80 p-3">
          <p className="mb-2 text-xs font-medium text-stone-500">Full retrieved passage</p>
          <Highlighted passage={c.passage} quote={c.quote} />
          {!replaced && doc?.mimeType === "application/pdf" && c.pageStart !== null && (
            <a
              href={`/api/documents/${c.documentId}/file#page=${c.pageStart}`}
              target="_blank"
              rel="noopener"
              className="mt-2 inline-block text-xs font-medium text-accent underline underline-offset-2"
            >
              Open page {c.pageStart} of the PDF ↗
            </a>
          )}
        </div>
      )}
    </li>
  );
}

export function AnswerView({ response, docsById }: { response: AskResponse; docsById: Map<string, DocumentSummary> }) {
  const [openLabel, setOpenLabel] = useState<string | null>(null);
  const insufficient = response.status === "insufficient_evidence";
  // Deleting a document must also remove what was derived from it on screen.
  const reliesOnDeleted = response.citations.some((c) => !docsById.has(c.documentId));

  function cite(label: string) {
    setOpenLabel(label);
    const c = response.citations.find((x) => x.label === label);
    const card = c ? document.getElementById(`cite-${c.label}-${c.documentId}-card`) : null;
    // Scroll the chat list only (scrollIntoView would move the page in Safari).
    const box = card?.closest<HTMLElement>("[data-scroll-container]");
    if (card && box) {
      const r = card.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      if (r.top < b.top) box.scrollBy({ top: r.top - b.top - 8, behavior: "smooth" });
      else if (r.bottom > b.bottom) box.scrollBy({ top: r.bottom - b.bottom + 8, behavior: "smooth" });
    }
  }

  if (reliesOnDeleted) {
    return (
      <div className="rounded-xl border border-dashed border-stone-300 p-3 text-sm text-stone-600">
        This answer used a document you have since deleted, so it’s no longer shown. Ask again to search your remaining
        documents.
      </div>
    );
  }

  const related = insufficient && response.fallback !== null && response.citations.length > 0;

  const verifiedCount = response.citations.length;
  return (
    <div className="flex gap-3 sm:gap-4">
      <div aria-hidden="true" className="flex w-6 shrink-0 flex-col items-center">
        <LogoMark className="h-6 w-6" />
        <div className="trail mt-2 w-2 flex-1 rounded-full" />
      </div>
      <div className="min-w-0 flex-1">
      {!insufficient && verifiedCount > 0 && (
        <p className="mb-2 inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800 ring-1 ring-emerald-200">
          <svg viewBox="0 0 16 16" className="h-3 w-3" aria-hidden="true">
            <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {verifiedCount} source{verifiedCount === 1 ? "" : "s"} verified against your documents
        </p>
      )}
      {response.fallback && (
        <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-950">
          <p className="font-semibold">The AI couldn’t answer this right now.</p>
          <p className="mt-1">{response.fallback}</p>
          <p className="mt-1 text-amber-900">
            Below is what matches your question in your documents, quoted exactly. Nothing here was written by AI.
          </p>
        </div>
      )}
      {related ? (
        <p className="whitespace-pre-wrap text-[0.95rem] leading-relaxed text-stone-900">{response.answer}</p>
      ) : insufficient ? (
        <div className="rounded-xl border border-stone-200 bg-stone-50 p-3.5">
          <p className="text-sm font-semibold text-stone-800">I couldn’t find enough evidence to answer this.</p>
          <p className="mt-1 text-sm text-stone-700">{response.answer}</p>
        </div>
      ) : (
        <div className="text-[0.975rem] text-stone-900">
          {response.mode === "search" && (
            <p className="mb-2 text-xs font-medium text-stone-500">Exact text search, no AI needed. Open a source to see it in place:</p>
          )}
          {response.mode === "extractive" && (
            <p className="mb-2 text-xs font-medium text-stone-500">
              {response.fallback
                ? "Closest matching sentences (quoted verbatim):"
                : "Closest matching passages (quoted verbatim — no AI model is configured):"}
            </p>
          )}
          <AnswerText text={response.answer} onCite={cite} />
        </div>
      )}

      {response.notes.length > 0 && (
        <ul className="mt-3 space-y-1">
          {response.notes.map((n) => (
            <li key={n} className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
              ⚠ {n}
            </li>
          ))}
        </ul>
      )}

      {response.citations.length > 0 && (
        <div className="mt-4">
          <h4 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-stone-500">
            {related ? "Matching passages" : insufficient ? "Related passages (not enough to answer)" : "Sources"}
          </h4>
          <ul className="mt-2 space-y-2">
            {response.citations.map((c) => (
              <CitationCard
                key={c.label}
                c={c}
                doc={docsById.get(c.documentId)}
                open={openLabel === c.label}
                onToggle={() => setOpenLabel(openLabel === c.label ? null : c.label)}
              />
            ))}
          </ul>
        </div>
      )}
      <p className="mt-3 text-xs text-stone-400">
        Searched {response.searchedDocuments} ready document{response.searchedDocuments === 1 ? "" : "s"}.
        {response.cached && " Reused a recent answer to the same question; your documents haven't changed since."}
      </p>
      </div>
    </div>
  );
}
