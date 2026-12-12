"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { HealthResponse, SignupResponse, User } from "@papertrail/shared";
import { rememberNewRecoveryCode } from "./RecoveryCode";
import { ApiRequestError, api } from "@/lib/api";
import { Logo, LogoMark } from "./Logo";

const POINTS = [
  "Answers only from the documents you upload",
  "A source after every claim, checked word for word",
  "Says so when your documents don't have the answer",
];

/** The brand side of the sign-in pages (hidden on small screens). */
function BrandPanel() {
  return (
    <aside className="paper-lines relative hidden flex-col justify-between overflow-hidden bg-accent-deep p-12 text-white lg:flex">
      <Link href="/" aria-label="Papertrail home">
        <Logo small inverted />
      </Link>
      <div>
        <p className="max-w-md font-serif text-4xl font-semibold leading-tight">
          Answers you can <span className="text-marker">trace</span> back to the page.
        </p>
        <ul className="mt-8 space-y-3 text-sm text-white/85">
          {POINTS.map((p) => (
            <li key={p} className="flex items-start gap-3">
              <svg viewBox="0 0 16 16" className="mt-0.5 h-4 w-4 shrink-0 text-marker" aria-hidden="true">
                <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {p}
            </li>
          ))}
        </ul>
      </div>
      <LogoMark className="absolute -bottom-10 -right-10 h-64 w-64 opacity-[0.07]" inverted />
      <p className="text-xs text-white/60">Your documents are visible only to your account.</p>
    </aside>
  );
}

export const inputClass =
  "mt-1.5 w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2.5 text-base shadow-xs sm:text-sm transition-colors placeholder:text-stone-400 hover:border-stone-400 focus:border-accent";
export const primaryButtonClass =
  "w-full rounded-xl bg-accent px-4 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-accent-deep disabled:opacity-60";

/** The sign-in pages' frame: brand panel on wide screens, then the form column. */
export function AuthShell({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-[1fr_1.1fr]">
      <BrandPanel />
      <main className="flex items-center justify-center px-5 py-12">
        <div className="rise w-full max-w-sm">
          <Link href="/" className="mb-10 inline-block lg:hidden" aria-label="Papertrail home">
            <Logo />
          </Link>
          <h1 className="font-serif text-3xl font-semibold tracking-tight text-ink">{title}</h1>
          <p className="mt-2 text-sm text-stone-600">{subtitle}</p>
          {children}
        </div>
      </main>
    </div>
  );
}

/** Which sign-in options the server offers (Google, password reset), so nothing is shown that can't work. */
export function useAuthOptions() {
  const [auth, setAuth] = useState<HealthResponse["auth"] | null>(null);
  useEffect(() => {
    api<HealthResponse>("/health")
      .then((h) => setAuth(h.auth))
      .catch(() => setAuth({ google: false, passwordReset: false }));
  }, []);
  return auth;
}

function GoogleIcon() {
  return (
    <svg viewBox="0 0 48 48" className="h-5 w-5" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

const GOOGLE_ERRORS: Record<string, string> = {
  google: "Google sign-in didn't go through. Please try again, or use your email and password.",
};

export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const options = useAuthOptions();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const isSignup = mode === "signup";

  // /login?error=google after a failed Google round trip.
  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get("error");
    if (code && GOOGLE_ERRORS[code]) setError(GOOGLE_ERRORS[code]);
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFields({});
    try {
      const res = await api<{ user: User } | SignupResponse>(`/auth/${isSignup ? "signup" : "login"}`, {
        method: "POST",
        json: { email, password },
      });
      if ("recoveryCode" in res) rememberNewRecoveryCode(res.recoveryCode);
      router.replace("/app");
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setError(err.message);
        setFields(err.fields ?? {});
      } else {
        setError("Something went wrong. Please try again.");
      }
      setBusy(false);
    }
  }

  const input = inputClass;

  return (
    <AuthShell
      title={isSignup ? "Create your account" : "Welcome back"}
      subtitle={isSignup ? "Upload your first document in under a minute." : "Sign in to ask your documents."}
    >
          {options?.google && (
            <>
              {/* A full page navigation: the API redirects to Google and back. */}
              <a
                href="/api/auth/google"
                className="mt-8 flex w-full items-center justify-center gap-3 rounded-xl border border-stone-300 bg-white px-4 py-3 text-sm font-semibold text-stone-800 shadow-xs transition-colors hover:border-stone-400 hover:bg-stone-50"
              >
                <GoogleIcon />
                Continue with Google
              </a>
              <div className="mt-6 flex items-center gap-3 text-xs text-stone-400" aria-hidden="true">
                <span className="h-px flex-1 bg-stone-200" />
                or with email
                <span className="h-px flex-1 bg-stone-200" />
              </div>
            </>
          )}
          <form onSubmit={submit} noValidate className={options?.google ? "mt-6" : "mt-8"}>
            {error && (
              <p role="alert" className="mb-4 rounded-xl bg-red-50 px-3.5 py-2.5 text-sm text-red-800 ring-1 ring-red-100">
                {error}
              </p>
            )}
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
              aria-invalid={!!fields.email}
              aria-describedby={fields.email ? "email-error" : undefined}
              className={input}
            />
            {fields.email && (
              <p id="email-error" className="mt-1 text-xs text-red-700">
                {fields.email}
              </p>
            )}
            <div className="mt-5 flex items-baseline justify-between">
              <label htmlFor="password" className="block text-sm font-medium text-stone-800">
                Password
              </label>
              {!isSignup && (
                <Link href="/forgot-password" className="text-xs font-semibold text-accent underline-offset-2 hover:underline">
                  Forgot password?
                </Link>
              )}
            </div>
            <input
              id="password"
              type="password"
              autoComplete={isSignup ? "new-password" : "current-password"}
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={!!fields.password}
              aria-describedby={isSignup ? "password-hint" : undefined}
              className={input}
            />
            {isSignup && (
              <p id="password-hint" className={`mt-1.5 text-xs ${fields.password ? "text-red-700" : "text-stone-500"}`}>
                {fields.password ?? "At least 8 characters."}
              </p>
            )}
            <button
              type="submit"
              disabled={busy}
              className={`mt-7 ${primaryButtonClass}`}
            >
              {busy ? "Please wait…" : isSignup ? "Create account" : "Sign in"}
            </button>
          </form>
          <p className="mt-6 text-center text-sm text-stone-600">
            {isSignup ? "Already have an account? " : "New to Papertrail? "}
            <Link href={isSignup ? "/login" : "/signup"} className="font-semibold text-accent underline-offset-2 hover:underline">
              {isSignup ? "Sign in" : "Create an account"}
            </Link>
          </p>
    </AuthShell>
  );
}
