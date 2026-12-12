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
  /** Which provider answers: chosen by LLM_PROVIDER, else whichever key is set. */
  provider: "gemini" | "anthropic" | "extractive";
  anthropicApiKey: string | null;
  /** One or more keys (GEMINI_API_KEY=key1,key2): tried in order, failing over on quota or key errors. */
  geminiApiKeys: string[];
  geminiModel: string;
  geminiQueryModel: string;
  /** Gemini thinking level ("MINIMAL" | "LOW" | "MEDIUM" | "HIGH"), or null to send none. */
  geminiThinkingLevel: "MINIMAL" | "LOW" | "MEDIUM" | "HIGH" | null;
  answerModel: string;
  queryModel: string;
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

function pickProvider(gemini: boolean, anthropic: string | null): Config["provider"] {
  const wanted = process.env.LLM_PROVIDER?.trim().toLowerCase();
  if (wanted === "gemini" || wanted === "anthropic" || wanted === "extractive") return wanted;
  if (gemini) return "gemini";
  if (anthropic) return "anthropic";
  return "extractive";
}

// Default: only the Next.js proxy on localhost. Behind a hosting proxy on a
// private network (e.g. Hugging Face Spaces) use "loopback, uniquelocal" so the
// client IP the host appended is used, while spoofed entries further left are not.
function parseTrustProxy(raw: string | undefined): string | number {
  const value = raw?.trim();
  if (!value) return "loopback";
  return /^\d+$/.test(value) ? Number(value) : value;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const dataDir = process.env.DATA_DIR ?? "./data";
  const anthropicApiKey = process.env.ANTHROPIC_API_KEY?.trim() || null;
  const geminiApiKeys = parseKeys(process.env.GEMINI_API_KEY);
  return {
    port: int("API_PORT", 4000),
    dataDir: path.isAbsolute(dataDir) ? dataDir : path.join(repoRoot, dataDir),
    maxUploadBytes: int("MAX_UPLOAD_MB", 25) * 1024 * 1024,
    cookieSecure: process.env.COOKIE_SECURE === "true",
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
    provider: pickProvider(geminiApiKeys.length > 0, anthropicApiKey),
    anthropicApiKey,
    geminiApiKeys,
    geminiModel: process.env.GEMINI_MODEL?.trim() || "gemini-3.8-flash",
    geminiQueryModel: process.env.GEMINI_QUERY_MODEL?.trim() || process.env.GEMINI_MODEL?.trim() || "gemini-3.8-flash",
    geminiThinkingLevel: parseThinkingLevel(process.env.GEMINI_THINKING_LEVEL),
    answerModel: process.env.ANTHROPIC_MODEL?.trim() || "claude-opus-5-5",
    queryModel: process.env.ANTHROPIC_QUERY_MODEL?.trim() || "claude-haiku-5-5",
    ...overrides,
  };
}
