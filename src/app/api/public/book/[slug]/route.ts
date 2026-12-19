import { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http";
import { clientIp, rateLimit } from "@/lib/ratelimit";
import { bookMeeting } from "@/modules/conversion/service";

const BookSchema = z.object({
  attendee_name: z.string().min(2).max(140),
  attendee_phone: z.string().max(40).optional(),
  attendee_email: z.string().email().max(200).optional(),
  starts_at: z.string().min(10).max(60),
  calendar_provider: z.enum(["google", "outlook", "ics"]).default("google"),
});

export async function POST(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  if (!rateLimit(`book:${clientIp(req)}`, 10)) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }
  const body = await readJsonBody(req, 8192);
  if (!body.ok) return NextResponse.json({ error: body.error }, { status: body.status });
  const parsed = BookSchema.safeParse(body.data);
  if (!parsed.success) return NextResponse.json({ error: "Invalid booking details" }, { status: 400 });

  const { slug } = await params;
  try {
    const res = await bookMeeting({
      bookingSlug: slug,
      attendeeName: parsed.data.attendee_name,
      attendeePhone: parsed.data.attendee_phone || null,
      attendeeEmail: parsed.data.attendee_email || null,
      startsAt: parsed.data.starts_at,
      calendarProvider: parsed.data.calendar_provider,
    });
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Booking failed" }, { status: 400 });
  }
}
