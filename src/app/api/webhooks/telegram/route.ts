import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getRequestId, logger } from "@/lib/logger";
import { telegramAdapter } from "@/modules/messaging/adapter";
import { processInboundReply } from "@/modules/outreach/replies";

export const dynamic = "force-dynamic";

const MAX_WEBHOOK_BYTES = 32_768;

function verifyTelegramSecret(req: Request): boolean {
  const expected = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (!expected) return true;
  const provided = req.headers.get("x-telegram-bot-api-secret-token")?.trim() || "";
  if (!provided || provided.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);

  if (!verifyTelegramSecret(req)) {
    logger.warn("webhook.telegram.unauthorized", {}, requestId);
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "x-request-id": requestId } });
  }

  const rawText = await req.text();
  if (rawText.length > MAX_WEBHOOK_BYTES) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413, headers: { "x-request-id": requestId } });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawText);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: { "x-request-id": requestId } });
  }

  const msgs = await telegramAdapter.receive(payload);
  let processed = 0;
  for (const m of msgs) {
    await processInboundReply({
      channel: "telegram",
      body: m.body,
      senderAddress: m.senderAddress,
      senderName: m.senderName,
      telegramChatId: m.telegramChatId || m.senderAddress,
      providerId: m.providerId,
    });
    processed++;
  }

  return NextResponse.json(
    { ok: true, processed, request_id: requestId },
    { headers: { "x-request-id": requestId } }
  );
}
