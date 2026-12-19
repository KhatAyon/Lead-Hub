import { NextResponse } from "next/server";
import { z } from "zod";
import { honeyBotReply, type BotMessage } from "@/lib/gemini";
import { upsertLead } from "@/lib/leads";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { clientIp, rateLimit } from "@/lib/ratelimit";
import { readJsonBody } from "@/lib/http";
import { sanitizeHttpUrl, sanitizeText } from "@/lib/sanitize";
import { CONSENT_NOTICE_HONEYBOT, isStopKeyword, OPT_OUT_CONFIRMATION_REPLY } from "@/lib/compliance";
import { getRequestId, logger } from "@/lib/logger";
import { haltLeadEnrollments } from "@/lib/sequences";
import { buildWhatsAppHandoff } from "@/lib/honeybot";

const MAX_BOT_BODY_BYTES = 8_192; // 8 KB

const Body = z.object({
  session_id: z
    .string()
    .trim()
    .min(8)
    .max(100)
    .regex(/^[A-Za-z0-9_-]+$/),
  message: z.string().trim().min(1).max(1000),
  page_url: z
    .string()
    .trim()
    .max(500)
    .refine((v) => !v || sanitizeHttpUrl(v) !== null, "Invalid URL")
    .nullish(),
  utm_campaign: z.string().trim().max(100).nullish(),
  consent_text: z.string().trim().max(1000).nullish(),
  marketing_consent: z.boolean().nullish(),
  stream: z.boolean().optional(),
});

const SessionIdSchema = z
  .string()
  .trim()
  .min(8)
  .max(100)
  .regex(/^[A-Za-z0-9_-]+$/);

export async function OPTIONS() {
  return new NextResponse(null, { status: 204 });
}

/** Restores visitor conversation memory for a given session_id (no PII from other tables). */
export async function GET(req: Request) {
  const requestId = getRequestId(req);
  if (!rateLimit(`bot_get:${clientIp(req)}`, 30)) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { "x-request-id": requestId } });
  }
  const url = new URL(req.url);
  const parsed = SessionIdSchema.safeParse(url.searchParams.get("session_id") || "");
  if (!parsed.success) {
    return NextResponse.json({ messages: [] }, { headers: { "x-request-id": requestId } });
  }
  try {
    const { data } = await supabaseAdmin()
      .from("bot_conversations")
      .select("messages")
      .eq("session_id", parsed.data)
      .maybeSingle();
    const raw = Array.isArray(data?.messages) ? (data.messages as BotMessage[]) : [];
    const messages = raw.slice(-30).map((m) => ({
      role: m.role === "user" ? "user" : "model",
      text: sanitizeText(m.text, 1500),
    }));
    return NextResponse.json({ messages }, { headers: { "Cache-Control": "no-store", "x-request-id": requestId } });
  } catch {
    return NextResponse.json({ messages: [] }, { headers: { "x-request-id": requestId } });
  }
}

