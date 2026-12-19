import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "../../lib/supabase/admin";
import { recordAudit } from "../../lib/audit";
import { checkOutboundAllowed } from "../../lib/compliance";
import { sendEmailToLead } from "../../lib/email";
import { normalisePhone, upsertLead } from "../../lib/leads";
import { logger } from "../../lib/logger";
import { sanitizeEmailAddress, sanitizeSingleLine, sanitizeText } from "../../lib/sanitize";
import { haltLeadEnrollments } from "../../lib/sequences";
import { sendSmsToLead } from "../../lib/sms";
import { isAddressSuppressed } from "../compliance/suppression";
import { emitEvent } from "../events/bus";
import { isOutreachDryRun } from "../messaging/adapter";

export type CalendarProvider = "google" | "outlook" | "ics";

function toGoogleUtcStamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

export function buildGoogleCalendarUrl(input: {
  title: string;
  startsAt: Date;
  endsAt: Date;
  details?: string;
  location?: string;
}): string {
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: sanitizeSingleLine(input.title, 140),
    dates: `${toGoogleUtcStamp(input.startsAt)}/${toGoogleUtcStamp(input.endsAt)}`,
    details: sanitizeText(input.details || "", 800),
    location: sanitizeSingleLine(input.location || "The Honey Palace Africa Ltd / Video Call", 160),
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export function buildOutlookCalendarUrl(input: {
  title: string;
  startsAt: Date;
  endsAt: Date;
  details?: string;
  location?: string;
}): string {
  const params = new URLSearchParams({
    path: "/calendar/action/compose",
    rru: "addevent",
    subject: sanitizeSingleLine(input.title, 140),
    startdt: input.startsAt.toISOString(),
    enddt: input.endsAt.toISOString(),
    body: sanitizeText(input.details || "", 800),
    location: sanitizeSingleLine(input.location || "Online / Accra", 160),
  });
  return `https://outlook.live.com/calendar/0/deeplink/compose?${params.toString()}`;
}

export function buildIcsContent(input: {
  id: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  details?: string;
  hostEmail?: string;
}): string {
  const cleanSummary = sanitizeSingleLine(input.title, 140).replace(/[\r\n,;]/g, " ");
  const cleanDesc = sanitizeSingleLine(input.details || "", 500).replace(/[\r\n,;]/g, " ");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//The Honey Palace Africa Ltd//Leads Hub//EN",
    "BEGIN:VEVENT",
    `UID:${input.id}@thehoneypalaceafrica.com`,
    `DTSTAMP:${toGoogleUtcStamp(new Date())}`,
    `DTSTART:${toGoogleUtcStamp(input.startsAt)}`,
    `DTEND:${toGoogleUtcStamp(input.endsAt)}`,
    `SUMMARY:${cleanSummary}`,
    `DESCRIPTION:${cleanDesc}`,
    `ORGANIZER:mailto:${sanitizeEmailAddress(input.hostEmail) || "sales@thehoneypalaceafrica.com"}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
}

function buildHandoffNotesSummary(
  lead: Record<string, unknown>,
  activities: Array<Record<string, unknown>>,
  title: string,
  startsAtIso: string
): string {
  const recentActs = activities
    .slice(0, 4)
    .map((a) => `- [${String(a.kind)}] ${sanitizeSingleLine(a.body, 140)}`)
    .join("\n");

  return [
    `PRE-CALL LEAD HANDOFF BRIEF — ${title} (${startsAtIso.slice(0, 16).replace("T", " ")} GMT)`,
    `Prospect: ${sanitizeSingleLine(lead.name || lead.company || "Unnamed", 120)}${
      lead.company ? ` @ ${sanitizeSingleLine(lead.company, 100)}` : ""
    }`,
    `Track: ${String(lead.track || "unknown")} · Score: ${Number(lead.score || 0)} (${String(lead.temperature || "cold")}) · Est Value: GHS ${Number(
      lead.est_value_ghs || 0
    )}`,
    `Interest: ${sanitizeSingleLine(lead.interest || "Not specified", 220)}`,
    lead.ai_summary ? `AI Summary: ${sanitizeSingleLine(lead.ai_summary, 300)}` : "",
    recentActs ? `Recent Timeline:\n${recentActs}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Books a meeting, automatically moves the lead to `meeting` stage,
 * cancels remaining nurture sequence steps, generates pre-call handoff notes,
 * and creates a Google / Outlook calendar link.
 */
export async function bookMeeting(input: {
  bookingSlug?: string | null;
  leadId?: string | null;
  attendeeName?: string | null;
  attendeeEmail?: string | null;
  attendeePhone?: string | null;
  hostEmail?: string | null;
  title?: string | null;
  startsAt: string | Date;
  durationMinutes?: number;
  timezone?: string;
  calendarProvider?: CalendarProvider;
  actorEmail?: string | null;
  sb?: SupabaseClient;
}): Promise<{
  ok: true;
  meetingId: string;
  leadId: string;
  stage: "meeting";
  haltedSequences: number;
  handoffNotes: string;
  calendarUrl: string;
  ics: string;
}> {
  const sb = input.sb || supabaseAdmin();
  const startsAt = input.startsAt instanceof Date ? input.startsAt : new Date(input.startsAt);
  if (!Number.isFinite(startsAt.getTime())) {
    throw new Error("Invalid meeting start date/time.");
  }

  let bookingLink: Record<string, unknown> | null = null;
  if (input.bookingSlug) {
    const { data } = await sb
      .from("booking_links")
      .select("*")
      .eq("slug", sanitizeSingleLine(input.bookingSlug, 80).toLowerCase())
      .maybeSingle();
    if (data) bookingLink = data as Record<string, unknown>;
  }

  const durationMinutes = Math.max(
    10,
    Math.min(180, input.durationMinutes || Number(bookingLink?.duration_minutes || 30))
  );
  const endsAt = new Date(startsAt.getTime() + durationMinutes * 60_000);
  const provider: CalendarProvider =
    input.calendarProvider || (String(bookingLink?.calendar_provider || "google") as CalendarProvider);
  const title = sanitizeSingleLine(
    input.title || (bookingLink?.title ? String(bookingLink.title) : "Raw Honey Discovery Call"),
    160
  );
  const hostEmail =
    sanitizeEmailAddress(input.hostEmail || (bookingLink?.host_email ? String(bookingLink.host_email) : "")) ||
    "sales@thehoneypalaceafrica.com";

  // 1. Resolve or create lead
  let lead: Record<string, unknown> | null = null;
  if (input.leadId) {
    const { data } = await sb.from("leads").select("*").eq("id", input.leadId).maybeSingle();
    if (data) lead = data as Record<string, unknown>;
  }
  if (!lead) {
    const up = await upsertLead(
      {
        name: input.attendeeName || "Booked Prospect",
        email: input.attendeeEmail || null,
        phone: input.attendeePhone || null,
        source: "website_form",
        interest: title,
        marketing_consent: true,
        consent_source: "booking_link",
      },
      { score: false, sb, sequenceAction: "none" }
    );
    lead = up.lead as Record<string, unknown>;
  }
  const leadId = String(lead.id);

  // 2. Move lead to `meeting` stage & sync stage_id
  let meetingStageId: string | undefined;
  try {
    const { data: st } = await sb.from("pipeline_stages").select("id").eq("slug", "meeting").maybeSingle();
    if (st?.id) meetingStageId = String(st.id);
  } catch {
    // non-fatal
  }

  const leadPatch: Record<string, unknown> = {
    stage: "meeting",
    last_activity_at: new Date().toISOString(),
  };
  if (meetingStageId) leadPatch.stage_id = meetingStageId;
  await sb.from("leads").update(leadPatch).eq("id", leadId);

  // 3. Cancel remaining active/paused sequence steps immediately (Section 5.11 AC)
  const haltedSequences = await haltLeadEnrollments(leadId, `Meeting booked (${title})`, sb).catch(() => 0);

  // 4. Generate automated pre-call Handoff Note
  const { data: acts } = await sb
    .from("lead_activities")
    .select("kind,body,created_at")
    .eq("lead_id", leadId)
    .order("created_at", { ascending: false })
    .limit(6);

  const handoffNotes = buildHandoffNotesSummary(
    lead,
    Array.isArray(acts) ? (acts as Array<Record<string, unknown>>) : [],
    title,
    startsAt.toISOString()
  );

  const calendarUrl =
    provider === "outlook"
      ? buildOutlookCalendarUrl({ title, startsAt, endsAt, details: handoffNotes })
      : buildGoogleCalendarUrl({ title, startsAt, endsAt, details: handoffNotes });

  const { data: inserted, error } = await sb
    .from("meetings")
    .insert({
      booking_link_id: bookingLink?.id ? String(bookingLink.id) : null,
      lead_id: leadId,
      host_email: hostEmail,
      attendee_name: sanitizeSingleLine(input.attendeeName || (lead.name ? String(lead.name) : ""), 140) || null,
      attendee_email: sanitizeEmailAddress(input.attendeeEmail || (lead.email ? String(lead.email) : "")) || null,
      attendee_phone: normalisePhone(input.attendeePhone || (lead.phone ? String(lead.phone) : "")) || null,
      title,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      timezone: sanitizeSingleLine(input.timezone || "Africa/Accra", 64),
      calendar_provider: provider,
      calendar_url: calendarUrl,
      status: "booked",
      handoff_notes: handoffNotes,
    })
    .select("*")
    .single();

  if (error || !inserted) throw error || new Error("Failed to book meeting.");
  const meetingId = String(inserted.id);

  await sb.from("lead_activities").insert({
    lead_id: leadId,
    kind: "meeting_booked",
    body: `Booked "${title}" for ${startsAt.toISOString()}. Sequence halted (${haltedSequences}); pre-call handoff brief generated.`,
    meta: { meeting_id: meetingId, calendar_url: calendarUrl },
    author: input.actorEmail || null,
  });

  await sb.from("lead_tasks").insert({
    lead_id: leadId,
    assignee_email: lead.assigned_to ? String(lead.assigned_to) : hostEmail,
    title: `Review pre-call handoff brief for "${title}"`,
    due_at: new Date(Math.max(Date.now() + 1800_000, startsAt.getTime() - 3600_000)).toISOString(),
    status: "open",
  });

  await recordAudit(
    {
      actorEmail: input.actorEmail || "booking:public",
      actorType: input.actorEmail ? "user" : "system",
      action: "meeting_booked",
      entityType: "meeting",
      entityId: meetingId,
      summary: `Booked meeting "${title}" (${startsAt.toISOString().slice(0, 16)}); halted ${haltedSequences} sequence(s)`,
      meta: { lead_id: leadId, calendar_provider: provider },
    },
    sb
  );

  await emitEvent(
    {
      eventName: "meeting.booked",
      entityType: "meeting",
      entityId: meetingId,
      payload: { lead_id: leadId, title, starts_at: startsAt.toISOString(), halted_sequences: haltedSequences },
      actorType: input.actorEmail ? "user" : "system",
    },
    { sb }
  );

  const ics = buildIcsContent({
    id: meetingId,
    title,
    startsAt,
    endsAt,
    details: handoffNotes,
    hostEmail,
  });

  return {
    ok: true,
    meetingId,
    leadId,
    stage: "meeting",
    haltedSequences,
    handoffNotes,
    calendarUrl,
    ics,
  };
}

/** Sends automated 24h & 1h transactional meeting reminders respecting opt-out suppression. */
export async function processMeetingReminders(opts: {
  now?: Date;
  dryRun?: boolean;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
} = {}): Promise<{ checked: number; sent24h: number; sent1h: number; skippedSuppressed: number }> {
  const sb = opts.sb || supabaseAdmin();
  const now = opts.now || new Date();
  const nowIso = now.toISOString();
  const in24hMs = now.getTime() + 24 * 3_600_000;
  const in90mMs = now.getTime() + 90 * 60_000;

  const { data: booked } = await sb
    .from("meetings")
    .select("*")
    .eq("status", "booked")
    .gte("starts_at", nowIso)
    .order("starts_at", { ascending: true })
    .limit(100);

  let checked = 0;
  let sent24h = 0;
  let sent1h = 0;
  let skippedSuppressed = 0;
  const dryRun = isOutreachDryRun(opts.dryRun);

  for (const m of booked || []) {
    checked++;
    const startMs = new Date(String(m.starts_at)).getTime();
    if (!Number.isFinite(startMs) || startMs > in24hMs) continue;

    const needs1h = startMs <= in90mMs && !m.reminder_1h_sent_at;
    const needs24h = !m.reminder_24h_sent_at && !needs1h;
    if (!needs1h && !needs24h) continue;

    const leadId = m.lead_id ? String(m.lead_id) : null;
    if (leadId) {
      const { data: lead } = await sb
        .from("leads")
        .select("id,phone,email,opted_out,marketing_consent,consent_status")
        .eq("id", leadId)
        .maybeSingle();
      if (lead) {
        const out = checkOutboundAllowed(lead as never, "transactional");
        const supp = await isAddressSuppressed({
          phone: lead.phone ? String(lead.phone) : null,
          email: lead.email ? String(lead.email) : null,
          sb,
        }).catch(() => ({ suppressed: false }));
        if (!out.allowed || supp.suppressed) {
          skippedSuppressed++;
          continue;
        }
      }
    }

    const body = `Reminder: Your call "${sanitizeSingleLine(m.title, 100)}" with The Honey Palace Africa Ltd is scheduled for ${String(
      m.starts_at
    ).slice(0, 16).replace("T", " ")} GMT.${m.calendar_url ? ` Calendar link: ${String(m.calendar_url)}` : ""}`;

    let sent = false;
    if (leadId && m.attendee_email) {
      const r = await sendEmailToLead({
        leadId,
        subject: `Reminder: ${sanitizeSingleLine(m.title, 120)}`,
        body,
        purpose: "transactional",
        author: "meeting_reminders",
        dryRun,
        sb,
        fetchImpl: opts.fetchImpl,
      }).catch(() => ({ ok: false as const }));
      sent = Boolean(r.ok);
    } else if (leadId && m.attendee_phone) {
      const r = await sendSmsToLead({
        leadId,
        body: body.slice(0, 320),
        purpose: "transactional",
        author: "meeting_reminders",
        dryRun,
        sb,
        fetchImpl: opts.fetchImpl,
      }).catch(() => ({ ok: false as const }));
      sent = Boolean(r.ok);
    }

    if (sent) {
      if (needs1h) {
        await sb.from("meetings").update({ reminder_1h_sent_at: nowIso }).eq("id", m.id);
        sent1h++;
      } else {
        await sb.from("meetings").update({ reminder_24h_sent_at: nowIso }).eq("id", m.id);
        sent24h++;
      }
      await recordAudit(
        {
          actorEmail: "system:meeting_reminders",
          actorType: "system",
          action: "meeting_reminder_sent",
          entityType: "meeting",
          entityId: String(m.id),
          summary: `Sent ${needs1h ? "1h" : "24h"} meeting reminder for "${String(m.title)}"`,
        },
        sb
      );
    }
  }

  return { checked, sent24h, sent1h, skippedSuppressed };
}

// ---------------------------------------------------------------- Proposals, E-Signature & Paystack / Mobile Money

/** Generates an unguessable e-signature portal URL (`/proposal/<token>`) for a quote. */
export async function prepareProposalForSigning(input: {
  quoteId: string;
  actorEmail: string;
  sb?: SupabaseClient;
}): Promise<{ ok: true; quoteId: string; esignToken: string; signUrl: string } | { ok: false; error: string }> {
  const sb = input.sb || supabaseAdmin();
  const { data: quote } = await sb.from("quotes").select("id,lead_id,quote_number,esign_token").eq("id", input.quoteId).maybeSingle();
  if (!quote) return { ok: false, error: "Quote not found." };

  const token = quote.esign_token ? String(quote.esign_token) : randomBytes(20).toString("hex");
  await sb.from("quotes").update({ esign_token: token, esign_status: "pending" }).eq("id", quote.id);

  if (quote.lead_id) {
    await sb.from("leads").update({ stage: "proposal" }).eq("id", quote.lead_id);
  }

  const base = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/$/, "");
  const signUrl = `${base}/proposal/${encodeURIComponent(token)}`;
  return { ok: true, quoteId: String(quote.id), esignToken: token, signUrl };
}

/** Records a binding digital signature on a proposal by its e-sign token. */
export async function signProposalByToken(input: {
  token: string;
  signerName: string;
  signerEmail?: string | null;
  signerIp?: string | null;
  sb?: SupabaseClient;
}): Promise<{ ok: true; quoteId: string; quoteNumber: string; paystackUrl: string | null } | { ok: false; error: string }> {
  const sb = input.sb || supabaseAdmin();
  const cleanName = sanitizeSingleLine(input.signerName, 140);
  if (cleanName.length < 2) return { ok: false, error: "Signer full name is required." };

  const { data: quote } = await sb.from("quotes").select("*").eq("esign_token", input.token).maybeSingle();
  if (!quote) return { ok: false, error: "Proposal signing link not found or expired." };
  if (quote.esign_status === "signed") {
    return {
      ok: true,
      quoteId: String(quote.id),
      quoteNumber: String(quote.quote_number),
      paystackUrl: quote.paystack_url ? String(quote.paystack_url) : null,
    };
  }

  const nowIso = new Date().toISOString();
  const signerEmail = sanitizeEmailAddress(input.signerEmail) || null;
  await sb
    .from("quotes")
    .update({
      esign_status: "signed",
      esign_signer_name: cleanName,
      esign_signer_email: signerEmail,
      esign_signed_at: nowIso,
      esign_ip: sanitizeSingleLine(input.signerIp || "web", 64),
    })
    .eq("id", quote.id);

  if (quote.lead_id) {
    await sb.from("lead_activities").insert({
      lead_id: quote.lead_id,
      kind: "proposal_signed",
      body: `Proposal ${String(quote.quote_number)} e-signed by ${cleanName}${signerEmail ? ` (${signerEmail})` : ""}.`,
      meta: { quote_id: quote.id, signed_at: nowIso },
    });
  }

  await recordAudit(
    {
      actorEmail: signerEmail || cleanName,
      actorType: "user",
      action: "proposal_signed",
      entityType: "quote",
      entityId: String(quote.id),
      summary: `Proposal ${String(quote.quote_number)} signed by ${cleanName}`,
    },
    sb
  );

  await emitEvent(
    {
      eventName: "proposal.signed",
      entityType: "quote",
      entityId: String(quote.id),
      payload: { quote_number: quote.quote_number, signer_name: cleanName },
      actorType: "user",
    },
    { sb }
  );

  return {
    ok: true,
    quoteId: String(quote.id),
    quoteNumber: String(quote.quote_number),
    paystackUrl: quote.paystack_url ? String(quote.paystack_url) : null,
  };
}

/**
 * Generates a live Paystack / Mobile Money payment link (`GHS` pesewas) for a quote,
 * or creates a dry-run payment link when `PAYSTACK_SECRET_KEY` is not set or `dryRun: true`.
 */
export async function createPaystackPaymentLink(input: {
  quoteId: string;
  paymentMethod?: "paystack" | "mobile_money" | "bank_transfer";
  momoNetwork?: string | null;
  dryRun?: boolean;
  actorEmail?: string;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; paystackUrl: string; reference: string; dryRun: boolean }
  | { ok: false; error: string }
> {
  const sb = input.sb || supabaseAdmin();
  const { data: quote } = await sb.from("quotes").select("*").eq("id", input.quoteId).maybeSingle();
  if (!quote) return { ok: false, error: "Quote not found." };

  let leadEmail = "billing@thehoneypalaceafrica.com";
  if (quote.lead_id) {
    const { data: lead } = await sb.from("leads").select("email").eq("id", quote.lead_id).maybeSingle();
    if (lead?.email) {
      const safe = sanitizeEmailAddress(lead.email);
      if (safe) leadEmail = safe;
    }
  }

  const amountPesewas = Math.max(100, Number(quote.total_pesewas || 0));
  const method = input.paymentMethod || "paystack";
  const secretKey = process.env.PAYSTACK_SECRET_KEY?.trim();
  const dryRun = Boolean(input.dryRun) || !secretKey || process.env.PAYSTACK_DRY_RUN === "true";

  let reference = `HP-${String(quote.quote_number || "Q")}-${randomBytes(3).toString("hex").toUpperCase()}`;
  let paystackUrl = `https://checkout.paystack.com/dry-run/${encodeURIComponent(reference)}`;

  if (!dryRun && secretKey) {
    const channels = method === "mobile_money" ? ["mobile_money"] : ["mobile_money", "card", "bank"];
    const doFetch = input.fetchImpl || fetch;
    const res = await doFetch("https://api.paystack.co/transaction/initialize", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: leadEmail,
        amount: amountPesewas,
        currency: "GHS",
        reference,
        channels,
        metadata: {
          quote_id: quote.id,
          quote_number: quote.quote_number,
          momo_network: input.momoNetwork || null,
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });

    const json = (await res.json().catch(() => ({}))) as {
      status?: boolean;
      message?: string;
      data?: { authorization_url?: string; reference?: string };
    };
    if (!res.ok || !json.status || !json.data?.authorization_url) {
      return { ok: false, error: json.message || `Paystack API HTTP ${res.status}` };
    }
    paystackUrl = json.data.authorization_url;
    if (json.data.reference) reference = json.data.reference;
  }

  await sb
    .from("quotes")
    .update({
      paystack_url: paystackUrl,
      paystack_reference: reference,
      paystack_status: "pending",
      payment_method: method,
      momo_network: input.momoNetwork ? sanitizeSingleLine(input.momoNetwork, 40) : null,
    })
    .eq("id", quote.id);

  if (quote.lead_id) {
    await sb.from("leads").update({ paystack_url: paystackUrl }).eq("id", quote.lead_id);
  }

  await recordAudit(
    {
      actorEmail: input.actorEmail || "system:paystack",
      actorType: input.actorEmail ? "user" : "system",
      action: "payment_link_created",
      entityType: "quote",
      entityId: String(quote.id),
      summary: `${dryRun ? "[DRY RUN] " : ""}Created ${method} link (${reference}) for quote ${String(quote.quote_number)}`,
    },
    sb
  );

  return { ok: true, paystackUrl, reference, dryRun };
}

export function verifyPaystackWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  secretOverride?: string
): boolean {
  const secret = (secretOverride ?? process.env.PAYSTACK_SECRET_KEY ?? "").trim();
  if (!secret || !signatureHeader) return false;
  const expected = createHmac("sha512", secret).update(rawBody, "utf8").digest("hex");
  const a = Buffer.from(signatureHeader.trim(), "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Confirms a Paystack / Mobile Money payment and marks the quote `paid` + lead `won`. */
export async function handlePaystackChargeSuccess(input: {
  reference: string;
  amountPesewas?: number;
  channel?: string | null;
  sb?: SupabaseClient;
}): Promise<{ ok: boolean; quoteId?: string; leadId?: string | null }> {
  const sb = input.sb || supabaseAdmin();
  const { data: quote } = await sb
    .from("quotes")
    .select("*")
    .eq("paystack_reference", input.reference)
    .maybeSingle();

  if (!quote) return { ok: false };

  await sb
    .from("quotes")
    .update({ paystack_status: "paid" })
    .eq("id", quote.id);

  const leadId = quote.lead_id ? String(quote.lead_id) : null;
  if (leadId) {
    await sb.from("leads").update({ stage: "won" }).eq("id", leadId);
    await haltLeadEnrollments(leadId, `Payment confirmed (${input.reference})`, sb).catch(() => {});
    await sb.from("lead_activities").insert({
      lead_id: leadId,
      kind: "payment_confirmed",
      body: `Payment confirmed (${input.reference}${input.channel ? ` via ${input.channel}` : ""}) for quote ${String(quote.quote_number)}. Stage set to won.`,
      meta: { reference: input.reference, amount_pesewas: input.amountPesewas || quote.total_pesewas },
    });
  }

  await recordAudit(
    {
      actorEmail: "webhook:paystack",
      actorType: "system",
      action: "payment_confirmed",
      entityType: "quote",
      entityId: String(quote.id),
      summary: `Confirmed payment ${input.reference} for quote ${String(quote.quote_number)}`,
    },
    sb
  );

  await emitEvent(
    {
      eventName: "payment.paid",
      entityType: "quote",
      entityId: String(quote.id),
      payload: { reference: input.reference, lead_id: leadId },
      actorType: "system",
    },
    { sb }
  );

  logger.info("conversion.payment_confirmed", { quote_id: quote.id, reference: input.reference, lead_id: leadId });
  return { ok: true, quoteId: String(quote.id), leadId };
}
