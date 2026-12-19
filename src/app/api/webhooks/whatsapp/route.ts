import { NextResponse } from "next/server";
import {
  isWhatsAppEnabled,
  processWhatsAppWebhook,
  verifyWhatsAppChallenge,
  verifyWhatsAppSignature,
} from "@/lib/whatsapp";
import { getRequestId, logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const MAX_WEBHOOK_BODY_BYTES = 65_536;

async function readRawBodyLimited(
  req: Request,
  maxBytes: number
): Promise<{ ok: true; text: string } | { ok: false; status: 400 | 413; error: string }> {
  const len = Number(req.headers.get("content-length") || "0");
  if (Number.isFinite(len) && len > maxBytes) {
    return { ok: false, status: 413, error: "Payload too large" };
  }
  if (!req.body) return { ok: false, status: 400, error: "Empty request body" };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return { ok: false, status: 413, error: "Payload too large" };
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return { ok: true, text: new TextDecoder("utf-8").decode(merged) };
}

/** Meta WhatsApp Cloud API webhook verification challenge (GET). */
export async function GET(req: Request) {
  const requestId = getRequestId(req);
  if (!isWhatsAppEnabled()) {
    return NextResponse.json(
      { error: "WhatsApp integration is disabled" },
      { status: 503, headers: { "x-request-id": requestId } }
    );
  }

  const url = new URL(req.url);
  const challenge = verifyWhatsAppChallenge(url.searchParams);
  if (!challenge) {
    logger.warn("webhook.whatsapp.verify_failed", {}, requestId);
    return NextResponse.json(
      { error: "Forbidden" },
      { status: 403, headers: { "x-request-id": requestId } }
    );
  }

  logger.info("webhook.whatsapp.verified", {}, requestId);
  return new NextResponse(challenge, {
    status: 200,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "x-request-id": requestId,
    },
  });
}

/** Meta WhatsApp Cloud API inbound message & status webhook (POST). */
export async function POST(req: Request) {
  const requestId = getRequestId(req);
  if (!isWhatsAppEnabled()) {
    return NextResponse.json(
      { error: "WhatsApp integration is disabled" },
      { status: 503, headers: { "x-request-id": requestId } }
    );
  }

  const rawRes = await readRawBodyLimited(req, MAX_WEBHOOK_BODY_BYTES);
  if (!rawRes.ok) {
    return NextResponse.json(
      { error: rawRes.error },
      { status: rawRes.status, headers: { "x-request-id": requestId } }
    );
  }

  const sig = req.headers.get("x-hub-signature-256");
  if (!verifyWhatsAppSignature(rawRes.text, sig)) {
    logger.warn("webhook.whatsapp.unauthorized", {}, requestId);
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: { "x-request-id": requestId } }
    );
  }

  let json: unknown;
  try {
    json = JSON.parse(rawRes.text);
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON" },
      { status: 400, headers: { "x-request-id": requestId } }
    );
  }

  try {
    const result = await processWhatsAppWebhook(json, { requestId });
    return NextResponse.json(
      { ...result, request_id: requestId },
      { headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid webhook payload";
    logger.warn("webhook.whatsapp.error", { reason: msg }, requestId);
    return NextResponse.json(
      { error: msg },
      { status: 400, headers: { "x-request-id": requestId } }
    );
  }
}
