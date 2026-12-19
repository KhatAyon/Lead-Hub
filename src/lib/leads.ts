import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "./supabase/admin";
import { qualifyLead } from "./gemini";
import { sanitizeEmailAddress, sanitizeSingleLine, sanitizeText } from "./sanitize";
import { isStopKeyword, type ConsentStatus } from "./compliance";
import type { Track } from "./knowledge";
import { logger } from "./logger";
import { enrollLeadInTrackSequence, haltLeadEnrollments } from "./sequences";
import { buildTouchAttributionPatch, extractPromoCodes, linkPromoCodesToLead } from "./attribution";
import { assignLeadRoundRobin, computeSlaDueAt, notifyHotLead } from "./team";
import { addToSuppressionList, recordConsent } from "../modules/compliance/suppression";
import { emitEvent } from "../modules/events/bus";
import { findDuplicateLead, syncNormalizedLeadCore } from "../modules/leads/core";

export type LeadInput = {
  name?: string | null;
  company?: string | null;
  phone?: string | null;
  email?: string | null;
  location?: string | null;
  source?: string;
  track?: Track;
  interest?: string | null;
  message?: string | null;
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  landing_page?: string | null;
  referrer?: string | null;
  promo_code?: string | null;
  order_value_ghs?: number | null;
  order_reference_id?: string | null;
  transcript?: string | null;
  tags?: string[];
  marketing_consent?: boolean | null;
  consent_status?: ConsentStatus;
  consent_source?: string | null;
  consent_text?: string | null;
  consent_at?: string | null;
};

/** Normalise Ghana numbers to 233XXXXXXXXX. Returns null if it can't be a valid number. */
export function normalisePhone(raw?: string | null): string | null {
  if (!raw) return null;
  let d = raw.replace(/[^\d+]/g, "");
  if (d.startsWith("+")) d = d.slice(1);
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("2330") && d.length === 13) {
    d = "233" + d.slice(4);
  } else if (d.startsWith("233")) {
    // ok
  } else if (d.startsWith("0") && d.length === 10) {
    d = "233" + d.slice(1);
  } else if (d.length === 9) {
    d = "233" + d;
  }
  return /^\d{10,15}$/.test(d) ? d : null;
}

export function normaliseEmail(raw?: string | null): string | null {
  return sanitizeEmailAddress(raw);
}

const clean = (v?: string | null) => {
  const s = sanitizeText(v, 2000);
  return s || null;
};

function deriveConsentStatus(input: LeadInput, stopTriggered: boolean): ConsentStatus {
  if (stopTriggered) return "declined";
  if (input.marketing_consent === true) return "granted";
  if (input.marketing_consent === false) return "declined";
  return input.consent_status || "unknown";
}

/**
 * Create or merge a lead (dedupe by phone, then email), handle inbound STOP/UNSUBSCRIBE
 * keywords, record consent metadata, log the activity, and run AI qualification.
 * Never throws on AI failure — the lead is always saved.
 */
