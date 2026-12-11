"use client";

import { useEffect, useRef } from "react";

/** Accessible confirmation built on <dialog>: focus is trapped, Esc cancels. */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  destructive = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  children: React.ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
      aria-labelledby="confirm-title"
      className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-xl border border-stone-200 bg-white p-0 shadow-xl"
    >
      <div className="p-5">
        <h2 id="confirm-title" className="text-base font-semibold">
          {title}
        </h2>
        <div className="mt-2 text-sm text-stone-700">{children}</div>
      </div>
      <div className="flex justify-end gap-2 border-t border-stone-100 bg-stone-50 px-5 py-3">
        <button type="button" onClick={onCancel} className="rounded-md px-3 py-1.5 text-sm font-medium hover:bg-stone-200">
          Cancel
        </button>
        <button
          type="button"
          onClick={onConfirm}
          autoFocus
          className={`rounded-md px-3 py-1.5 text-sm font-semibold text-white ${destructive ? "bg-red-700 hover:bg-red-800" : "bg-accent hover:opacity-90"}`}
        >
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
