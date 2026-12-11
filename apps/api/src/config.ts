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
  /** Which provider answers: chosen by LLM_PROVIDER, else whichever key is set. */
  provider: "gemini" | "anthropic" | "extractive";
  anthropicApiKey: string | null;
  geminiApiKey: string | null;
  geminiModel: string;
  geminiQueryModel: string;
  answerModel: string;
  queryModel: string;
}

function pickProvider(gemini: string | null, anthropic: string | null): Config["provider"] {
  const wanted = process.env.LLM_PROVIDER?.trim().toLowerCase();
  if (wanted === "gemini" || wanted === "anthropic" || wanted === "extractive") return wanted;
  if (gemini) return "gemini";
  if (anthropic) return "anthropic";
  return "extractive";
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const dataDir = process.env.DATA_DIR ?? "./data";
  const anthropicApiKey = process.env.ANTHROPIC_API_KEY?.trim() || null;
  const geminiApiKey = process.env.GEMINI_API_KEY?.trim() || null;
  return {
    port: int("API_PORT", 4000),
    dataDir: path.isAbsolute(dataDir) ? dataDir : path.join(repoRoot, dataDir),
    maxUploadBytes: int("MAX_UPLOAD_MB", 25) * 1024 * 1024,
    cookieSecure: process.env.COOKIE_SECURE === "true",
    provider: pickProvider(geminiApiKey, anthropicApiKey),
    anthropicApiKey,
    geminiApiKey,
    geminiModel: process.env.GEMINI_MODEL?.trim() || "gemini-3.8-flash",
    geminiQueryModel: process.env.GEMINI_QUERY_MODEL?.trim() || process.env.GEMINI_MODEL?.trim() || "gemini-3.8-flash",
    answerModel: process.env.ANTHROPIC_MODEL?.trim() || "claude-opus-5-5",
    queryModel: process.env.ANTHROPIC_QUERY_MODEL?.trim() || "claude-haiku-5-5",
    ...overrides,
  };
}
