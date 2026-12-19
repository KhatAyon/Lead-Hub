import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { readJsonBody } from "@/lib/http";
import { getRequestId, logger } from "@/lib/logger";
import { normaliseArkeselStatus } from "@/lib/sms";
import { isStopKeyword } from "@/lib/compliance";
import { normalisePhone } from "@/lib/leads";
import { sanitizeSingleLine } from "@/lib/sanitize";
import { haltLeadEnrollments } from "@/lib/sequences";

export const dynamic = "force-dynamic";

const MAX_WEBHOOK_BODY_BYTES = 16_384;

const WebhookSchema = z.object({
  id: z.string().max(120).optional(),
  sms_id: z.string().max(120).optional(),
  message_id: z.string().max(120).optional(),
  status: z.string().max(60).optional(),
  delivery_status: z.string().max(60).optional(),
  state: z.string().max(60).optional(),
  error: z.string().max(400).nullish(),
  reason: z.string().max(400).nullish(),
  description: z.string().max(400).nullish(),
  sender: z.string().max(40).optional(),
  from: z.string().max(40).optional(),
  recipient: z.string().max(40).optional(),
  message: z.string().max(1000).optional(),
  text: z.string().max(1000).optional(),
  data: z
    .object({
      id: z.string().max(120).optional(),
      sms_id: z.string().max(120).optional(),
      status: z.string().max(60).optional(),
      error: z.string().max(400).nullish(),
    })
    .optional(),
});

function verifyWebhookSecret(req: Request): boolean {
  const expected = process.env.ARKESEL_WEBHOOK_SECRET?.trim();
  if (!expected) return true; // optional when not configured

  const url = new URL(req.url);
  const provided =
    req.headers.get("x-arkesel-secret")?.trim() ||
    req.headers.get("x-webhook-secret")?.trim() ||
    url.searchParams.get("secret")?.trim() ||
    "";

  if (!provided || provided.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
}

async function processWebhookPayload(rawPayload: unknown, requestId: string) {
  const parsed = WebhookSchema.safeParse(rawPayload);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid webhook payload" },
      { status: 400, headers: { "x-request-id": requestId } }
    );
  }

  const d = parsed.data;
  const providerId = sanitizeSingleLine(d.id || d.sms_id || d.message_id || d.data?.id || d.data?.sms_id || "", 120);
  const rawStatus = d.status || d.delivery_status || d.state || d.data?.status || "";
  const errorText = sanitizeSingleLine(d.error || d.reason || d.description || d.data?.error || "", 400) || null;
  const inboundText = d.message || d.text || "";
  const senderPhone = normalisePhone(d.sender || d.from || d.recipient);

  const sb = supabaseAdmin();

  // Handle inbound STOP / UNSUBSCRIBE SMS replies if forwarded to this webhook
  if (inboundText && isStopKeyword(inboundText) && senderPhone) {
    const { data: lead } = await sb.from("leads").select("id").eq("phone", senderPhone).maybeSingle();
    if (lead) {
      const nowIso = new Date().toISOString();
      await sb
        .from("leads")
        .update({
          opted_out: true,
          opted_out_at: nowIso,
          opted_out_reason: "Inbound SMS keyword (STOP/UNSUBSCRIBE)",
          marketing_consent: false,
          consent_status: "declined",
          next_followup_at: null,
        })
        .eq("id", lead.id);
      await sb.from("messages").insert({
        lead_id: lead.id,
        channel: "sms",
        direction: "inbound",
        purpose: "transactional",
        body: sanitizeSingleLine(inboundText, 480),
        status: "delivered",
        provider_id: providerId || null,
        sent_at: nowIso,
      });
      await sb.from("lead_activities").insert({
        lead_id: lead.id,
        kind: "opt_out",
        body: "Opted out via inbound SMS STOP/UNSUBSCRIBE keyword. All outbound messaging suppressed.",
        meta: { source: "arkesel_webhook" },
      });
      await haltLeadEnrollments(String(lead.id), "Lead opted out via SMS", sb).catch(() => {});
      logger.info("webhook.arkesel.opt_out", { lead_id: lead.id }, requestId);
      return NextResponse.json({ ok: true, opted_out: true }, { headers: { "x-request-id": requestId } });
    }
  }

  if (!providerId || !rawStatus) {
    return NextResponse.json(
      { error: "Missing provider message id or status" },
      { status: 400, headers: { "x-request-id": requestId } }
    );
  }

  const normalizedStatus = normaliseArkeselStatus(rawStatus);
  const { data: existing } = await sb
    .from("messages")
    .select("id,lead_id,status")
    .eq("provider_id", providerId)
    .maybeSingle();

  if (!existing) {
    logger.warn("webhook.arkesel.unknown_provider_id", { provider_id: providerId, status: normalizedStatus }, requestId);
    return NextResponse.json(
      { ok: true, updated: false, provider_id: providerId, status: normalizedStatus },
      { headers: { "x-request-id": requestId } }
    );
  }

  const { error: updErr } = await sb
    .from("messages")
    .update({
      status: normalizedStatus,
      error: normalizedStatus === "failed" || normalizedStatus === "rejected" ? errorText : null,
    })
    .eq("id", existing.id);

  if (updErr) {
    logger.error("webhook.arkesel.update_failed", updErr, { message_id: existing.id }, requestId);
    return NextResponse.json({ error: "Failed to update status" }, { status: 500, headers: { "x-request-id": requestId } });
  }

  if (existing.status !== normalizedStatus) {
    await sb.from("lead_activities").insert({
      lead_id: existing.lead_id,
      kind: "sms_status",
      body: `SMS delivery status updated: ${normalizedStatus}${errorText ? ` (${errorText})` : ""}`,
      meta: { message_id: existing.id, provider_id: providerId, status: normalizedStatus },
    });
  }

  logger.info(
    "webhook.arkesel.updated",
    { message_id: existing.id, lead_id: existing.lead_id, status: normalizedStatus },
    requestId
  );

  return NextResponse.json(
    { ok: true, updated: true, provider_id: providerId, status: normalizedStatus },
    { headers: { "x-request-id": requestId } }
  );
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  if (!verifyWebhookSecret(req)) {
    logger.warn("webhook.arkesel.unauthorized", {}, requestId);
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "x-request-id": requestId } });
  }

  const body = await readJsonBody(req, MAX_WEBHOOK_BODY_BYTES);
  if (!body.ok) {
    return NextResponse.json({ error: body.error }, { status: body.status, headers: { "x-request-id": requestId } });
  }

  return processWebhookPayload(body.data, requestId);
}

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  if (!verifyWebhookSecret(req)) {
    logger.warn("webhook.arkesel.unauthorized", {}, requestId);
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "x-request-id": requestId } });
  }

  const sp = new URL(req.url).searchParams;
  const payload = {
    id: sp.get("id") || undefined,
    sms_id: sp.get("sms_id") || undefined,
    message_id: sp.get("message_id") || undefined,
    status: sp.get("status") || undefined,
    delivery_status: sp.get("delivery_status") || undefined,
    error: sp.get("error") || sp.get("reason") || undefined,
    sender: sp.get("sender") || sp.get("from") || undefined,
    recipient: sp.get("recipient") || undefined,
    message: sp.get("message") || undefined,
  };

  return processWebhookPayload(payload, requestId);
}
