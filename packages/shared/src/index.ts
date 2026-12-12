/**
 * Request/response contracts shared by the Express API and the Next.js web app.
 * The API validates every request body with these schemas; the web app uses the
 * inferred types so both sides agree on shapes at compile time.
 */
import { z } from "zod";

// ---------------------------------------------------------------- auth

export const credentialsSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(254),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters.")
    .max(200, "Password is too long."),
});
export type Credentials = z.infer<typeof credentialsSchema>;

const emailField = z.string().trim().toLowerCase().email("Enter a valid email address.").max(254);
const newPasswordField = z.string().min(8, "Password must be at least 8 characters.").max(200, "Password is too long.");

/** Ask for a password-reset link. The answer is the same whether or not the account exists. */
export const forgotPasswordSchema = z.object({ email: emailField });
export type ForgotPasswordRequest = z.infer<typeof forgotPasswordSchema>;

/** Set a new password with the single-use token from the emailed link. */
export const resetPasswordSchema = z.object({
  token: z.string().min(32).max(200),
  password: newPasswordField,
});
export type ResetPasswordRequest = z.infer<typeof resetPasswordSchema>;

/**
 * Permanently delete the signed-in account. The email must be typed out, and
 * the password given when the account has one (Google-only accounts have none).
 */
export const deleteAccountSchema = z.object({
  confirmEmail: z.string().trim().toLowerCase().max(254),
  password: z.string().max(200).optional(),
});
export type DeleteAccountRequest = z.infer<typeof deleteAccountSchema>;

/** GET /api/auth/me */
export interface MeResponse {
  user: User;
  /** False for accounts that only sign in with Google. */
  hasPassword: boolean;
  /** Whether a recovery code exists (it is never shown again after it's made). */
  hasRecoveryCode: boolean;
}

/** POST /api/auth/signup: the recovery code is shown to the user once, here. */
export interface SignupResponse {
  user: User;
  recoveryCode: string;
}

/** Reset a forgotten password with the account's recovery code instead of an email link. */
export const recoverSchema = z.object({
  email: emailField,
  recoveryCode: z.string().trim().min(1, "Enter your recovery code.").max(100),
  password: newPasswordField,
});
export type RecoverRequest = z.infer<typeof recoverSchema>;

/** POST /api/auth/recover: signed in, and a new code replaces the one just used. */
export interface RecoverResponse {
  user: User;
  recoveryCode: string;
}

/** Make a new recovery code (replacing the old one); the password is required when the account has one. */
export const newRecoveryCodeSchema = z.object({ password: z.string().max(200).optional() });

export interface RecoveryCodeResponse {
  recoveryCode: string;
}

export interface User {
  id: string;
  email: string;
}

// ---------------------------------------------------------------- documents

/**
 * processing: the newest version is being extracted and indexed (not searchable yet)
 * ready:      the newest version is searchable
 * failed:     the newest version could not be processed (not searchable)
 */
export type DocumentStatus = "processing" | "ready" | "failed";

export interface DocumentSummary {
  id: string;
  title: string;
  status: DocumentStatus;
  /** Version number of the newest upload, which is the only one ever searched. */
  version: number;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  pageCount: number | null;
  chunkCount: number;
  /** Honest extraction caveats, e.g. pages with no extractable text. */
  warnings: string[];
  /** Human-readable reason when status is "failed". */
  error: string | null;
  /**
   * When a replacement failed, the previous version is kept on disk (but NOT
   * searched) so the user can restore it or delete the document.
   */
  previousVersion: { version: number; filename: string } | null;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentListResponse {
  documents: DocumentSummary[];
}

/** DELETE /api/documents: how many documents were removed. */
export interface DeleteAllResponse {
  deleted: number;
}

// ---------------------------------------------------------------- chat

export const askRequestSchema = z.object({
  question: z
    .string()
    .trim()
    .min(3, "Ask a slightly longer question.")
    .max(2000, "Questions are limited to 2,000 characters."),
  /** Optional: restrict the search to these documents (must belong to the caller). */
  documentIds: z.array(z.string().uuid()).max(100).optional(),
  /**
   * Optional: up to 3 previous questions from this conversation, used only to
   * turn a follow-up ("what about the second one?") into a standalone search.
   * Previous answers are deliberately not sent back.
   */
  previousQuestions: z.array(z.string().trim().min(1).max(2000)).max(3).optional(),
});
export type AskRequest = z.infer<typeof askRequestSchema>;

export interface Citation {
  /** Label used inline in the answer, e.g. "S1". */
  label: string;
  documentId: string;
  documentTitle: string;
  version: number;
  pageStart: number | null;
  pageEnd: number | null;
  section: string | null;
  /** The exact sentence(s) the answer relies on, verified to occur in the passage. */
  quote: string;
  /** The full retrieved passage the quote came from. */
  passage: string;
  /** The passage contains text that looks like instructions to an AI. */
  containsInstructionLikeText: boolean;
}

export type AnswerStatus = "answered" | "insufficient_evidence";

export interface AskResponse {
  status: AnswerStatus;
  /** Plain text. May contain inline markers like [S1] that refer to citations. */
  answer: string;
  citations: Citation[];
  /** Trust notes shown under the answer (e.g. citations that failed verification). */
  notes: string[];
  /**
   * "llm": written by the model; "extractive": verbatim sentences, no model
   * involved; "search": a "find this text" question answered by exact search.
   */
  mode: "llm" | "extractive" | "search";
  /**
   * Set when the model couldn't answer (rate limit, daily limit, timeout, outage)
   * and the response comes from the offline fallback instead: the reason, in
   * words a user can act on. null for a normal response.
   */
  fallback: string | null;
  /** How many ready documents were searched. */
  searchedDocuments: number;
  /** Served from the answer cache: same question, same document versions, asked recently. */
  cached: boolean;
}

// ---------------------------------------------------------------- misc

export interface ApiError {
  error: {
    code: string;
    message: string;
    /** Per-field validation messages, when the request body was invalid. */
    fields?: Record<string, string>;
  };
}

export interface HealthResponse {
  ok: true;
  mode: "llm" | "extractive";
  maxUploadMb: number;
  supportedTypes: string[];
  /** Sign-in options this server has configured, so the UI only offers what works. */
  auth: { google: boolean; passwordReset: boolean };
}
