// Optional lightweight Sentry error reporter wired via SENTRY_DSN env var (no extra dependencies).
// Strictly strips potential PII before sending envelopes.

type ParsedDsn = {
  endpoint: string;
  publicKey: string;
};

export function parseSentryDsn(dsn?: string | null): ParsedDsn | null {
  if (!dsn || typeof dsn !== "string") return null;
  const trimmed = dsn.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const publicKey = url.username;
    const projectId = url.pathname.replace(/^\/+|\/+$/g, "");
    if (!publicKey || !projectId || !/^\d+$/.test(projectId)) return null;
    const portPart = url.port ? `:${url.port}` : "";
    return {
      endpoint: `${url.protocol}//${url.hostname}${portPart}/api/${projectId}/envelope/`,
      publicKey,
    };
  } catch {
    return null;
  }
}

export function isSentryEnabled(): boolean {
  return parseSentryDsn(process.env.SENTRY_DSN) !== null;
}

/** Sends a minimal non-PII exception envelope to Sentry when SENTRY_DSN is configured. Never throws. */
export async function captureSentryException(
  err: unknown,
  context: { request_id?: string; event?: string; tags?: Record<string, string> } = {}
): Promise<boolean> {
  const parsed = parseSentryDsn(process.env.SENTRY_DSN);
  if (!parsed) return false;

  const errorObj = err instanceof Error ? err : new Error(typeof err === "string" ? err : "Unknown error");
  const eventId = crypto.randomUUID().replace(/-/g, "");
  const sentAt = new Date().toISOString();

  const header = JSON.stringify({ event_id: eventId, sent_at: sentAt });
  const itemHeader = JSON.stringify({ type: "event" });
  const payload = JSON.stringify({
    event_id: eventId,
    timestamp: Math.floor(Date.now() / 1000),
    level: "error",
    platform: "node",
    environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || "production",
    release: process.env.SENTRY_RELEASE || undefined,
    tags: {
      ...(context.tags || {}),
      ...(context.event ? { event: context.event } : {}),
      ...(context.request_id ? { request_id: context.request_id } : {}),
    },
    exception: {
      values: [
        {
          type: errorObj.name || "Error",
          value: errorObj.message.slice(0, 300),
        },
      ],
    },
  });

  const envelope = `${header}\n${itemHeader}\n${payload}`;

  try {
    const res = await fetch(parsed.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_client=honey-palace-leads/1.0, sentry_key=${parsed.publicKey}`,
      },
      body: envelope,
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
