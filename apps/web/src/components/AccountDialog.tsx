"use client";

/**
 * Account panel (opened from the avatar in the header): who you're signed in
 * as, sign out, and permanently deleting the account. Deleting asks for the
 * email typed out, plus the password when the account has one, so a session
 * left open on someone else's screen can't wipe it in one click.
 */
import { useEffect, useRef, useState } from "react";
import type { RecoveryCodeResponse, User } from "@papertrail/shared";
import { RecoveryCodeBox } from "./RecoveryCode";
import { ApiRequestError, api } from "@/lib/api";

const input =
  "mt-1.5 w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2.5 text-base shadow-xs transition-colors placeholder:text-stone-400 focus:border-red-600 sm:text-sm";

export function AccountDialog({
  open,
  user,
  hasPassword,
  hasRecoveryCode,
  onRecoveryCodeMade,
  documentCount,
  onClose,
  onSignOut,
  onDeleted,
}: {
  open: boolean;
  user: User;
  hasPassword: boolean;
  hasRecoveryCode: boolean;
  onRecoveryCodeMade: () => void;
  documentCount: number;
  onClose: () => void;
  onSignOut: () => void;
  onDeleted: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [deleting, setDeleting] = useState(false);
  const [confirmEmail, setConfirmEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  // Recovery code section
  const [making, setMaking] = useState(false);
  const [codePassword, setCodePassword] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [codeBusy, setCodeBusy] = useState(false);
  const [newCode, setNewCode] = useState<string | null>(null);

  async function makeCode(e: React.FormEvent) {
    e.preventDefault();
    setCodeBusy(true);
    setCodeError(null);
    try {
      const res = await api<RecoveryCodeResponse>("/auth/recovery-code", {
        method: "POST",
        json: { password: hasPassword ? codePassword : undefined },
      });
      setNewCode(res.recoveryCode);
      setMaking(false);
      setCodePassword("");
      onRecoveryCodeMade();
    } catch (err) {
      setCodeError(err instanceof ApiRequestError ? (err.fields?.password ?? err.message) : "Something went wrong. Please try again.");
    } finally {
      setCodeBusy(false);
    }
  }

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
    if (!open) {
      setDeleting(false);
      setConfirmEmail("");
      setPassword("");
      setError(null);
      setFields({});
      setMaking(false);
      setCodePassword("");
      setCodeError(null);
      setNewCode(null);
    }
  }, [open]);

  async function remove(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFields({});
    try {
      await api("/auth/account/delete", { method: "POST", json: { confirmEmail, password: hasPassword ? password : undefined } });
      onDeleted();
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setFields(err.fields ?? {});
        if (!err.fields) setError(err.message);
      } else {
        setError("Something went wrong. Please try again.");
      }
      setBusy(false);
    }
  }

  const matches = confirmEmail.trim().toLowerCase() === user.email.toLowerCase();

  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      aria-labelledby="account-title"
      className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-2xl border border-stone-200 bg-white p-0 shadow-xl"
    >
      <div className="p-5">
        <div className="flex items-start justify-between gap-3">
          <h2 id="account-title" className="font-serif text-xl font-semibold text-ink">
            Your account
          </h2>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="-mr-1 -mt-1 rounded-lg p-1.5 text-stone-500 hover:bg-stone-100">
            <svg viewBox="0 0 20 20" className="h-4 w-4" aria-hidden="true">
              <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <div className="mt-4 flex items-center gap-3 rounded-xl bg-stone-50 p-3">
          <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-semibold uppercase text-white">
            {user.email.slice(0, 1)}
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-ink">{user.email}</p>
            <p className="text-xs text-stone-500">{hasPassword ? "Signs in with email and password" : "Signs in with Google"}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onSignOut}
          className="mt-3 w-full rounded-xl border border-stone-300 px-4 py-2.5 text-sm font-semibold text-stone-800 hover:bg-stone-50"
        >
          Sign out
        </button>
      </div>

      <div className="border-t border-stone-100 p-5">
        <h3 className="text-sm font-semibold text-ink">Recovery code</h3>
        {newCode ? (
          <>
            <p className="mt-1 text-sm text-stone-600">Save this now; it won&apos;t be shown again. Any older code no longer works.</p>
            <div className="mt-3">
              <RecoveryCodeBox code={newCode} email={user.email} />
            </div>
          </>
        ) : making ? (
          <form onSubmit={makeCode} noValidate className="mt-1">
            <p className="text-sm text-stone-600">A new code replaces your old one.</p>
            {hasPassword && (
              <>
                <label htmlFor="code-password" className="mt-3 block text-sm font-medium text-stone-800">
                  Your password
                </label>
                <input
                  id="code-password"
                  type="password"
                  autoComplete="current-password"
                  value={codePassword}
                  onChange={(e) => setCodePassword(e.target.value)}
                  className={input.replace("focus:border-red-600", "focus:border-accent")}
                />
              </>
            )}
            {codeError && <p className="mt-1 text-xs text-red-700">{codeError}</p>}
            <div className="mt-3 flex gap-2">
              <button
                type="submit"
                disabled={codeBusy || (hasPassword && !codePassword)}
                className="rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-deep disabled:opacity-50"
              >
                {codeBusy ? "Making…" : "Make new code"}
              </button>
              <button type="button" onClick={() => setMaking(false)} className="rounded-xl px-3 py-2 text-sm font-medium text-stone-600 hover:bg-stone-100">
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <>
            <p className="mt-1 text-sm text-stone-600">
              {hasRecoveryCode
                ? "You have one. It lets you set a new password if you forget yours, without email."
                : "You don't have one yet. Make one so you can get back in if you forget your password."}
            </p>
            <button
              type="button"
              onClick={() => setMaking(true)}
              className="mt-3 rounded-xl border border-stone-300 px-4 py-2 text-sm font-semibold text-stone-800 hover:bg-stone-50"
            >
              {hasRecoveryCode ? "Make a new code…" : "Make a recovery code…"}
            </button>
          </>
        )}
      </div>

      <div className="border-t border-stone-100 bg-red-50/40 p-5">
        {!deleting ? (
          <>
            <h3 className="text-sm font-semibold text-red-800">Delete account</h3>
            <p className="mt-1 text-sm text-stone-600">
              Removes your account
              {documentCount === 0 ? "" : documentCount === 1 ? " and your 1 document" : ` and all ${documentCount} of your documents`} from
              the server for good.
            </p>
            <button
              type="button"
              onClick={() => setDeleting(true)}
              className="mt-3 rounded-xl border border-red-200 bg-white px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50"
            >
              Delete my account…
            </button>
          </>
        ) : (
          <form onSubmit={remove} noValidate>
            <h3 className="text-sm font-semibold text-red-800">Delete your account permanently?</h3>
            <p className="mt-1 text-sm text-stone-700">
              Your account, every document, its extracted text and search index, and your sign-in sessions are removed
              immediately. This can&apos;t be undone.
            </p>
            {error && (
              <p role="alert" className="mt-3 rounded-lg bg-red-100 px-3 py-2 text-sm text-red-800">
                {error}
              </p>
            )}
            <label htmlFor="confirm-email" className="mt-4 block text-sm font-medium text-stone-800">
              Type <span className="font-semibold">{user.email}</span> to confirm
            </label>
            <input
              id="confirm-email"
              type="email"
              autoComplete="off"
              value={confirmEmail}
              onChange={(e) => setConfirmEmail(e.target.value)}
              aria-invalid={!!fields.confirmEmail}
              className={input}
            />
            {fields.confirmEmail && <p className="mt-1 text-xs text-red-700">{fields.confirmEmail}</p>}
            {hasPassword && (
              <>
                <label htmlFor="delete-password" className="mt-4 block text-sm font-medium text-stone-800">
                  Your password
                </label>
                <input
                  id="delete-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  aria-invalid={!!fields.password}
                  className={input}
                />
                {fields.password && <p className="mt-1 text-xs text-red-700">{fields.password}</p>}
              </>
            )}
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => setDeleting(false)}
                disabled={busy}
                className="rounded-xl px-4 py-2.5 text-sm font-medium text-stone-700 hover:bg-stone-100"
              >
                Keep my account
              </button>
              <button
                type="submit"
                disabled={busy || !matches || (hasPassword && !password)}
                className="rounded-xl bg-red-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50"
              >
                {busy ? "Deleting…" : "Delete account permanently"}
              </button>
            </div>
          </form>
        )}
      </div>
    </dialog>
  );
}
