"use client";

/**
 * Showing a recovery code (it's displayed once, then only its hash exists on
 * the server). A code just created at signup is handed from the sign-up form
 * to the workspace in memory, never through the URL or storage.
 */
import { useEffect, useState } from "react";

let justCreated: string | null = null;
/** Called by the sign-up form with the code from the server. */
export function rememberNewRecoveryCode(code: string) {
  justCreated = code;
}
/** Read once by the workspace, then forgotten. */
export function takeNewRecoveryCode(): string | null {
  const code = justCreated;
  justCreated = null;
  return code;
}

export function RecoveryCodeBox({ code, email }: { code: string; email: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  function download() {
    const text = `Papertrail recovery code for ${email}\n\n${code}\n\nUse it on the sign-in page: Forgot password? → Use a recovery code.\nIt works once; you'll get a new one when you use it.\n`;
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "papertrail-recovery-code.txt";
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <p className="select-all rounded-xl border border-dashed border-accent/40 bg-white px-4 py-3 text-center font-mono text-lg font-semibold tracking-wider text-ink">
        {code}
      </p>
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          onClick={() => navigator.clipboard?.writeText(code).then(() => setCopied(true))}
          className="flex-1 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-700 hover:bg-stone-50"
        >
          {copied ? "Copied ✓" : "Copy"}
        </button>
        <button
          type="button"
          onClick={download}
          className="flex-1 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-700 hover:bg-stone-50"
        >
          Download
        </button>
      </div>
    </div>
  );
}

/** Shown in the workspace right after signup, until the user says they've saved it. */
export function NewRecoveryCodeBanner({ email }: { email: string }) {
  const [code, setCode] = useState<string | null>(null);
  useEffect(() => setCode((c) => c ?? takeNewRecoveryCode()), []);
  if (!code) return null;
  return (
    <div role="region" aria-label="Your recovery code" className="border-b border-amber-200 bg-amber-50 px-4 py-3">
      <div className="mx-auto flex max-w-3xl flex-col gap-3 sm:flex-row sm:items-center">
        <div className="text-sm text-amber-950 sm:flex-1">
          <p className="font-semibold">Save your recovery code</p>
          <p className="mt-0.5 text-amber-900/90">
            If you forget your password, this code lets you set a new one. It&apos;s shown only now.
          </p>
        </div>
        <div className="sm:w-80">
          <RecoveryCodeBox code={code} email={email} />
        </div>
        <button
          type="button"
          onClick={() => setCode(null)}
          className="rounded-lg bg-amber-900 px-3 py-2 text-sm font-semibold text-white hover:bg-amber-950"
        >
          I&apos;ve saved it
        </button>
      </div>
    </div>
  );
}