export async function upsertLead(
  input: LeadInput,
  opts: {
    score?: boolean;
    sb?: SupabaseClient;
    sequenceAction?: "halt" | "none";
    preserveStage?: boolean;
    skipNoopActivity?: boolean;
  } = { score: true }
) {
  const sb = opts.sb || supabaseAdmin();
  const phone = normalisePhone(input.phone);
  const email = normaliseEmail(input.email);
  if (!phone && !email && !clean(input.name)) throw new Error("A name, phone or email is required");

  const nowIso = new Date().toISOString();
  const stopTriggered = isStopKeyword(input.message) || isStopKeyword(input.interest);

  let existing: Record<string, any> | null = null;
  if (phone) {
    const { data } = await sb.from("leads").select("*").eq("phone", phone).maybeSingle();
    existing = data;
  }
  if (!existing && email) {
    const { data } = await sb.from("leads").select("*").eq("email", email).maybeSingle();
    existing = data;
  }
  if (!existing && (input.company || input.name || email)) {
    const dup = await findDuplicateLead(
      { phone, email, company: input.company, name: input.name },
      sb
    ).catch(() => ({ duplicate: null, matchedBy: null }));
    if (dup.duplicate) existing = dup.duplicate;
  }

  let lead: Record<string, any>;
  let isNew = false;
  let hadChanges = true;

  if (existing) {
    const patch: Record<string, any> = {};
    const fill = (k: string, v: string | null) => {
      if (v && !existing![k]) patch[k] = v;
    };
    fill("name", clean(input.name));
    fill("company", clean(input.company));
    fill("phone", phone);
    fill("email", email);
    fill("location", clean(input.location));
    if (input.track && input.track !== "unknown" && (!existing.track || existing.track === "unknown")) {
      patch.track = input.track;
    }

    const nextInterest = clean(input.interest);
    if (nextInterest) {
      const existingSegments = String(existing.interest || "")
        .split(" | ")
        .map((s) => s.trim())
        .filter(Boolean);
      if (!existingSegments.includes(nextInterest)) {
        patch.interest = [...existingSegments, nextInterest].join(" | ").slice(0, 2000);
      }
    }

    const nextMessage = clean(input.message);
    if (nextMessage) {
      const existingBlocks = String(existing.message || "")
        .split("\n---\n")
        .map((s) => s.trim())
        .filter(Boolean);
      if (!existingBlocks.includes(nextMessage)) {
        patch.message = [...existingBlocks, nextMessage].join("\n---\n").slice(0, 4000);
      }
    }

    // Preserve and merge source/custom tags without duplicates (and clear consent-unconfirmed once granted)
    const incomingTags = (input.tags || []).map((t) => sanitizeSingleLine(t, 60)).filter(Boolean);
    const existingTags: string[] = Array.isArray(existing.tags) ? existing.tags : [];
    const baseExistingTags =
      input.marketing_consent === true && existing.opted_out !== true
        ? existingTags.filter((t) => t !== "consent-unconfirmed")
        : existingTags;
    const mergedTags = Array.from(new Set([...baseExistingTags, ...incomingTags])).slice(0, 30);
    if (
      mergedTags.length !== existingTags.length ||
      mergedTags.some((t, i) => t !== existingTags[i])
    ) {
      patch.tags = mergedTags;
    }

    if (stopTriggered) {
      patch.opted_out = true;
      patch.opted_out_at = nowIso;
      patch.opted_out_reason = "Inbound keyword (STOP/UNSUBSCRIBE)";
      patch.marketing_consent = false;
      patch.consent_status = "declined";
      patch.next_followup_at = null;
    } else if (existing.opted_out !== true) {
      if (!opts.preserveStage && (existing.stage === "lost" || existing.stage === "won")) {
        patch.stage = "new"; // re-engaged
      }
      if (input.marketing_consent === true && existing.marketing_consent !== true) {
        patch.marketing_consent = true;
        patch.consent_status = "granted";
        patch.consent_source = clean(input.consent_source) || input.source || "form";
        patch.consent_at = input.consent_at || nowIso;
        if (clean(input.consent_text)) patch.consent_text = clean(input.consent_text);
      } else if (input.marketing_consent === false && existing.marketing_consent !== true && existing.marketing_consent !== false) {
        patch.marketing_consent = false;
        patch.consent_status = "declined";
        patch.consent_source = clean(input.consent_source) || input.source || "form";
        patch.consent_at = input.consent_at || nowIso;
        if (clean(input.consent_text)) patch.consent_text = clean(input.consent_text);
      } else if (clean(input.consent_text) && !existing.consent_text) {
        patch.consent_text = clean(input.consent_text);
        patch.consent_source = clean(input.consent_source) || input.source || existing.consent_source || null;
        patch.consent_at = input.consent_at || nowIso;
      }
    }

    // Preserve first-touch and advance last-touch attribution
    const touchPatch = buildTouchAttributionPatch({
      existing,
      utmSource: input.utm_source,
      utmMedium: input.utm_medium,
      utmCampaign: input.utm_campaign,
      landingPage: input.landing_page,
      referrer: input.referrer,
      nowIso,
    });
    Object.assign(patch, touchPatch);

    // Link any verified promo codes mentioned on this touch
    const detectedPromos = extractPromoCodes(input.promo_code, input.interest, input.message, input.utm_campaign);
    if (detectedPromos.length > 0) {
      const existingPromos: string[] = Array.isArray(existing.promo_codes) ? existing.promo_codes : [];
      const mergedPromos = Array.from(new Set([...existingPromos, ...detectedPromos]));
      if (mergedPromos.length !== existingPromos.length) {
        patch.promo_codes = mergedPromos;
      }
    }

    if (Object.keys(patch).length > 0) {
      const { data, error } = await sb.from("leads").update(patch).eq("id", existing.id).select().single();
      if (error) throw error;
      lead = data;
    } else {
      hadChanges = false;
      lead = existing;
    }
  } else {
    isNew = true;
    const consentStatus = deriveConsentStatus(input, stopTriggered);
    const marketingConsent = stopTriggered
      ? false
      : typeof input.marketing_consent === "boolean"
        ? input.marketing_consent
        : null;
    const baseTags = (input.tags || []).map((t) => sanitizeSingleLine(t, 60)).filter(Boolean);
    if (consentStatus === "unknown" && input.source === "import" && !baseTags.includes("consent-unconfirmed")) {
      baseTags.push("consent-unconfirmed");
    }

    const touchInit = buildTouchAttributionPatch({
      existing: null,
      utmSource: input.utm_source,
      utmMedium: input.utm_medium,
      utmCampaign: input.utm_campaign,
      landingPage: input.landing_page,
      referrer: input.referrer,
      nowIso,
    });
    const detectedPromos = extractPromoCodes(input.promo_code, input.interest, input.message, input.utm_campaign);

    const { data, error } = await sb
      .from("leads")
      .insert({
        name: clean(input.name),
        company: clean(input.company),
        phone,
        email,
        location: clean(input.location),
        source: input.source || "manual",
        track: input.track || "unknown",
        interest: clean(input.interest),
        message: clean(input.message),
        utm_source: clean(input.utm_source),
        utm_medium: clean(input.utm_medium),
        utm_campaign: clean(input.utm_campaign),
        ...touchInit,
        promo_codes: detectedPromos,
        tags: Array.from(new Set(baseTags)).slice(0, 20),
        next_followup_at: stopTriggered ? null : new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        sla_due_at: stopTriggered ? null : computeSlaDueAt(nowIso, "cold"),
        marketing_consent: marketingConsent,
        consent_status: consentStatus,
        consent_source: clean(input.consent_source) || (input.source === "import" ? "legacy_import" : input.source || "manual"),
        consent_text: clean(input.consent_text),
        consent_at:
          input.consent_at ||
          (marketingConsent !== null || clean(input.consent_text) ? nowIso : null),
        opted_out: stopTriggered,
        opted_out_at: stopTriggered ? nowIso : null,
        opted_out_reason: stopTriggered ? "Inbound keyword (STOP/UNSUBSCRIBE)" : null,
      })
      .select()
      .single();
    if (error) throw error;
    lead = data;
  }

  if (isNew || hadChanges || !opts.skipNoopActivity) {
    await sb.from("lead_activities").insert({
      lead_id: lead.id,
      kind: stopTriggered ? "opt_out" : isNew ? "inbound" : "inbound_repeat",
      body: stopTriggered
        ? `Opted out via inbound STOP/UNSUBSCRIBE keyword (${input.source || "manual"}). All outbound messaging suppressed.`
        : `${isNew ? "New lead" : "Returning lead"} via ${input.source || "manual"}${input.message ? `: ${clean(input.message)?.slice(0, 300)}` : ""}`,
      meta: { source: input.source, utm_campaign: input.utm_campaign, opted_out: stopTriggered },
    });
  }

  // Record verified promo code usages (WELCOME10, PURE10, EXPO15) if mentioned on capture/order
  const promosToRecord = extractPromoCodes(input.promo_code, input.interest, input.message, input.utm_campaign);
  if (promosToRecord.length > 0) {
    const promoContext = input.order_reference_id || input.order_value_ghs ? "order" : "capture";
    await linkPromoCodesToLead({
      leadId: String(lead.id),
      codes: promosToRecord,
      context: promoContext,
      referenceId: input.order_reference_id || input.utm_campaign || input.source || "",
      orderValueGhs: Number(input.order_value_ghs || 0),
      meta: { source: input.source || "manual" },
      sb,
    }).catch(() => {});
  }

  // Halt active nurture sequences and persist global suppression on STOP keyword
  if (stopTriggered) {
    await haltLeadEnrollments(String(lead.id), "Lead opted out", sb).catch(() => {});
    if (lead.phone) await addToSuppressionList({ address: String(lead.phone), reason: "unsubscribed", source: input.source || "inbound_stop", sb }).catch(() => {});
    if (lead.email) await addToSuppressionList({ address: String(lead.email), reason: "unsubscribed", source: input.source || "inbound_stop", sb }).catch(() => {});
    await recordConsent({ leadId: String(lead.id), status: "revoked", source: input.source || "inbound_stop", sb }).catch(() => {});
  } else {
    if (!isNew && opts.sequenceAction !== "none") {
      await haltLeadEnrollments(String(lead.id), "Lead replied", sb).catch(() => {});
    }
    if (typeof input.marketing_consent === "boolean" || clean(input.consent_text)) {
      await recordConsent({
        leadId: String(lead.id),
        status: input.marketing_consent === true ? "granted" : input.marketing_consent === false ? "declined" : "unknown",
        source: clean(input.consent_source) || input.source || "manual",
        noticeText: clean(input.consent_text),
        sb,
      }).catch(() => {});
    }
  }

  if (opts.score !== false && !stopTriggered && lead.opted_out !== true) {
    try {
      lead = await scoreLead(lead.id, input.transcript, sb);
    } catch (e: unknown) {
      logger.error("lead.scoring_failed", e, { lead_id: lead.id });
      try {
        await sb.from("lead_activities").insert({
          lead_id: lead.id,
          kind: "note",
          body: "AI unavailable — lead saved with score 0 for manual review.",
          meta: { ai_unavailable: true },
        });
      } catch {
        // never fail lead creation if fallback note insert fails
      }
    }
  }

  await syncNormalizedLeadCore(lead, {
    scoredBy: opts.score !== false ? "ai_or_system" : "deterministic",
    sb,
  }).catch(() => {});
  await emitEvent(
    {
      eventName: isNew ? "lead.created" : "lead.deduped",
      entityType: "lead",
      entityId: String(lead.id),
      payload: { source: lead.source || "manual", track: lead.track || "unknown" },
      actorType: "system",
    },
    { sb }
  ).catch(() => {});

  return { lead, isNew };
}

