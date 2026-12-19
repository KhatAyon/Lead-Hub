import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { processDueSequences } from "@/lib/sequences";
import { getRequestId, logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

function verifyCronSecret(req: Request): { ok: true } | { ok: false; status: 401 | 503; error: string } {
  const expected = process.env.CRON_SECRET?.trim();
  if (!expected) {
    return { ok: false, status: 503, error: "CRON_SECRET is not configured" };
  }

  const authHeader = req.headers.get("authorization")?.trim() || "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  const provided = bearer || req.headers.get("x-cron-secret")?.trim() || "";

  if (!provided || provided.length !== expected.length) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  if (!timingSafeEqual(Buffer.from(provided), Buffer.from(expected))) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  return { ok: true };
}

async function handleCron(req: Request) {
  const requestId = getRequestId(req);
  const auth = verifyCronSecret(req);
  if (!auth.ok) {
    logger.warn("cron.sequences.rejected", { status: auth.status }, requestId);
    return NextResponse.json({ error: auth.error }, { status: auth.status, headers: { "x-request-id": requestId } });
  }

  const url = new URL(req.url);
  const dryRunParam = url.searchParams.get("dry_run");
  const dryRun = dryRunParam === "true" || dryRunParam === "1" ? true : undefined;

  const summary = await processDueSequences({ dryRun });
  logger.info("cron.sequences.completed", summary, requestId);

  return NextResponse.json(
    { ...summary, request_id: requestId },
    { status: summary.ok ? 200 : 500, headers: { "Cache-Control": "no-store", "x-request-id": requestId } }
  );
}

export async function GET(req: Request) {
  return handleCron(req);
}

export async function POST(req: Request) {
  return handleCron(req);
}
