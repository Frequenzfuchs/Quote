/**
 * Small structured logger for the core. The desktop app replaces the sink with
 * one that writes into the Rust log file (command log_write). Default: console.
 * Never log full long texts: use snippet() to cut user content to 200 chars.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
  /** ISO time. */
  time: string;
  level: LogLevel;
  /** Area, e.g. "aslv", "asproj", "sidecar", "excel", "offer-csv", "budget". */
  area: string;
  message: string;
  context?: Record<string, unknown>;
}

export type LogSink = (entry: LogEntry) => void;

const consoleSink: LogSink = (e) => {
  const fn = e.level === "error" ? console.error : e.level === "warn" ? console.warn : e.level === "debug" ? console.debug : console.info;
  if (e.context) fn(`[${e.area}] ${e.message}`, e.context);
  else fn(`[${e.area}] ${e.message}`);
};

let sink: LogSink = consoleSink;

/** Replace the log sink. Pass null to restore the console sink. Returns the previous sink. */
export function setLogSink(fn: LogSink | null): LogSink {
  const prev = sink;
  sink = fn ?? consoleSink;
  return prev;
}

export const SNIPPET_MAX = 200;

/** Cuts text to max chars (default 200) and collapses whitespace. */
export function snippet(text: unknown, max = SNIPPET_MAX): string {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** Error to plain object with message and stack (stack cut to 2000 chars). */
export function errorInfo(err: unknown): Record<string, unknown> {
  if (err instanceof Error) return { error: err.message, name: err.name, stack: err.stack?.slice(0, 2000) };
  return { error: snippet(err) };
}

function emit(level: LogLevel, area: string, message: string, context?: Record<string, unknown>): void {
  try {
    sink({ time: new Date().toISOString(), level, area, message, ...(context ? { context } : {}) });
  } catch {
    // A broken sink must never break import or export.
  }
}

export const log = {
  debug: (area: string, message: string, context?: Record<string, unknown>) => emit("debug", area, message, context),
  info: (area: string, message: string, context?: Record<string, unknown>) => emit("info", area, message, context),
  warn: (area: string, message: string, context?: Record<string, unknown>) => emit("warn", area, message, context),
  error: (area: string, message: string, context?: Record<string, unknown>) => emit("error", area, message, context),
};

/** Runs fn and logs a thrown error with context before re-throwing it. */
export function logged<T>(area: string, message: string, context: Record<string, unknown>, fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    log.error(area, message, { ...context, ...errorInfo(err) });
    throw err;
  }
}
