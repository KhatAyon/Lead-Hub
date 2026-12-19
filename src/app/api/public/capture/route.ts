import { NextResponse } from "next/server";
import { z } from "zod";
import { upsertLead } from "@/lib/leads";
import { clientIp, rateLimit } from "@/lib/ratelimit";
import { readJsonBody } from "@/lib/http";
import { CONSENT_NOTICE_FORM } from "@/lib/compliance";
import { getRequestId, logger } from "@/lib/logger";

const MAX_CAPTURE_BODY_BYTES = 16_384; // 16 KB

const Body = z.object({
  name: z.string().max(200).nullish(),
  company: z.string().max(200).nullish(),
  phone: z.string().max(40).nullish(),
  email: z.string().max(200).nullish(),
  location: z.string().max(200).nullish(),
  source: z
    .enum(["website_form", "bulk_quote", "newsletter", "qr_refill", "expo", "lead_magnet", "contact"])
    .default("website_form"),
  track: z.enum(["b2c", "horeca", "manufacturer", "csr_beekeeping", "unknown"]).optional(),
  interest: z.string().max(1000).nullish(),
  message: z.string().max(3000).nullish(),
  utm_source: z.string().max(100).nullish(),
  utm_medium: z.string().max(100).nullish(),
  utm_campaign: z.string().max(100).nullish(),
  landing_page: z.string().max(500).nullish(),
  referrer: z.string().max(500).nullish(),
  promo_code: z.string().max(40).nullish(),
  marketing_consent: z.boolean().nullish(),
  consent_text: z.string().max(1000).nullish(),
  consent_source: z.string().max(100).nullish(),
  website: z.string().max(200).nullish(), // honeypot
});

export async function OPTIONS() {
  return new NextResponse(null, { status: 204 });
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  if (!rateLimit(`capture:${clientIp(req)}`, 10)) {
    logger.warn("capture.rate_limited", {}, requestId);
    return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { "x-request-id": requestId } });
  }

  const body = await readJsonBody(req, MAX_CAPTURE_BODY_BYTES);
  if (!body.ok) {
    return NextResponse.json({ error: body.error }, { status: body.status });
  }

  const parsed = Body.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  const { website, ...data } = parsed.data;
  if (website && website.trim()) return NextResponse.json({ ok: true }); // bots fill the honeypot; silently accept

  const consentText = (data.consent_text && data.consent_text.trim()) || CONSENT_NOTICE_FORM;
  const consentSource = (data.consent_source && data.consent_source.trim()) || data.source;
  const marketingConsent = typeof data.marketing_consent === "boolean" ? data.marketing_consent : false;

  try {
    const { lead, isNew } = await upsertLead({
      ...data,
      marketing_consent: marketingConsent,
      consent_source: consentSource,
      consent_text: consentText,
      consent_at: new Date().toISOString(),
    });
    logger.info(
      "capture.saved",
      {
        lead_id: lead.id,
        isNew,
        source: data.source,
        track: lead.track || data.track || "unknown",
        utm_campaign: data.utm_campaign || null,
        opted_out: Boolean(lead.opted_out),
      },
      requestId
    );
    return NextResponse.json(
      {
        ok: true,
        id: lead.id,
        isNew,
        source: lead.source || data.source,
        track: lead.track || data.track || "unknown",
        utm_campaign: lead.utm_campaign || data.utm_campaign || null,
        opted_out: Boolean(lead.opted_out),
      },
      { headers: { "x-request-id": requestId } }
    );
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "";
    if (msg === "A name, phone or email is required") {
      return NextResponse.json({ error: msg }, { status: 400, headers: { "x-request-id": requestId } });
    }
    logger.error("capture.failed", e, { source: data.source }, requestId);
    return NextResponse.json({ error: "Failed to save lead" }, { status: 500, headers: { "x-request-id": requestId } });
  }
}
