import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, "../../..");

// Secrets live in the repo-root .env (gitignored). Real environment variables win.
dotenv.config({ path: path.join(repoRoot, ".env"), quiet: true });

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export type LlmProvider = "groq" | "gemini" | "anthropic";

export interface Config {
  port: number;
  dataDir: string;
  maxUploadBytes: number;
  /** Mark the session cookie Secure (set when served over HTTPS). */
  cookieSecure: boolean;
  /**
   * Which proxy hops Express trusts when reading the client IP from
   * X-Forwarded-For (used by the rate limiters). Express "trust proxy" syntax:
   * a hop count or a list such as "loopback, uniquelocal".
   */
  trustProxy: string | number;
  /**
   * Providers to try, in order (llm/chain.ts): LLM_PROVIDER as a comma list
   * ("groq,gemini"), else every provider with a key, Groq first. Empty means
   * extractive mode (no model).
   */
  providers: LlmProvider[];
  groqApiKey: string | null;
  groqModel: string;
  /** gpt-oss reasoning effort ("low" | "medium" | "high"), or null to send none. */
  groqReasoningEffort: "low" | "medium" | "high" | null;
  anthropicApiKey: string | null;
  /** One or more keys (GEMINI_API_KEY=key1,key2): tried in order, failing over on quota or key errors. */
  geminiApiKeys: string[];
  geminiModel: string;
  geminiQueryModel: string;
  /** Gemini thinking level ("MINIMAL" | "LOW" | "MEDIUM" | "HIGH"), or null to send none. */
  geminiThinkingLevel: "MINIMAL" | "LOW" | "MEDIUM" | "HIGH" | null;
  answerModel: string;
  queryModel: string;
  /**
   * The address people open the app at (e.g. https://papertrail.example.com).
   * Reset links and the Google redirect are built from this, never from the
   * request's Host header, which a client controls.
   */
  publicUrl: string;
  /** Google sign-in: both set, or Google sign-in is off. */
  googleClientId: string | null;
  googleClientSecret: string | null;
  /** Outgoing email for password resets; null turns "Forgot password" off. */
  smtp: { host: string; port: number; secure: boolean; user: string | null; pass: string | null; from: string } | null;
}

function parseThinkingLevel(raw: string | undefined): Config["geminiThinkingLevel"] {
  const value = raw?.trim().toUpperCase();
  if (!value) return "LOW";
  if (value === "OFF" || value === "NONE") return null;
  if (value === "MINIMAL" || value === "LOW" || value === "MEDIUM" || value === "HIGH") return value;
  return "LOW";
}

/** Comma-, space- or newline-separated keys; duplicates dropped, order kept. */
export function parseKeys(raw: string | undefined): string[] {
  return [...new Set((raw ?? "").split(/[\s,;]+/).map((k) => k.trim()).filter(Boolean))];
}

const PROVIDER_ORDER: LlmProvider[] = ["groq", "gemini", "anthropic"];

/** LLM_PROVIDER ("groq,gemini", "gemini", "extractive"), limited to providers that have a key. */
export function pickProviders(raw: string | undefined, hasKey: Record<LlmProvider, boolean>): LlmProvider[] {
  const wanted = (raw ?? "")
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean);
  if (wanted.includes("extractive")) return [];
  const order = wanted.length ? wanted.filter((p): p is LlmProvider => (PROVIDER_ORDER as string[]).includes(p)) : PROVIDER_ORDER;
  return [...new Set(order)].filter((p) => hasKey[p]);
}

function parseEffort(raw: string | undefined): Config["groqReasoningEffort"] {
  const value = raw?.trim().toLowerCase();
  if (!value) return "low";
  if (value === "off" || value === "none") return null;
  return value === "medium" || value === "high" ? value : "low";
}

// Default: only the Next.js proxy on localhost. Behind a hosting proxy on a
// private network (e.g. Hugging Face Spaces) use "loopback, uniquelocal" so the
// client IP the host appended is used, while spoofed entries further left are not.
function parseTrustProxy(raw: string | undefined): string | number {
  const value = raw?.trim();
  if (!value) return "loopback";
  return /^\d+$/.test(value) ? Number(value) : value;
}

function parseSmtp(): Config["smtp"] {
  const host = process.env.SMTP_HOST?.trim();
  if (!host) return null;
  const port = int("SMTP_PORT", 587);
  const user = process.env.SMTP_USER?.trim() || null;
  return {
    host,
    port,
    // Port 465 is TLS from the start; 587 upgrades with STARTTLS.
    secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === "true" : port === 465,
    user,
    // Gmail shows app passwords in groups of four; spaces are not part of it.
    pass: process.env.SMTP_PASS?.replace(/\s+/g, "") || null,
    from: process.env.MAIL_FROM?.trim() || (user ? `Papertrail <${user}>` : "Papertrail <no-reply@localhost>"),
  };
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const dataDir = process.env.DATA_DIR ?? "./data";
  const anthropicApiKey = process.env.ANTHROPIC_API_KEY?.trim() || null;
  const geminiApiKeys = parseKeys(process.env.GEMINI_API_KEY);
  const groqApiKey = process.env.GROQ_API_KEY?.trim() || null;
  return {
    port: int("API_PORT", 4000),
    dataDir: path.isAbsolute(dataDir) ? dataDir : path.join(repoRoot, dataDir),
    maxUploadBytes: int("MAX_UPLOAD_MB", 25) * 1024 * 1024,
    cookieSecure: process.env.COOKIE_SECURE === "true",
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
    providers: pickProviders(process.env.LLM_PROVIDER, { groq: !!groqApiKey, gemini: geminiApiKeys.length > 0, anthropic: !!anthropicApiKey }),
    groqApiKey,
    groqModel: process.env.GROQ_MODEL?.trim() || "openai/gpt-oss-120b",
    groqReasoningEffort: parseEffort(process.env.GROQ_REASONING_EFFORT),
    anthropicApiKey,
    geminiApiKeys,
    geminiModel: process.env.GEMINI_MODEL?.trim() || "gemini-3.8-flash",
    geminiQueryModel: process.env.GEMINI_QUERY_MODEL?.trim() || process.env.GEMINI_MODEL?.trim() || "gemini-3.8-flash",
    geminiThinkingLevel: parseThinkingLevel(process.env.GEMINI_THINKING_LEVEL),
    answerModel: process.env.ANTHROPIC_MODEL?.trim() || "claude-opus-5-5",
    queryModel: process.env.ANTHROPIC_QUERY_MODEL?.trim() || "claude-haiku-5-5",
    publicUrl: (process.env.PUBLIC_URL?.trim() || `http://localhost:${process.env.WEB_PORT?.trim() || "3000"}`).replace(/\/+$/, ""),
    googleClientId: process.env.GOOGLE_CLIENT_ID?.trim() || null,
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim() || null,
    smtp: parseSmtp(),
    ...overrides,
  };
}
