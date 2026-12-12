"use client";

/**
 * "Forgot password" (ask for a link, or use a recovery code) and "Reset
 * password" (use the link).
 *
 * The emailed link carries its token in the URL fragment (#token=…), which
 * browsers never send to a server or in a Referer header. The page reads it,
 * removes it from the address bar, and posts it once.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { RecoverResponse, User } from "@papertrail/shared";
import { ApiRequestError, api } from "@/lib/api";
import { AuthShell, inputClass, primaryButtonClass, useAuthOptions } from "./AuthForm";
import { RecoveryCodeBox } from "./RecoveryCode";

function ErrorNote({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="mb-4 rounded-xl bg-red-50 px-3.5 py-2.5 text-sm text-red-800 ring-1 ring-red-100">
      {children}
    </p>
  );
}

function BackToSignIn() {
  return (
    <p className="mt-6 text-center text-sm text-stone-600">
      <Link href="/login" className="font-semibold text-accent underline-offset-2 hover:underline">
        ← Back to sign in
      </Link>
    </p>
  );
}

export function ForgotPasswordForm() {
  const options = useAuthOptions();
  const [useCode, setUseCode] = useState(false);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/auth/forgot", { method: "POST", json: { email } });
      setSent(true);
    } catch (err) {
      setError(err instanceof ApiRequestError ? (err.fields?.email ?? err.message) : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!options) return null;
  // Without email set up, the recovery code is the way back in.
  if (useCode || !options.passwordReset) {
    return <RecoveryCodeForm initialEmail={email} canUseEmail={options.passwordReset} onUseEmail={() => setUseCode(false)} />;
  }

  if (sent) {
    return (
      <AuthShell title="Check your email" subtitle={`If there's a Papertrail account for ${email}, we've sent it a link.`}>
        <div className="mt-8 rounded-xl bg-accent-soft px-4 py-3.5 text-sm text-accent-deep">
          The link expires in 2 minutes, so open it soon. Nothing there? Check your spam folder; you can send a new link after 2 minutes.
        </div>
        <button type="button" onClick={() => setSent(false)} className="mt-4 text-sm font-semibold text-accent hover:underline">
          Use a different email
        </button>
        <UseCodeLink onClick={() => setUseCode(true)} />
        <BackToSignIn />
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Reset your password" subtitle="Enter your account's email and we'll send you a link to choose a new one.">
      <form onSubmit={submit} noValidate className="mt-8">
        {error && <ErrorNote>{error}</ErrorNote>}
        <label htmlFor="email" className="block text-sm font-medium text-stone-800">
          Email
        </label>
        <input
          id="email"
          type="email"
          autoComplete="email"
          required
          placeholder="you@company.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className={inputClass}
        />
        <button type="submit" disabled={busy || !email} className={`mt-7 ${primaryButtonClass}`}>
          {busy ? "Sending…" : "Send reset link"}
        </button>
      </form>
      <UseCodeLink onClick={() => setUseCode(true)} />
      <BackToSignIn />
    </AuthShell>
  );
}

function UseCodeLink({ onClick }: { onClick: () => void }) {
  return (
    <div className="mt-6 rounded-xl border border-stone-200 bg-white px-4 py-3 text-sm text-stone-600">
      No access to that inbox?{" "}
      <button type="button" onClick={onClick} className="font-semibold text-accent underline-offset-2 hover:underline">
        Use your recovery code instead
      </button>
    </div>
  );
}

/** Email + recovery code + new password. On success, shows the replacement code once. */
function RecoveryCodeForm({ initialEmail, canUseEmail, onUseEmail }: { initialEmail: string; canUseEmail: boolean; onUseEmail: () => void }) {
  const router = useRouter();
  const [email, setEmail] = useState(initialEmail);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<RecoverResponse | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password !== confirm) {
      setError("The two passwords don't match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setDone(await api<RecoverResponse>("/auth/recover", { method: "POST", json: { email, recoveryCode: code, password } }));
    } catch (err) {
      if (err instanceof ApiRequestError) {
        const f = err.fields ?? {};
        setError(f.recoveryCode ?? f.email ?? f.password ?? err.message);
      } else {
        setError("Something went wrong. Please try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <AuthShell title="Password changed" subtitle="You're signed in. Your old recovery code is used up; here's your new one.">
        <div className="mt-8 rounded-xl bg-amber-50 p-4 ring-1 ring-amber-200">
          <p className="mb-3 text-sm font-semibold text-amber-950">Save your new recovery code. It&apos;s shown only now.</p>
          <RecoveryCodeBox code={done.recoveryCode} email={done.user.email} />
        </div>
        <button type="button" onClick={() => router.replace("/app")} className={`mt-6 ${primaryButtonClass}`}>
          I&apos;ve saved it, continue
        </button>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Use your recovery code"
      subtitle="Enter the code you saved when you created your account (or made later from your account panel)."
    >
      <form onSubmit={submit} noValidate className="mt-8">
        {error && <ErrorNote>{error}</ErrorNote>}
        <label htmlFor="email" className="block text-sm font-medium text-stone-800">
          Email
        </label>
        <input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} />
        <label htmlFor="recovery-code" className="mt-5 block text-sm font-medium text-stone-800">
          Recovery code
        </label>
        <input
          id="recovery-code"
          type="text"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder="XXXXX-XXXXX-XXXXX-XXXXX"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          className={`${inputClass} font-mono tracking-wider`}
        />
        <label htmlFor="password" className="mt-5 block text-sm font-medium text-stone-800">
          New password
        </label>
        <input
          id="password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-describedby="password-hint"
          className={inputClass}
        />
        <p id="password-hint" className="mt-1.5 text-xs text-stone-500">
          At least 8 characters.
        </p>
        <label htmlFor="confirm" className="mt-5 block text-sm font-medium text-stone-800">
          Type it again
        </label>
        <input id="confirm" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} className={inputClass} />
        <button type="submit" disabled={busy || !email || !code || !password} className={`mt-7 ${primaryButtonClass}`}>
          {busy ? "Checking…" : "Set new password"}
        </button>
      </form>
      {canUseEmail ? (
        <p className="mt-6 text-center text-sm text-stone-600">
          <button type="button" onClick={onUseEmail} className="font-semibold text-accent underline-offset-2 hover:underline">
            Email me a reset link instead
          </button>
        </p>
      ) : (
        <p className="mt-6 rounded-xl bg-stone-100 px-4 py-3 text-xs text-stone-600">
          No recovery code? Ask whoever runs this Papertrail for a one-time reset link.
        </p>
      )}
      <BackToSignIn />
    </AuthShell>
  );
}

