import type { ApiError } from "@papertrail/shared";

export class ApiRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly fields?: Record<string, string>,
  ) {
    super(message);
  }
}

const NETWORK_MESSAGE = "Couldn't reach the server. Check that it's running and try again.";

function toError(status: number, body: unknown): ApiRequestError {
  const err = (body as ApiError | null)?.error;
  if (err?.message) return new ApiRequestError(status, err.code, err.message, err.fields);
  if (status === 413) return new ApiRequestError(status, "too_large", "That file is larger than the upload limit.");
  // A proxy (Next.js, Cloudflare) gave up waiting before the API answered.
  if (status === 504 || status === 524) {
    return new ApiRequestError(status, "timeout", "The server took too long to respond. Please try again.");
  }
  if (status >= 500) return new ApiRequestError(status, "server", "The server had a problem. Please try again.");
  return new ApiRequestError(status, "unknown", `Request failed (${status}).`);
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, headers, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      credentials: "same-origin",
      ...rest,
      headers: { ...(json !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
  } catch {
    throw new ApiRequestError(0, "network", NETWORK_MESSAGE);
  }
  if (res.status === 204) return undefined as T;
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw toError(res.status, body);
  return body as T;
}

/** Multipart upload with progress reporting (fetch can't report upload progress). */
export function uploadFile<T>(path: string, file: File, onProgress: (fraction: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api${path}`);
    xhr.withCredentials = true;
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.response as T);
      else reject(toError(xhr.status, xhr.response));
    };
    xhr.onerror = () => reject(new ApiRequestError(0, "network", NETWORK_MESSAGE));
    const form = new FormData();
    form.append("file", file);
    xhr.send(form);
  });
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
