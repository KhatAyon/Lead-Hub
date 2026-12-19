import { captureSentryException } from "./sentry";

export type LogLevel = "info" | "warn" | "error";

const SENSITIVE_KEYS = new Set([
  "phone",
  "email",
  "password",
  "token",
  "authorization",
  "api_key",
  "apikey",
  "secret",
  "cookie",
  "dsn",
]);

function redactString(input: string): string {
  return input
    // Mask Ghana phone numbers (233XXXXXXXXX or 0XXXXXXXXX)
    .replace(/\b(?:\+?233|0)\d{9}\b/g, "[REDACTED_PHONE]")
    // Mask email addresses
    .replace(/\b[^\s@]+@[^\s@]+\.[^\s@]+\b/g, "[REDACTED_EMAIL]");
}

/** Recursively removes/masks PII and secrets before emitting structured JSON logs (Act 843). */
export function redactMeta(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || value === undefined) return value;
  if (typeof value === "string") return redactString(value.slice(0, 500));
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => redactMeta(item, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactMeta(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export function createRequestId(): string {
  return crypto.randomUUID();
}

export function getRequestId(req?: Request): string {
  const fromHeader = req?.headers.get("x-request-id")?.trim();
  if (fromHeader && /^[A-Za-z0-9._-]{8,128}$/.test(fromHeader)) return fromHeader;
  return createRequestId();
}

export type LogRecord = {
  timestamp: string;
  level: LogLevel;
  request_id: string;
  event: string;
  [key: string]: unknown;
};

function emit(level: LogLevel, event: string, meta: Record<string, unknown> = {}, requestId?: string): LogRecord {
  const cleanMeta = (redactMeta(meta) as Record<string, unknown>) || {};
  const record: LogRecord = {
    timestamp: new Date().toISOString(),
    level,
    request_id: requestId || (typeof meta.request_id === "string" ? meta.request_id : createRequestId()),
    event,
    ...cleanMeta,
  };
  const line = JSON.stringify(record);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
  return record;
}

export const logger = {
  info(event: string, meta?: Record<string, unknown>, requestId?: string) {
    return emit("info", event, meta, requestId);
  },
  warn(event: string, meta?: Record<string, unknown>, requestId?: string) {
    return emit("warn", event, meta, requestId);
  },
  error(event: string, err?: unknown, meta: Record<string, unknown> = {}, requestId?: string) {
    const errMsg = err instanceof Error ? err.message : typeof err === "string" ? err : undefined;
    const record = emit("error", event, { ...meta, ...(errMsg ? { error: errMsg } : {}) }, requestId);
    void captureSentryException(err || new Error(event), {
      request_id: record.request_id,
      event,
    });
    return record;
  },
};