/** Run Gemini qualification and persist results (or safe score-0 fallback if AI is unavailable). */
export async function scoreLead(
  id: string,
  transcript?: string | null,
  clientOverride?: SupabaseClient,
  opts: { autoEnroll?: boolean } = {}
) {
  const sb = clientOverride || supabaseAdmin();
  const { data: lead, error } = await sb.from("leads").select("*").eq("id", id).single();
  if (error || !lead) throw error || new Error("Lead not found");

  const q = await qualifyLead({
    name: lead.name,
    company: lead.company,
    email: lead.email,
    phone: lead.phone,
    location: lead.location,
    source: lead.source,
    interest: lead.interest,
    message: lead.message,
    transcript,
  });

  if (q.ai_unavailable) {
    const existingTags: string[] = Array.isArray(lead.tags) ? lead.tags : [];
    const { data: updated, error: uerr } = await sb
      .from("leads")
      .update({
        track: lead.track || "unknown",
        score: 0,
        temperature: "cold",
        ai_summary: sanitizeText(q.summary, 1500),
        ai_next_action: sanitizeSingleLine(q.next_action, 500),
        ai_reasons: q.reasons.map((r) => sanitizeSingleLine(r, 300)).filter(Boolean),
        ai_scored_at: null,
        tags: Array.from(new Set([...existingTags, "ai-unavailable"])).slice(0, 30),
      })
      .eq("id", id)
      .select()
      .single();
    if (uerr) throw uerr;

    await sb.from("lead_activities").insert({
      lead_id: id,
      kind: "note",
      body: "AI unavailable — lead saved with score 0 for manual review.",
      meta: { ai_unavailable: true },
    });
    return updated;
  }

  const resolvedTrack = q.track !== "unknown" ? q.track : (lead.track || "unknown");
  const slaDueAt = computeSlaDueAt(lead.created_at || new Date(), q.temperature);
  const wasHotBefore = lead.temperature === "hot" && Boolean(lead.ai_scored_at);
  const existingTags: string[] = Array.isArray(lead.tags) ? lead.tags.filter((t: string) => t !== "ai-unavailable") : [];
  const { data: updated, error: uerr } = await sb
    .from("leads")
    .update({
      track: resolvedTrack,
      score: Math.round(q.score),
      temperature: q.temperature,
      est_value_ghs: q.est_value_ghs,
      sla_due_at: slaDueAt,
      ai_summary: sanitizeText(q.summary, 1500),
      ai_next_action: sanitizeSingleLine(q.next_action, 500),
      ai_reasons: q.reasons.map((r) => sanitizeSingleLine(r, 300)).filter(Boolean),
      ai_scored_at: new Date().toISOString(),
      tags: Array.from(
        new Set([...existingTags, ...q.suggested_tags.map((t) => sanitizeSingleLine(t, 60)).filter(Boolean)])
      ).slice(0, 30),
    })
    .eq("id", id)
    .select()
    .single();
  if (uerr) throw uerr;

  await sb.from("lead_activities").insert({
    lead_id: id,
    kind: "ai_score",
    body: `AI scored ${q.score} (${q.temperature}) → ${resolvedTrack}. ${q.next_action}`,
    meta: { reasons: q.reasons },
  });

  // Auto-assign unassigned active leads via round-robin by track
  let assignedTo: string | null = updated.assigned_to ? String(updated.assigned_to) : null;
  if (!assignedTo && !updated.opted_out && updated.stage !== "won" && updated.stage !== "lost") {
    const rr = await assignLeadRoundRobin(id, resolvedTrack, {
      sb,
      leadName: updated.name || updated.company || null,
    }).catch(() => ({ assignedTo: null }));
    if (rr.assignedTo) {
      assignedTo = rr.assignedTo;
      updated.assigned_to = rr.assignedTo;
    }
  }

  // Notify assignee + admins (and optional email/WhatsApp sales line alert) for newly hot leads
  if (q.temperature === "hot" && !wasHotBefore && !updated.opted_out && updated.stage !== "won" && updated.stage !== "lost") {
    await notifyHotLead(
      {
        id,
        name: updated.name,
        company: updated.company,
        track: resolvedTrack,
        score: Math.round(q.score),
        assigned_to: assignedTo,
        ai_next_action: q.next_action,
      },
      { sb }
    ).catch(() => {});
  }

  // Auto-enrol eligible leads into their track's active nurture sequence
  if (opts.autoEnroll !== false && resolvedTrack !== "unknown" && !updated.opted_out && updated.stage !== "won" && updated.stage !== "lost") {
    await enrollLeadInTrackSequence(id, resolvedTrack, { sb }).catch(() => {});
  }

  return updated;
}

