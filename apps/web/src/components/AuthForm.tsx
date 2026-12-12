"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { User } from "@papertrail/shared";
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

export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const isSignup = mode === "signup";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFields({});
    try {
      await api<{ user: User }>(`/auth/${isSignup ? "signup" : "login"}`, {
        method: "POST",
        json: { email, password },
      });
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

  const input =
    "mt-1.5 w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2.5 text-base shadow-xs sm:text-sm transition-colors placeholder:text-stone-400 hover:border-stone-400 focus:border-accent";

  return (
    <div className="grid min-h-screen lg:grid-cols-[1fr_1.1fr]">
      <BrandPanel />
      <main className="flex items-center justify-center px-5 py-12">
        <div className="rise w-full max-w-sm">
          <Link href="/" className="mb-10 inline-block lg:hidden" aria-label="Papertrail home">
            <Logo />
          </Link>
          <h1 className="font-serif text-3xl font-semibold tracking-tight text-ink">
            {isSignup ? "Create your account" : "Welcome back"}
          </h1>
          <p className="mt-2 text-sm text-stone-600">
            {isSignup
              ? "Upload your first document in under a minute."
              : "Sign in to ask your documents."}
          </p>
          <form onSubmit={submit} noValidate className="mt-8">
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
            <label htmlFor="password" className="mt-5 block text-sm font-medium text-stone-800">
              Password
            </label>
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
              className="mt-7 w-full rounded-xl bg-accent px-4 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-accent-deep disabled:opacity-60"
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
        </div>
      </main>
    </div>
  );
}
