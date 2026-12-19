import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { optOutLeadById } from "@/lib/email";
import { getRequestId, logger } from "@/lib/logger";
import { sanitizeEmailAddress, sanitizeSingleLine } from "@/lib/sanitize";
import { addToSuppressionList } from "@/modules/compliance/suppression";
import { recordMailboxEvent } from "@/modules/outreach/deliverability";

export const dynamic = "force-dynamic";

const MAX_WEBHOOK_BODY_BYTES = 32_768;

const ResendWebhookSchema = z.object({
  type: z.string().min(1).max(80),
  created_at: z.string().optional(),
  data: z.object({
    email_id: z.string().max(120).optional(),
    id: z.string().max(120).optional(),
    to: z.union([z.array(z.string().max(254)), z.string().max(254)]).optional(),
    bounce: z.object({ message: z.string().max(400).optional() }).optional(),
    reason: z.string().max(400).optional(),
  }),
});

function verifyResendSignature(req: Request, rawBody: string): boolean {
  const secret = process.env.RESEND_WEBHOOK_SECRET?.trim();
  if (!secret) return true; // optional when not configured

  // Support simple shared secret header for testing/internal relays
  const direct = req.headers.get("x-resend-secret")?.trim();
  if (direct && direct.length === secret.length && timingSafeEqual(Buffer.from(direct), Buffer.from(secret))) {
    return true;
  }

  // Standard Resend / Svix HMAC-SHA256 verification
  const svixId = req.headers.get("svix-id")?.trim();
  const svixTs = req.headers.get("svix-timestamp")?.trim();
  const svixSig = req.headers.get("svix-signature")?.trim();
  if (!svixId || !svixTs || !svixSig) return false;

  const keyBytes = secret.startsWith("whsec_")
    ? Buffer.from(secret.slice(6), "base64")
    : Buffer.from(secret, "utf8");
  const signedPayload = `${svixId}.${svixTs}.${rawBody}`;
  const expected = createHmac("sha256", keyBytes).update(signedPayload).digest("base64");

  for (const part of svixSig.split(" ")) {
    const [, sig] = part.split(",");
    if (!sig) continue;
    const a = Buffer.from(sig, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length === b.length && timingSafeEqual(a, b)) return true;
  }
  return false;
}

async function readRawBodyLimited(req: Request, maxBytes: number): Promise<{ ok: true; text: string } | { ok: false; status: 400 | 413; error: string }> {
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

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  const rawRes = await readRawBodyLimited(req, MAX_WEBHOOK_BODY_BYTES);
  if (!rawRes.ok) {
    return NextResponse.json({ error: rawRes.error }, { status: rawRes.status, headers: { "x-request-id": requestId } });
  }

  if (!verifyResendSignature(req, rawRes.text)) {
    logger.warn("webhook.resend.unauthorized", {}, requestId);
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "x-request-id": requestId } });
  }

  let json: unknown;
  try {
    json = JSON.parse(rawRes.text);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: { "x-request-id": requestId } });
  }

  const parsed = ResendWebhookSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid webhook payload" }, { status: 400, headers: { "x-request-id": requestId } });
  }

  const eventType = parsed.data.type.toLowerCase();
  const providerId = sanitizeSingleLine(parsed.data.data.email_id || parsed.data.data.id || "", 120);
  const recipientRaw = Array.isArray(parsed.data.data.to) ? parsed.data.data.to[0] : parsed.data.data.to;
  const recipientEmail = sanitizeEmailAddress(recipientRaw);
  const reason = sanitizeSingleLine(parsed.data.data.bounce?.message || parsed.data.data.reason || "", 300) || null;

  const sb = supabaseAdmin();
  let messageRow: { id: string; lead_id: string; status: string; mailbox_id?: string | null } | null = null;
  if (providerId) {
    const { data } = await sb
      .from("messages")
      .select("id,lead_id,status,mailbox_id")
      .eq("provider_id", providerId)
      .maybeSingle();
    if (data) messageRow = data as { id: string; lead_id: string; status: string; mailbox_id?: string | null };
  }

  let leadId: string | null = messageRow?.lead_id || null;
  if (!leadId && recipientEmail) {
    const { data: lead } = await sb.from("leads").select("id").eq("email", recipientEmail).maybeSingle();
    if (lead) leadId = String(lead.id);
  }

  const isBounce = eventType === "email.bounced";
  const isComplaint = eventType === "email.complained";

  if (messageRow) {
    let nextStatus = messageRow.status;
    if (eventType === "email.delivered") nextStatus = "delivered";
    else if (eventType === "email.sent") nextStatus = "sent";
    else if (isBounce) nextStatus = "failed";
    else if (isComplaint) nextStatus = "rejected";

    await sb
      .from("messages")
      .update({
        status: nextStatus,
        error: isBounce ? reason || "Email bounced" : isComplaint ? reason || "Spam complaint" : null,
      })
      .eq("id", messageRow.id);

    if (nextStatus !== messageRow.status && leadId && !isBounce && !isComplaint) {
      await sb.from("lead_activities").insert({
        lead_id: leadId,
        kind: "email_status",
        body: `Email delivery status updated: ${nextStatus}`,
        meta: { message_id: messageRow.id, provider_id: providerId, status: nextStatus },
      });
    }
  }

  let optedOut = false;
  if (isBounce || isComplaint) {
    if (leadId) {
      const optOutReason = isBounce
        ? `Auto opted out: email bounced${reason ? ` (${reason})` : ""}`
        : `Auto opted out: email spam complaint${reason ? ` (${reason})` : ""}`;
      optedOut = await optOutLeadById(leadId, optOutReason, `resend:${eventType}`, sb);
    }
    if (recipientEmail) {
      await addToSuppressionList({
        address: recipientEmail,
        channel: "email",
        reason: isBounce ? "bounced" : "complained",
        source: `resend:${eventType}`,
        sb,
      }).catch(() => {});
    }
    if (messageRow?.mailbox_id) {
      await recordMailboxEvent(messageRow.mailbox_id, isBounce ? "bounce" : "complaint", sb).catch(() => {});
    }
  }

  logger.info(
    "webhook.resend.processed",
    { event_type: eventType, lead_id: leadId, updated_message: Boolean(messageRow), opted_out: optedOut },
    requestId
  );

  return NextResponse.json(
    { ok: true, event: eventType, updated: Boolean(messageRow), opted_out: optedOut },
    { headers: { "x-request-id": requestId } }
  );
}