/**
 * Complete Act 843 data-subject erasure: deletes linked HoneyBot conversations,
 * all timeline activities, and the lead record itself.
 */
export async function deleteLeadCompletely(id: string, clientOverride?: SupabaseClient) {
  const sb = clientOverride || supabaseAdmin();
  const { error: msgErr } = await sb.from("messages").delete().eq("lead_id", id);
  if (msgErr) throw msgErr;
  const { error: botErr } = await sb.from("bot_conversations").delete().eq("lead_id", id);
  if (botErr) throw botErr;
  const { error: actErr } = await sb.from("lead_activities").delete().eq("lead_id", id);
  if (actErr) throw actErr;
  const { error: leadErr } = await sb.from("leads").delete().eq("id", id);
  if (leadErr) throw leadErr;
}

/**
 * Complete Act 843 data-subject export (DSAR): gathers the lead profile,
 * all timeline activities, and all linked HoneyBot conversations.
 */
export async function exportLeadBundle(id: string, clientOverride?: SupabaseClient) {
  const sb = clientOverride || supabaseAdmin();
  const { data: lead, error } = await sb.from("leads").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  if (!lead) return null;

  const { data: activities } = await sb
    .from("lead_activities")
    .select("*")
    .eq("lead_id", id)
    .order("created_at", { ascending: true });

  const { data: conversations } = await sb
    .from("bot_conversations")
    .select("id,created_at,updated_at,session_id,page_url,messages")
    .eq("lead_id", id)
    .order("created_at", { ascending: true });

  const { data: messages } = await sb
    .from("messages")
    .select("id,created_at,channel,direction,purpose,body,status,provider_id,error,sent_at")
    .eq("lead_id", id)
    .order("created_at", { ascending: true });

  return {
    exported_at: new Date().toISOString(),
    controller: "The Honey Palace Africa Ltd",
    legal_basis: "Ghana Data Protection Act, 2012 (Act 843) — Data Subject Access Export",
    lead,
    activities: activities || [],
    messages: messages || [],
    bot_conversations: conversations || [],
  };
}