function createSseReplyResponse(
  payload: {
    reply: string;
    captured: boolean;
    ready_to_hand_off?: boolean;
    opted_out?: boolean;
    recommended_products?: unknown[];
    whatsapp_handoff?: unknown;
  },
  requestId: string
): Response {
  const encoder = new TextEncoder();
  const words = payload.reply.split(/(\s+)/).filter(Boolean);
  const stream = new ReadableStream({
    async start(controller) {
      try {
        // Stream verified, guardrail-checked reply smoothly in small token chunks
        const chunkSize = 3;
        for (let i = 0; i < words.length; i += chunkSize) {
          const piece = words.slice(i, i + chunkSize).join("");
          controller.enqueue(encoder.encode(`event: delta\ndata: ${JSON.stringify({ text: piece })}\n\n`));
          if (words.length > chunkSize) {
            await new Promise((r) => setTimeout(r, 12));
          }
        }
        controller.enqueue(encoder.encode(`event: done\ndata: ${JSON.stringify(payload)}\n\n`));
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "x-request-id": requestId,
    },
  });
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  if (!rateLimit(`bot:${clientIp(req)}`, 20)) {
    logger.warn("bot.rate_limited", {}, requestId);
    return NextResponse.json(
      { reply: "You're sending messages quickly — please try again in a moment." },
      { status: 429, headers: { "x-request-id": requestId } }
    );
  }

  const body = await readJsonBody(req, MAX_BOT_BODY_BYTES);
  if (!body.ok) {
    return NextResponse.json({ error: body.error }, { status: body.status });
  }

  const parsed = Body.safeParse(body.data);
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });

  const session_id = parsed.data.session_id;
  const wantsStream =
    parsed.data.stream === true ||
    (req.headers.get("accept") || "").toLowerCase().includes("text/event-stream");
  const message = sanitizeText(parsed.data.message, 1000);
  if (!message) return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  const page_url = parsed.data.page_url ? sanitizeHttpUrl(parsed.data.page_url) : null;
  const utm_campaign = parsed.data.utm_campaign ? sanitizeText(parsed.data.utm_campaign, 100) : undefined;
  const consent_text =
    (parsed.data.consent_text ? sanitizeText(parsed.data.consent_text, 1000) : "") || CONSENT_NOTICE_HONEYBOT;

  const sb = supabaseAdmin();
  const { data: convo } = await sb.from("bot_conversations").select("*").eq("session_id", session_id).maybeSingle();
  const userTurn: BotMessage = { role: "user", text: message };
  const history: BotMessage[] = [...((convo?.messages as BotMessage[]) || []), userTurn].slice(-30);
  let leadId: string | null = convo?.lead_id || null;

  // Handle STOP / UNSUBSCRIBE keywords immediately without invoking Gemini.
  if (isStopKeyword(message)) {
    const nowIso = new Date().toISOString();
    if (leadId) {
      await sb
        .from("leads")
        .update({
          opted_out: true,
          opted_out_at: nowIso,
          opted_out_reason: "Inbound keyword (STOP/UNSUBSCRIBE via HoneyBot)",
          marketing_consent: false,
          consent_status: "declined",
          next_followup_at: null,
        })
        .eq("id", leadId);
      await sb.from("lead_activities").insert({
        lead_id: leadId,
        kind: "opt_out",
        body: "Opted out via HoneyBot STOP/UNSUBSCRIBE keyword. All outbound messaging suppressed.",
        meta: { source: "honeybot" },
      });
      await haltLeadEnrollments(leadId, "Lead opted out via HoneyBot", sb).catch(() => {});
    }
    history.push({ role: "model", text: OPT_OUT_CONFIRMATION_REPLY });
    const row = { session_id, messages: history, lead_id: leadId, page_url, updated_at: nowIso };
    if (convo) await sb.from("bot_conversations").update(row).eq("id", convo.id);
    else await sb.from("bot_conversations").insert(row);
    const optOutPayload = { reply: OPT_OUT_CONFIRMATION_REPLY, captured: Boolean(leadId), opted_out: true };
    if (wantsStream) return createSseReplyResponse(optOutPayload, requestId);
    return NextResponse.json(optOutPayload, { headers: { "x-request-id": requestId } });
  }

  // If this returning visitor already has a linked lead, treat the new message as a reply and halt sequences
  if (leadId) {
    await haltLeadEnrollments(leadId, "Lead replied via HoneyBot", sb).catch(() => {});
  }

  let result;
  try {
    result = await honeyBotReply(history);
  } catch (e: unknown) {
    logger.error("bot.reply_failed", e, {}, requestId);
    return NextResponse.json({
      reply: "Sorry, I'm having trouble right now. Please WhatsApp us on +233 50 260 6270 and we'll help right away.",
    });
  }

  const safeReply = sanitizeText(result.reply, 1500) || "Please WhatsApp us on +233 50 260 6270 and we'll help right away.";
  history.push({ role: "model", text: safeReply });

  const cap = result.capture;
  if (cap && (cap.phone || cap.email)) {
    try {
      const transcript = history.map((m) => `${m.role}: ${m.text}`).join("\n");
      const { lead } = await upsertLead(
        {
          name: cap.name,
          company: cap.company,
          phone: cap.phone,
          email: cap.email,
          interest: cap.interest,
          source: "honeybot",
          message,
          transcript,
          utm_campaign,
          landing_page: page_url,
          referrer: req.headers.get("referer"),
          marketing_consent: typeof parsed.data.marketing_consent === "boolean" ? parsed.data.marketing_consent : false,
          consent_source: "honeybot",
          consent_text,
          consent_at: new Date().toISOString(),
        },
        { score: result.ready_to_hand_off }
      );
      leadId = lead.id;
    } catch (e: unknown) {
      logger.error("bot.capture_failed", e, {}, requestId);
    }
  }

  const row = { session_id, messages: history, lead_id: leadId, page_url, updated_at: new Date().toISOString() };
  if (convo) await sb.from("bot_conversations").update(row).eq("id", convo.id);
  else await sb.from("bot_conversations").insert(row);

  logger.info("bot.replied", { captured: Boolean(leadId), stream: wantsStream }, requestId);
  const responsePayload = {
    reply: safeReply,
    captured: Boolean(leadId),
    ready_to_hand_off: Boolean(result.ready_to_hand_off),
    recommended_products: result.recommended_products || [],
    whatsapp_handoff:
      result.whatsapp_handoff ||
      buildWhatsAppHandoff({ capture: result.capture, latestUserMessage: message }),
  };

  if (wantsStream) {
    return createSseReplyResponse(responsePayload, requestId);
  }
  return NextResponse.json(responsePayload, { headers: { "x-request-id": requestId } });
}
