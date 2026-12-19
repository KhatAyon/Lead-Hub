import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { sanitizeSingleLine, sanitizeText } from "@/lib/sanitize";
import MeetingsConversionClient, {
  type BookingLinkUi,
  type MeetingUiRow,
  type QuoteConversionRow,
} from "@/components/MeetingsConversionClient";

export default async function MeetingsPage() {
  const staff = await requireStaff();
  if (!staff) redirect("/login");

  const sb = supabaseAdmin();
  const [linksRes, meetingsRes, quotesRes, leadsRes] = await Promise.all([
    sb.from("booking_links").select("*").order("created_at", { ascending: true }),
    sb.from("meetings").select("*").order("starts_at", { ascending: false }).limit(50),
    sb.from("quotes").select("*").order("created_at", { ascending: false }).limit(40),
    sb.from("leads").select("id,name,company,email,phone").order("created_at", { ascending: false }).limit(100),
  ]);

  const leadMap = new Map<string, string>();
  const leadOptions: Array<{ id: string; label: string }> = [];
  for (const l of leadsRes.data || []) {
    const label = [sanitizeSingleLine(l.name, 80), sanitizeSingleLine(l.company, 80)].filter(Boolean).join(" · ") || "Lead";
    leadMap.set(String(l.id), label);
    leadOptions.push({ id: String(l.id), label });
  }

  const bookingLinks: BookingLinkUi[] = (linksRes.data || []).map((b) => ({
    id: String(b.id),
    slug: sanitizeSingleLine(b.slug, 80),
    title: sanitizeSingleLine(b.title, 160),
    duration_minutes: Number(b.duration_minutes || 30),
    host_email: sanitizeSingleLine(b.host_email, 160),
    calendar_provider: sanitizeSingleLine(b.calendar_provider, 20),
  }));

  const meetings: MeetingUiRow[] = (meetingsRes.data || []).map((m) => ({
    id: String(m.id),
    lead_id: m.lead_id ? String(m.lead_id) : null,
    lead_label: m.lead_id ? leadMap.get(String(m.lead_id)) || "Lead" : sanitizeSingleLine(m.attendee_name, 100),
    title: sanitizeSingleLine(m.title, 160),
    starts_at: String(m.starts_at),
    status: sanitizeSingleLine(m.status, 30),
    calendar_provider: sanitizeSingleLine(m.calendar_provider, 20),
    calendar_url: m.calendar_url ? String(m.calendar_url) : null,
    handoff_notes: m.handoff_notes ? sanitizeText(m.handoff_notes, 1000) : null,
    reminder_24h_sent_at: m.reminder_24h_sent_at ? String(m.reminder_24h_sent_at) : null,
  }));

  const quotes: QuoteConversionRow[] = (quotesRes.data || []).map((q) => ({
    id: String(q.id),
    lead_id: q.lead_id ? String(q.lead_id) : null,
    lead_label: q.lead_id ? leadMap.get(String(q.lead_id)) || "Lead" : "Customer",
    quote_number: sanitizeSingleLine(q.quote_number, 60),
    total_pesewas: Number(q.total_pesewas || 0),
    esign_status: sanitizeSingleLine(q.esign_status || "pending", 30),
    esign_token: q.esign_token ? String(q.esign_token) : null,
    esign_signer_name: q.esign_signer_name ? sanitizeSingleLine(q.esign_signer_name, 120) : null,
    paystack_status: sanitizeSingleLine(q.paystack_status || "unpaid", 30),
    paystack_url: q.paystack_url ? String(q.paystack_url) : null,
    payment_method: q.payment_method ? sanitizeSingleLine(q.payment_method, 30) : "paystack",
  }));

  const defaultDate = new Date(Date.now() + 86_400_000);
  defaultDate.setUTCHours(10, 0, 0, 0);
  const defaultStartsAt = defaultDate.toISOString().slice(0, 16);

  return (
    <MeetingsConversionClient
      bookingLinks={bookingLinks}
      initialMeetings={meetings}
      initialQuotes={quotes}
      leadOptions={leadOptions}
      canWrite={staff.role !== "viewer"}
      defaultStartsAt={defaultStartsAt}
    />
  );
}
