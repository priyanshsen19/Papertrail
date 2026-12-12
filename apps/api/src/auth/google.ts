/**
 * "Sign in with Google": the OAuth 2.0 authorization-code flow with PKCE,
 * done entirely on the server so the client secret never reaches the browser.
 *
 *   /api/auth/google           → redirect to Google with a one-time state + PKCE challenge
 *   /api/auth/google/callback  → check the state, exchange the code, read the ID token
 *
 * The ID token comes straight from Google's token endpoint over TLS, so (per
 * OpenID Connect Core §3.1.3.7) its signature need not be re-checked; its
 * issuer, audience and expiry still are, and the email must be verified.
 */
import crypto from "node:crypto";
import type { Config } from "../config.ts";

export interface GoogleProfile {
  /** Google's stable account id. */
  sub: string;
  email: string;
}

export interface GoogleOAuth {
  authorizeUrl(state: string, codeChallenge: string): string;
  /** Exchange the callback code; throws GoogleAuthError if Google says no or the token doesn't check out. */
  profile(code: string, codeVerifier: string): Promise<GoogleProfile>;
}

export class GoogleAuthError extends Error {}

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);

export const googleRedirectUri = (config: Pick<Config, "publicUrl">) => `${config.publicUrl}/api/auth/google/callback`;

export function pkcePair() {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/** Checks the claims of an ID token received directly from Google's token endpoint. */
export function profileFromIdToken(idToken: string, clientId: string, nowSeconds = Date.now() / 1000): GoogleProfile {
  const payload = idToken.split(".")[1];
  if (!payload) throw new GoogleAuthError("malformed id token");
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    throw new GoogleAuthError("malformed id token");
  }
  if (!ISSUERS.has(String(claims.iss))) throw new GoogleAuthError("wrong issuer");
  const aud = claims.aud;
  if (!(aud === clientId || (Array.isArray(aud) && aud.includes(clientId)))) throw new GoogleAuthError("wrong audience");
  if (typeof claims.exp !== "number" || claims.exp < nowSeconds) throw new GoogleAuthError("expired");
  if (typeof claims.sub !== "string" || !claims.sub) throw new GoogleAuthError("no subject");
  if (typeof claims.email !== "string" || claims.email_verified !== true) throw new GoogleAuthError("email not verified");
  return { sub: claims.sub, email: claims.email.trim().toLowerCase() };
}

export function googleOAuth(config: Config): GoogleOAuth | null {
  const { googleClientId: clientId, googleClientSecret: clientSecret } = config;
  if (!clientId || !clientSecret) return null;
  const redirectUri = googleRedirectUri(config);
  return {
    authorizeUrl(state, codeChallenge) {
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: "openid email",
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        prompt: "select_account",
      });
      return `${AUTHORIZE_URL}?${params}`;
    },
    async profile(code, codeVerifier) {
      const res = await fetch(TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
          code_verifier: codeVerifier,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new GoogleAuthError(`token exchange failed (${res.status})`);
      const body = (await res.json()) as { id_token?: unknown };
      if (typeof body.id_token !== "string") throw new GoogleAuthError("no id token");
      return profileFromIdToken(body.id_token, clientId);
    },
  };
}