export function ResetPasswordForm() {
  const router = useRouter();
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    const value = new URLSearchParams(window.location.hash.slice(1)).get("token");
    // Keep a token already read: the address bar is cleared after the first
    // read, and React may run this effect twice in development.
    setToken((current) => value ?? current ?? null);
    // Keep the token out of the address bar and history.
    if (value) window.history.replaceState(null, "", window.location.pathname);
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password !== confirm) {
      setError("The two passwords don't match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api<{ user: User }>("/auth/reset", { method: "POST", json: { token, password } });
      router.replace("/app");
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === "invalid_token") setExpired(true);
      else setError(err instanceof ApiRequestError ? (err.fields?.password ?? err.message) : "Something went wrong. Please try again.");
      setBusy(false);
    }
  }

  if (token === null || expired) {
    return (
      <AuthShell title="This link doesn't work" subtitle="Reset links expire after 2 minutes, and each one can be used one time.">
        <Link href="/forgot-password" className={`mt-8 block text-center ${primaryButtonClass}`}>
          Send a new link
        </Link>
        <BackToSignIn />
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Choose a new password" subtitle="You'll be signed in, and signed out everywhere else.">
      <form onSubmit={submit} noValidate className="mt-8">
        {error && <ErrorNote>{error}</ErrorNote>}
        <label htmlFor="password" className="block text-sm font-medium text-stone-800">
          New password
        </label>
        <input
          id="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-describedby="password-hint"
          className={inputClass}
        />
        <p id="password-hint" className="mt-1.5 text-xs text-stone-500">
          At least 8 characters.
        </p>
        <label htmlFor="confirm" className="mt-5 block text-sm font-medium text-stone-800">
          Type it again
        </label>
        <input
          id="confirm"
          type="password"
          autoComplete="new-password"
          required
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          className={inputClass}
        />
        <button type="submit" disabled={busy || !token} className={`mt-7 ${primaryButtonClass}`}>
          {busy ? "Saving…" : "Save and sign in"}
        </button>
      </form>
    </AuthShell>
  );
}
