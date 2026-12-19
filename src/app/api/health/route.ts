import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { getRequestId, logger } from "@/lib/logger";
import { isSentryEnabled } from "@/lib/sentry";

export const dynamic = "force-dynamic";

type CheckStatus = {
  ok: boolean;
  status: "ok" | "unconfigured" | "unauthorized" | "unreachable";
  latency_ms: number;
};

async function checkDatabase(): Promise<CheckStatus> {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return { ok: false, status: "unconfigured", latency_ms: 0 };
  }
  const start = Date.now();
  try {
    const queryPromise = supabaseAdmin().from("leads").select("id").limit(1);
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("timeout")), 4000)
    );
    const { error } = await Promise.race([queryPromise, timeoutPromise]);
    const latency_ms = Math.max(0, Date.now() - start);
    if (error) return { ok: false, status: "unreachable", latency_ms };
    return { ok: true, status: "ok", latency_ms };
  } catch {
    return { ok: false, status: "unreachable", latency_ms: Math.max(0, Date.now() - start) };
  }
}

async function checkGemini(): Promise<CheckStatus> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return { ok: false, status: "unconfigured", latency_ms: 0 };
  }
  const model = process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash";
  const start = Date.now();
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}`,
      {
        method: "GET",
        headers: { "x-goog-api-key": apiKey },
        signal: AbortSignal.timeout(4000),
      }
    );
    const latency_ms = Math.max(0, Date.now() - start);
    if (res.ok) return { ok: true, status: "ok", latency_ms };
    if (res.status === 401 || res.status === 403) {
      return { ok: false, status: "unauthorized", latency_ms };
    }
    return { ok: false, status: "unreachable", latency_ms };
  } catch {
    return { ok: false, status: "unreachable", latency_ms: Math.max(0, Date.now() - start) };
  }
}

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  const [database, gemini] = await Promise.all([checkDatabase(), checkGemini()]);
  const healthy = database.ok && gemini.ok;

  const payload = {
    status: healthy ? "ok" : "degraded",
    timestamp: new Date().toISOString(),
    request_id: requestId,
    checks: {
      database,
      gemini,
    },
    telemetry: {
      sentry_enabled: isSentryEnabled(),
    },
  };

  logger.info("health.check", { status: payload.status, db: database.status, gemini: gemini.status }, requestId);

  return NextResponse.json(payload, {
    status: healthy ? 200 : 503,
    headers: {
      "Cache-Control": "no-store",
      "x-request-id": requestId,
    },
  });
}
