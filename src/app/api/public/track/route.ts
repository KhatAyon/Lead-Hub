import { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http";
import { clientIp, rateLimit } from "@/lib/ratelimit";
import { getRequestId } from "@/lib/logger";
import { recordVisitorEvent } from "@/modules/landing/service";

const TrackSchema = z.object({
  visitor_id: z.string().min(1).max(120),
  lead_id: z.string().uuid().nullish(),
  event_type: z.enum([
    "page_view",
    "pricing_visited",
    "form_started",
    "form_abandoned",
    "form_submitted",
    "lead_magnet_delivered",
    "email_opened",
    "email_clicked",
  ]),
  page_path: z.string().max(300).nullish(),
  landing_page_slug: z.string().max(80).nullish(),
  consent_granted: z.boolean(),
  metadata: z.record(z.unknown()).optional(),
});

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  if (!rateLimit(`track:${clientIp(req)}`, 30)) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { "x-request-id": requestId } });
  }

  const body = await readJsonBody(req, 8192);
  if (!body.ok) return NextResponse.json({ error: body.error }, { status: body.status });
  const parsed = TrackSchema.safeParse(body.data);
  if (!parsed.success) return NextResponse.json({ error: "Invalid tracking event" }, { status: 400 });

  const res = await recordVisitorEvent({
    visitorId: parsed.data.visitor_id,
    leadId: parsed.data.lead_id,
    eventType: parsed.data.event_type,
    pagePath: parsed.data.page_path,
    landingPageSlug: parsed.data.landing_page_slug,
    consentGranted: parsed.data.consent_granted,
    metadata: parsed.data.metadata,
  });

  return NextResponse.json(res, { headers: { "x-request-id": requestId } });
}
