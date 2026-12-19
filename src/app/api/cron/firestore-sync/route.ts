import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import {
  syncFirestoreToSupabase,
  type FirestoreCollectionKey,
} from "@/lib/firestore-sync";
import { getRequestId, logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const ALLOWED_COLLECTIONS = new Set<FirestoreCollectionKey>([
  "customers",
  "newsletter",
  "inquiries",
  "bulk_quotes",
]);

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

async function handleSync(req: Request) {
  const requestId = getRequestId(req);
  const auth = verifyCronSecret(req);
  if (!auth.ok) {
    logger.warn("cron.firestore_sync.rejected", { status: auth.status }, requestId);
    return NextResponse.json(
      { error: auth.error },
      { status: auth.status, headers: { "x-request-id": requestId } }
    );
  }

  const url = new URL(req.url);
  const dryRunParam = url.searchParams.get("dry_run");
  const fullParam = url.searchParams.get("full");
  const scoreParam = url.searchParams.get("score");
  const collectionsParam = url.searchParams.get("collections");

  const dryRun = dryRunParam === "true" || dryRunParam === "1";
  const full = fullParam === "true" || fullParam === "1";
  const score = scoreParam === "true" || scoreParam === "1";

  let collections: FirestoreCollectionKey[] | undefined;
  if (collectionsParam) {
    const requested = collectionsParam
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const invalid = requested.filter((c) => !ALLOWED_COLLECTIONS.has(c as FirestoreCollectionKey));
    if (invalid.length > 0) {
      return NextResponse.json(
        { error: `Invalid collection(s): ${invalid.join(", ")}` },
        { status: 400, headers: { "x-request-id": requestId } }
      );
    }
    collections = requested as FirestoreCollectionKey[];
  }

  try {
    const summary = await syncFirestoreToSupabase({
      dryRun,
      full,
      score,
      collections,
      requestId,
    });

    return NextResponse.json(
      {
        ...summary,
        ...(dryRun
          ? {
              would_create: summary.totals.created,
              would_merge: summary.totals.merged,
              skipped: summary.totals.skipped,
            }
          : {}),
        request_id: requestId,
      },
      {
        status: summary.ok ? 200 : 500,
        headers: {
          "Cache-Control": "no-store",
          "x-request-id": requestId,
        },
      }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Firestore sync failed";
    logger.error("cron.firestore_sync.failed", err, {}, requestId);
    const status =
      message.includes("FIREBASE_SERVICE_ACCOUNT") || message.includes("Supabase env vars") ? 503 : 500;
    return NextResponse.json(
      { ok: false, error: message, request_id: requestId },
      { status, headers: { "Cache-Control": "no-store", "x-request-id": requestId } }
    );
  }
}

export async function GET(req: Request) {
  return handleSync(req);
}

export async function POST(req: Request) {
  return handleSync(req);
}
