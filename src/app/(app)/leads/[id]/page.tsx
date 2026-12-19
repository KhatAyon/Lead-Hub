import { notFound } from "next/navigation";
import { z } from "zod";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { canWritePlatform, requireStaff } from "@/lib/supabase/server";
import { waLink } from "@/lib/format";
import { sanitizeHttpUrl, sanitizeSingleLine, sanitizeStringArray, sanitizeText } from "@/lib/sanitize";
import { resolveConsentStatus } from "@/lib/compliance";
import { getDefaultWhatsAppTemplate, isWhatsAppEnabled, isWithinWhatsApp24hWindow } from "@/lib/whatsapp";
import { isErpWebhookConfigured } from "@/lib/quotes";
import { canAccessLead, getLeadSlaStatus, listActiveStaff } from "@/lib/team";
import {
  normalizeDecisionMakerStatus,
  normalizeQualification,
  normalizeResearchProfile,
  score100To10,
} from "@/lib/lead-profile";
import LeadProfileClient, {
  type LeadMeetingSummary,
  type LeadProfileData,
  type LeadQuoteSummary,
  type ProfileTimelineItem,
} from "@/components/LeadProfileClient";
import type { LeadTaskItem } from "@/components/LeadTasksCard";

const UuidSchema = z.string().uuid();

