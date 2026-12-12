/**
 * Operational logging: one line per event, `event key=value ...`, so a slow or
 * failed request can be explained from the terminal (which step took the time,
 * what reached the model, what verification dropped).
 *
 * Only ids, counts, durations and outcomes. Never question text, document text,
 * titles, filenames, emails or keys (CLAUDE.md rule 7): callers pass fields, and
 * test/logging.test.ts checks real requests for leaks.
 */
export type LogValue = string | number | boolean | null | undefined;
export type LogSink = (line: string) => void;

// Quiet under vitest unless a test installs a sink to inspect the output.
let sink: LogSink = process.env.VITEST ? () => {} : (line) => console.log(line);

export function setLogSink(next: LogSink): LogSink {
  const previous = sink;
  sink = next;
  return previous;
}

function format(value: LogValue): string {
  if (value === undefined || value === null) return "-";
  if (typeof value === "boolean") return value ? "yes" : "no";
  const text = String(value);
  return /[\s="]/.test(text) ? JSON.stringify(text) : text;
}

export function logEvent(event: string, fields: Record<string, LogValue> = {}): void {
  const parts = Object.entries(fields)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${format(v)}`);
  sink([event, ...parts].join(" "));
}

/** Seconds with one decimal, for log fields. */
export function secondsSince(started: number): string {
  return `${((Date.now() - started) / 1000).toFixed(1)}s`;
}

/** Short request id to tie a request's log lines together. */
export function shortId(): string {
  return Math.random().toString(36).slice(2, 8);
}
