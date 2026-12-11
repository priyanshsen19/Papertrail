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
  anthropicApiKey: string | null;
  answerModel: string;
  queryModel: string;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const dataDir = process.env.DATA_DIR ?? "./data";
  return {
    port: int("API_PORT", 4000),
    dataDir: path.isAbsolute(dataDir) ? dataDir : path.join(repoRoot, dataDir),
    maxUploadBytes: int("MAX_UPLOAD_MB", 25) * 1024 * 1024,
    cookieSecure: process.env.COOKIE_SECURE === "true",
    anthropicApiKey: process.env.ANTHROPIC_API_KEY?.trim() || null,
    answerModel: process.env.ANTHROPIC_MODEL?.trim() || "claude-opus-5-5",
    queryModel: process.env.ANTHROPIC_QUERY_MODEL?.trim() || "claude-haiku-5-5",
    ...overrides,
  };
}