export default async function LeadPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UuidSchema.safeParse(id).success) notFound();

  const staff = await requireStaff();
  if (!staff) notFound();
  const sb = supabaseAdmin();
  const { data: lead } = await sb.from("leads").select("*").eq("id", id).maybeSingle();
  if (!lead) notFound();
  if (!canAccessLead(staff, lead)) notFound();

  const [actsRes, msgsRes, quotesRes, meetingsRes, convoRes, tasksRes, staffList] = await Promise.all([
    sb.from("lead_activities").select("*").eq("lead_id", id).order("created_at", { ascending: false }).limit(100),
    sb.from("messages").select("*").eq("lead_id", id).order("created_at", { ascending: false }).limit(50),
    sb
      .from("quotes")
      .select("id,quote_number,erp_quote_id,paystack_url,mode,total_pesewas,created_at,esign_status,paystack_status")
      .eq("lead_id", id)
      .order("created_at", { ascending: false })
      .limit(10),
    sb
      .from("meetings")
      .select("id,title,starts_at,status,calendar_provider,calendar_url")
      .eq("lead_id", id)
      .order("starts_at", { ascending: false })
      .limit(10),
    sb.from("bot_conversations").select("messages").eq("lead_id", id).order("updated_at", { ascending: false }).limit(1).maybeSingle(),
    sb
      .from("lead_tasks")
      .select("id,title,assigned_to,due_at,completed_at")
      .eq("lead_id", id)
      .order("completed_at", { ascending: true, nullsFirst: true })
      .order("due_at", { ascending: true }),
    listActiveStaff(sb),
  ]);

  const acts = actsRes.data;
  const msgs = msgsRes.data;
  const quotes: LeadQuoteSummary[] = (quotesRes.data || []).map((q) => ({
    id: String(q.id),
    quote_number: sanitizeSingleLine(q.quote_number, 60),
    total_pesewas: Number(q.total_pesewas || 0),
    created_at: String(q.created_at),
    paystack_url: q.paystack_url ? sanitizeHttpUrl(q.paystack_url) : null,
    esign_status: q.esign_status ? sanitizeSingleLine(q.esign_status, 30) : null,
    paystack_status: q.paystack_status ? sanitizeSingleLine(q.paystack_status, 30) : null,
  }));
  const meetings: LeadMeetingSummary[] = (meetingsRes.data || []).map((m) => ({
    id: String(m.id),
    title: sanitizeSingleLine(m.title, 160),
    starts_at: String(m.starts_at),
    status: sanitizeSingleLine(m.status, 30),
    calendar_provider: sanitizeSingleLine(m.calendar_provider, 20),
    calendar_url: m.calendar_url ? sanitizeHttpUrl(m.calendar_url) : null,
  }));
  const convo = convoRes.data;
  const botMessages = Array.isArray(convo?.messages)
    ? (convo.messages as Array<{ role: string; text: string }>).map((m) => ({
        role: m.role === "user" ? "user" : "assistant",
        text: sanitizeText(m.text, 2000),
      }))
    : [];

  const tasks: LeadTaskItem[] = (tasksRes.data || []).map((t) => ({
    id: String(t.id),
    title: sanitizeSingleLine(t.title, 240),
    assigned_to: t.assigned_to ? sanitizeSingleLine(t.assigned_to, 200) : null,
    due_at: t.due_at ? String(t.due_at) : null,
    completed_at: t.completed_at ? String(t.completed_at) : null,
  }));

  const sla = getLeadSlaStatus(lead);
  const staffOptions =
    staffList.length > 0
      ? staffList.map((m) => ({ email: m.email, display_name: m.display_name }))
      : [{ email: staff.email, display_name: null }];

  const timelineItems: ProfileTimelineItem[] = [
    ...(msgs || []).map((m) => ({
      key: `msg-${m.id}`,
      ts: String(m.sent_at || m.created_at),
      kind: "message" as const,
      channel: sanitizeSingleLine(m.channel, 20),
      direction: sanitizeSingleLine(m.direction, 20),
      status: sanitizeSingleLine(m.status, 30),
      purpose: sanitizeSingleLine(m.purpose, 30),
      body: sanitizeText(m.body, 2000),
      error: m.error ? sanitizeSingleLine(m.error, 300) : null,
      providerId: m.provider_id ? sanitizeSingleLine(m.provider_id, 100) : null,
      templateName: m.template_name ? sanitizeSingleLine(m.template_name, 128) : null,
    })),
    ...(acts || []).map((a) => {
      const meta = (a.meta && typeof a.meta === "object" ? a.meta : {}) as Record<string, unknown>;
      const quoteRecId = typeof meta.quote_record_id === "string" ? meta.quote_record_id : null;
      const quotePaystack = typeof meta.paystack_url === "string" ? sanitizeHttpUrl(meta.paystack_url) : null;
      return {
        key: `act-${a.id}`,
        ts: String(a.created_at),
        kind: "activity" as const,
        activityKind: sanitizeSingleLine(a.kind, 60),
        author: a.author ? sanitizeSingleLine(a.author, 120) : null,
        body: sanitizeText(a.body, 2000),
        quotePrintUrl: quoteRecId && UuidSchema.safeParse(quoteRecId).success ? `/api/quotes/${quoteRecId}/print` : null,
        paystackUrl: quotePaystack,
      };
    }),
  ].sort((a, b) => new Date(b.ts).getTime() - new Date(a.ts).getTime());

  const optedOut = Boolean(lead.opted_out);
  const consentStatus = resolveConsentStatus(lead);
  const consentLabel =
    consentStatus === "granted"
      ? "Confirmed (marketing + transactional)"
      : consentStatus === "declined"
        ? "Declined (transactional / 1:1 only)"
        : "Unknown — legacy contact (transactional / 1:1 only; no bulk marketing)";

  const firstTouchSummary = [
    sanitizeSingleLine(lead.first_touch_utm_source, 80),
    sanitizeSingleLine(lead.first_touch_utm_medium, 80),
    sanitizeSingleLine(lead.first_touch_utm_campaign, 80),
  ]
    .filter(Boolean)
    .join(" / ");
  const lastTouchSummary = [
    sanitizeSingleLine(lead.last_touch_utm_source, 80),
    sanitizeSingleLine(lead.last_touch_utm_medium, 80),
    sanitizeSingleLine(lead.last_touch_utm_campaign, 80),
  ]
    .filter(Boolean)
    .join(" / ");

  const score100 = Number(lead.score || 0);
  const qualification = normalizeQualification(
    lead.qualification,
    score100,
    lead.next_followup_at ? String(lead.next_followup_at) : null
  );
  const researchProfile = normalizeResearchProfile(lead.research_profile);

  const profileData: LeadProfileData = {
    id: String(lead.id),
    name: sanitizeSingleLine(lead.name, 200),
    company: sanitizeSingleLine(lead.company, 200),
    contact_role: sanitizeSingleLine(lead.contact_role, 120),
    phone: sanitizeSingleLine(lead.phone, 40),
    email: sanitizeSingleLine(lead.email, 200),
    whatsapp_number: sanitizeSingleLine(lead.whatsapp_number || lead.phone, 40),
    track: sanitizeSingleLine(lead.track || "unknown", 40),
    industry: sanitizeSingleLine(lead.industry, 120),
    location: sanitizeSingleLine(lead.location, 200),
    website: sanitizeSingleLine(lead.website, 300),
    social_media: sanitizeSingleLine(lead.social_media, 240),
    decision_maker_status: normalizeDecisionMakerStatus(lead.decision_maker_status),
    stage: sanitizeSingleLine(lead.stage || "new", 40),
    temperature: sanitizeSingleLine(lead.temperature || "cold", 20),
    score: score100To10(score100),
    est_value_ghs: Number(lead.est_value_ghs || 0),
    source: sanitizeSingleLine(lead.source, 60),
    campaign: sanitizeSingleLine(lead.utm_campaign, 100),
    interest: sanitizeText(lead.interest, 2000),
    message: sanitizeText(lead.message, 4000),
    assigned_to: lead.assigned_to ? sanitizeSingleLine(lead.assigned_to, 200) : null,
    sla_overdue: sla.overdue,
    sla_label: sla.label,
    next_followup_at: lead.next_followup_at ? String(lead.next_followup_at) : null,
    last_contacted_at: lead.last_contacted_at ? String(lead.last_contacted_at) : null,
    last_inbound_at: lead.last_inbound_at ? String(lead.last_inbound_at) : null,
    within24hWindow: isWithinWhatsApp24hWindow(lead.last_inbound_at),
    unreadInboundCount: Number(lead.unread_inbound_count || 0),
    ai_summary: sanitizeText(lead.ai_summary, 1500),
    ai_next_action: sanitizeSingleLine(lead.ai_next_action, 500),
    ai_reasons: sanitizeStringArray(lead.ai_reasons, 10, 300),
    ai_scored_at: lead.ai_scored_at ? String(lead.ai_scored_at) : null,
    ai_suggested_reply: sanitizeText(lead.ai_suggested_reply, 1000),
    ai_suggested_reply_at: lead.ai_suggested_reply_at ? String(lead.ai_suggested_reply_at) : null,
    firstTouchSummary,
    firstLanding: sanitizeSingleLine(lead.first_touch_landing_page, 200),
    firstReferrer: sanitizeSingleLine(lead.first_touch_referrer, 200),
    lastTouchSummary,
    lastLanding: sanitizeSingleLine(lead.last_touch_landing_page, 200),
    lastReferrer: sanitizeSingleLine(lead.last_touch_referrer, 200),
    promoCodes: sanitizeStringArray(lead.promo_codes, 10, 30),
    tags: sanitizeStringArray(lead.tags, 30, 60),
    optedOut,
    optedOutReason: sanitizeSingleLine(lead.opted_out_reason, 300),
    marketingConsent: lead.marketing_consent ?? null,
    consentStatus,
    consentLabel,
    consentSource: sanitizeSingleLine(lead.consent_source, 100),
    consentAt: lead.consent_at ? String(lead.consent_at) : null,
    consentText: sanitizeText(lead.consent_text, 1000),
    waUrl: optedOut ? null : waLink(lead.whatsapp_number || lead.phone),
    whatsAppEnabled: isWhatsAppEnabled(),
    defaultWhatsAppTemplate: getDefaultWhatsAppTemplate(),
    erpConfigured: isErpWebhookConfigured(),
    latestQuoteId: sanitizeSingleLine(lead.latest_quote_id, 120),
    latestQuoteTotalPesewas: typeof lead.latest_quote_total_pesewas === "number" ? lead.latest_quote_total_pesewas : null,
    latestQuoteRecordId: quotes[0]?.id ?? null,
    latestPaystackUrl: sanitizeHttpUrl(lead.latest_quote_paystack_url),
    research_profile: researchProfile,
    qualification,
  };

  return (
    <LeadProfileClient
      lead={profileData}
      quotes={quotes}
      meetings={meetings}
      botMessages={botMessages}
      tasks={tasks}
      timelineItems={timelineItems}
      staffOptions={staffOptions}
      currentUserEmail={staff.email}
      isAdmin={staff.role === "admin"}
      canWrite={canWritePlatform(staff.role)}
    />
  );
}
