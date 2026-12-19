import { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http";
import { clientIp, rateLimit } from "@/lib/ratelimit";
import { getRequestId, logger } from "@/lib/logger";
import { submitLandingPageForm } from "@/modules/landing/service";

const BodySchema = z.object({
  name: z.string().max(160).nullish(),
  company: z.string().max(160).nullish(),
  phone: z.string().max(40).nullish(),
  email: z.string().max(200).nullish(),
  location: z.string().max(160).nullish(),
  marketing_consent: z.boolean().optional(),
  tracking_consent: z.boolean().optional(),
  utm_source: z.string().max(100).nullish(),
  utm_medium: z.string().max(100).nullish(),
  utm_campaign: z.string().max(100).nullish(),
});

export async function POST(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const requestId = getRequestId(req);
  if (!rateLimit(`lp:${clientIp(req)}`, 10)) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { "x-request-id": requestId } });
  }

  const body = await readJsonBody(req, 16_384);
  if (!body.ok) {
    return NextResponse.json({ error: body.error }, { status: body.status });
  }
  const parsed = BodySchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  const { slug } = await params;
  try {
    const result = await submitLandingPageForm({
      slug,
      name: parsed.data.name,
      company: parsed.data.company,
      phone: parsed.data.phone,
      email: parsed.data.email,
      location: parsed.data.location,
      marketingConsent: parsed.data.marketing_consent,
      trackingConsent: parsed.data.tracking_consent,
      utmSource: parsed.data.utm_source,
      utmMedium: parsed.data.utm_medium,
      utmCampaign: parsed.data.utm_campaign,
      referrer: req.headers.get("referer"),
    });
    return NextResponse.json(result, { headers: { "x-request-id": requestId } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Submission failed";
    logger.warn("landing_page.submit_failed", { slug, error: msg }, requestId);
    return NextResponse.json({ error: msg }, { status: 400, headers: { "x-request-id": requestId } });
  }
}
