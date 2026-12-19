import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getRequestId, logger, redactMeta } from "@/lib/logger";
import { captureSentryException, isSentryEnabled, parseSentryDsn } from "@/lib/sentry";
import { recordAudit } from "@/lib/audit";
import { GET as healthGet } from "@/app/api/health/route";

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.SENTRY_DSN;
});

describe("structured JSON logger & PII redaction", () => {
  it("emits structured JSON with request_id and redacts PII and secret keys", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});

    const record = logger.info(
      "test.event",
      {
        phone: "233502606270",
        email: "buyer@example.com",
        api_key: "super-secret-key",
        note: "Call 0244123456 or ama@example.com about order",
      },
      "req-test-1234"
    );

    expect(record.request_id).toBe("req-test-1234");
    expect(record.level).toBe("info");
    expect(record.event).toBe("test.event");
    expect(record.phone).toBe("[REDACTED]");
    expect(record.email).toBe("[REDACTED]");
    expect(record.api_key).toBe("[REDACTED]");
    expect(String(record.note)).toContain("[REDACTED_PHONE]");
    expect(String(record.note)).toContain("[REDACTED_EMAIL]");
    expect(spy).toHaveBeenCalledTimes(1);

    const parsed = JSON.parse(String(spy.mock.calls[0][0]));
    expect(parsed.request_id).toBe("req-test-1234");
    expect(parsed.phone).toBe("[REDACTED]");
  });

  it("extracts valid x-request-id headers and generates UUID fallback", () => {
    const reqWithId = new Request("http://localhost:3000/api/health", {
      headers: { "x-request-id": "trace_abc12345" },
    });
    expect(getRequestId(reqWithId)).toBe("trace_abc12345");

    const reqWithoutId = new Request("http://localhost:3000/api/health");
    expect(getRequestId(reqWithoutId)).toMatch(/^[0-9a-f-]{36}$/i);
    expect(redactMeta({ nested: { token: "abc" } })).toEqual({ nested: { token: "[REDACTED]" } });
  });
});

describe("optional Sentry integration", () => {
  it("parses valid DSNs and disables cleanly when unset or malformed", async () => {
    expect(parseSentryDsn(undefined)).toBeNull();
    expect(parseSentryDsn("not-a-dsn")).toBeNull();
    expect(isSentryEnabled()).toBe(false);
    expect(await captureSentryException(new Error("boom"))).toBe(false);

    const parsed = parseSentryDsn("https://abc123key@o12345.ingest.sentry.io/67890");
    expect(parsed).toEqual({
      endpoint: "https://o12345.ingest.sentry.io/api/67890/envelope/",
      publicKey: "abc123key",
    });

    process.env.SENTRY_DSN = "https://abc123key@o12345.ingest.sentry.io/67890";
    expect(isSentryEnabled()).toBe(true);
  });
});

describe("recordAudit", () => {
  it("writes a sanitised audit_log entry with request_id and actor metadata", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const inserted: Record<string, unknown>[] = [];
    const mockClient = {
      from(table: string) {
        expect(table).toBe("audit_log");
        return {
          async insert(row: Record<string, unknown>) {
            inserted.push(row);
            return { data: row, error: null };
          },
        };
      },
    } as unknown as SupabaseClient;

    const reqId = await recordAudit(
      {
        actorEmail: "admin@thehoneypalaceafrica.com",
        actorRole: "admin",
        action: "stage_change",
        entityType: "lead",
        entityId: "11111111-1111-4111-8111-000000000001",
        summary: "Changed stage to quoted",
        meta: { stage: "quoted", phone: "233502606270" },
        requestId: "req-audit-9999",
      },
      mockClient
    );

    expect(reqId).toBe("req-audit-9999");
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      request_id: "req-audit-9999",
      actor_email: "admin@thehoneypalaceafrica.com",
      actor_role: "admin",
      action: "stage_change",
      entity_type: "lead",
      entity_id: "11111111-1111-4111-8111-000000000001",
      summary: "Changed stage to quoted",
      meta: { stage: "quoted", phone: "[REDACTED]" },
    });
  });
});

describe("/api/health route", () => {
  it("returns structured JSON status without exposing any secrets", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const origUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const origService = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const origGemini = process.env.GEMINI_API_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.GEMINI_API_KEY;

    try {
      const req = new Request("http://localhost:3000/api/health", {
        headers: { "x-request-id": "req-health-1234" },
      });
      const res = await healthGet(req);
      const body = await res.json();

      expect(res.status).toBe(503);
      expect(res.headers.get("x-request-id")).toBe("req-health-1234");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(body.status).toBe("degraded");
      expect(body.request_id).toBe("req-health-1234");
      expect(body.checks.database).toMatchObject({ ok: false, status: "unconfigured" });
      expect(body.checks.gemini).toMatchObject({ ok: false, status: "unconfigured" });
      expect(body.telemetry).toEqual({ sentry_enabled: false });
      expect(JSON.stringify(body)).not.toMatch(/KEY|SECRET|DSN/i);
    } finally {
      if (origUrl !== undefined) process.env.NEXT_PUBLIC_SUPABASE_URL = origUrl;
      if (origService !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = origService;
      if (origGemini !== undefined) process.env.GEMINI_API_KEY = origGemini;
    }
  });
});
