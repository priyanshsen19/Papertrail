"use client";

/**
 * "Forgot password" (ask for a link) and "Reset password" (use it).
 *
 * The emailed link carries its token in the URL fragment (#token=…), which
 * browsers never send to a server or in a Referer header. The page reads it,
 * removes it from the address bar, and posts it once.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { User } from "@papertrail/shared";
import { ApiRequestError, api } from "@/lib/api";
import { AuthShell, inputClass, primaryButtonClass, useAuthOptions } from "./AuthForm";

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

  if (options && !options.passwordReset) {
    return (
      <AuthShell title="Reset your password" subtitle="Password reset by email isn't set up on this server.">
        <p className="mt-6 text-sm text-stone-600">
          {options.google ? "If you use Google, you can sign in with it instead. " : ""}Otherwise, ask whoever runs this
          Papertrail to reset it for you.
        </p>
        <BackToSignIn />
      </AuthShell>
    );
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
