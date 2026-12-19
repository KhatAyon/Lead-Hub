import { NextResponse } from "next/server";
import { getRequestId, logger } from "@/lib/logger";
import { handlePaystackChargeSuccess, verifyPaystackWebhookSignature } from "@/modules/conversion/service";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  const rawBody = await req.text();
  if (rawBody.length > 65_536) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413 });
  }

  const sig = req.headers.get("x-paystack-signature");
  if (process.env.PAYSTACK_SECRET_KEY?.trim() && !verifyPaystackWebhookSignature(rawBody, sig)) {
    logger.warn("webhook.paystack.unauthorized", {}, requestId);
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let payload: { event?: string; data?: { reference?: string; amount?: number; channel?: string } };
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (payload.event === "charge.success" && payload.data?.reference) {
    const res = await handlePaystackChargeSuccess({
      reference: payload.data.reference,
      amountPesewas: payload.data.amount,
      channel: payload.data.channel || null,
    });
    return NextResponse.json({ ok: true, matched: res.ok, quote_id: res.quoteId || null });
  }

  return NextResponse.json({ ok: true, ignored: true });
}
