import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "../../lib/supabase/admin";
import { recordAudit } from "../../lib/audit";
import { checkOutboundAllowed } from "../../lib/compliance";
import { sendEmailToLead } from "../../lib/email";
import { logger } from "../../lib/logger";
import { sanitizeEmailAddress, sanitizeSingleLine, sanitizeText } from "../../lib/sanitize";
import { assertDraftApprovedForSend, createDraft } from "../approvals/service";
import { isAddressSuppressed } from "../compliance/suppression";
import { emitEvent } from "../events/bus";
import { isOutreachDryRun } from "../messaging/adapter";
import { selectNextMailbox, recordMailboxSend } from "../outreach/deliverability";

export type EmailBlock =
  | { id: string; type: "header"; kicker?: string; title: string }
  | { id: string; type: "hero"; heading: string; subheading?: string }
  | { id: string; type: "text"; body: string }
  | { id: string; type: "offer_card"; title: string; priceLabel: string; promoCode?: string }
  | { id: string; type: "cta"; label: string; url: string }
  | { id: string; type: "divider" }
  | { id: string; type: "footer"; note?: string };

export type SegmentRules = {
  tracks?: string[];
  stages?: string[];
  temperatures?: string[];
  minScore?: number;
  sources?: string[];
  tags?: string[];
  requireMarketingConsent?: boolean;
};

export type AbVariantStats = {
  subject?: string;
  body?: string;
  sent: number;
  opened: number;
  clicked: number;
  replied: number;
};

export type BehaviourTriggerEvent = "email_opened" | "email_clicked" | "pricing_visited" | "form_abandoned";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Renders block-based email JSON into responsive Honey Palace HTML + plain text with unsubscribe link. */
export function renderEmailBlocks(input: {
  subject: string;
  blocks: EmailBlock[];
  unsubscribeUrl: string;
}): { subject: string; html: string; text: string } {
  const safeSubject = sanitizeSingleLine(input.subject, 200) || "The Honey Palace Africa";
  const blocksHtml: string[] = [];
  const textParts: string[] = [`THE HONEY PALACE AFRICA — ${safeSubject}`, ""];

  for (const b of input.blocks) {
    switch (b.type) {
      case "header": {
        const kicker = sanitizeSingleLine(b.kicker || "The Home Of Quality Honey", 100);
        const title = sanitizeSingleLine(b.title || "The Honey Palace Africa", 140);
        blocksHtml.push(
          `<div style="background:#3b2a05;color:#ffffff;padding:22px 24px;border-bottom:4px solid #b8860b;"><div style="font-size:11px;letter-spacing:0.12em;text-transform:uppercase;color:#f5e9c8;font-weight:700;">${escapeHtml(
            kicker
          )}</div><div style="font-size:20px;font-weight:800;margin-top:4px;">${escapeHtml(title)}</div></div>`
        );
        textParts.push(title.toUpperCase(), "");
        break;
      }
      case "hero": {
        const h = sanitizeSingleLine(b.heading, 160);
        const sub = sanitizeText(b.subheading || "", 400);
        blocksHtml.push(
          `<div style="padding:20px 24px 10px;"><h1 style="margin:0 0 8px;font-size:22px;color:#2a2106;">${escapeHtml(
            h
          )}</h1>${sub ? `<p style="margin:0;color:#5c4b23;font-size:15px;line-height:1.5;">${escapeHtml(sub)}</p>` : ""}</div>`
        );
        textParts.push(h, sub, "");
        break;
      }
      case "text": {
        const body = sanitizeText(b.body, 2500);
        blocksHtml.push(
          `<div style="padding:10px 24px;"><p style="margin:0;color:#2a2106;font-size:15px;line-height:1.65;">${escapeHtml(
            body
          ).replace(/\n/g, "<br/>")}</p></div>`
        );
        textParts.push(body, "");
        break;
      }
      case "offer_card": {
        const title = sanitizeSingleLine(b.title, 120);
        const price = sanitizeSingleLine(b.priceLabel, 80);
        const promo = sanitizeSingleLine(b.promoCode || "", 32);
        blocksHtml.push(
          `<div style="margin:14px 24px;padding:16px;border:1px solid #d4b86a;border-radius:10px;background:#fbf7ef;"><div style="font-weight:800;color:#3b2a05;font-size:16px;">${escapeHtml(
            title
          )}</div><div style="color:#8a6508;font-weight:700;margin-top:4px;">${escapeHtml(price)}${
            promo ? ` · Code: ${escapeHtml(promo)}` : ""
          }</div></div>`
        );
        textParts.push(`[OFFER] ${title} — ${price}${promo ? ` (Code: ${promo})` : ""}`, "");
        break;
      }
      case "cta": {
        const label = sanitizeSingleLine(b.label, 80);
        const rawUrl = sanitizeSingleLine(b.url, 400);
        const safeUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : "https://thehoneypalaceafrica.com";
        blocksHtml.push(
          `<div style="padding:12px 24px;"><a href="${escapeHtml(
            safeUrl
          )}" style="display:inline-block;padding:11px 20px;background:#b8860b;color:#ffffff;font-weight:700;border-radius:8px;text-decoration:none;">${escapeHtml(
            label
          )}</a></div>`
        );
        textParts.push(`${label}: ${safeUrl}`, "");
        break;
      }
      case "divider":
        blocksHtml.push(`<hr style="border:none;border-top:1px solid #eadfc4;margin:14px 24px;" />`);
        break;
      case "footer": {
        const note = sanitizeSingleLine(b.note || "Ghana FDA, GSA & Halal Certified", 180);
        blocksHtml.push(
          `<div style="padding:14px 24px;font-size:12px;color:#7a6a45;">${escapeHtml(note)}</div>`
        );
        textParts.push(note);
        break;
      }
    }
  }

  const unsub = sanitizeSingleLine(input.unsubscribeUrl, 500) || "https://thehoneypalaceafrica.com/unsubscribe";
  const html = `<!doctype html><html><body style="margin:0;padding:24px 12px;background:#fbf7ef;font-family:'Poppins',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;"><div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #eadfc4;border-radius:14px;overflow:hidden;">${blocksHtml.join(
    ""
  )}<div style="background:#fbf7ef;border-top:1px solid #eadfc4;padding:16px 24px;font-size:11px;color:#7a6a45;">Processed under Ghana Data Protection Act, 2012 (Act 843). <a href="${escapeHtml(
    unsub
  )}" style="color:#3b2a05;font-weight:700;">Unsubscribe</a> immediately.</div></div></body></html>`;

  textParts.push("", `Unsubscribe: ${unsub}`);
  return { subject: safeSubject, html, text: textParts.join("\n") };
}

/** Filters candidate leads against dynamic segment rules & marketing consent. */
export function matchesSegmentRules(
  lead: Record<string, unknown>,
  rules: SegmentRules
): boolean {
  if (lead.opted_out === true) return false;
  if (rules.requireMarketingConsent !== false && lead.marketing_consent !== true) return false;

  if (Array.isArray(rules.tracks) && rules.tracks.length > 0) {
    if (!rules.tracks.includes(String(lead.track || ""))) return false;
  }
  if (Array.isArray(rules.stages) && rules.stages.length > 0) {
    if (!rules.stages.includes(String(lead.stage || ""))) return false;
  }
  if (Array.isArray(rules.temperatures) && rules.temperatures.length > 0) {
    if (!rules.temperatures.includes(String(lead.temperature || ""))) return false;
  }
  if (typeof rules.minScore === "number" && Number(lead.score || 0) < rules.minScore) {
    return false;
  }
  if (Array.isArray(rules.sources) && rules.sources.length > 0) {
    if (!rules.sources.includes(String(lead.source || ""))) return false;
  }
  if (Array.isArray(rules.tags) && rules.tags.length > 0) {
    const leadTags = Array.isArray(lead.tags) ? (lead.tags as string[]) : [];
    if (!rules.tags.some((t) => leadTags.includes(t))) return false;
  }
  return true;
}

export async function listSegmentLeads(
  segmentId: string | null | undefined,
  sbOverride?: SupabaseClient
): Promise<Array<Record<string, unknown>>> {
  const sb = sbOverride || supabaseAdmin();
  let rules: SegmentRules = { requireMarketingConsent: true };
  if (segmentId) {
    const { data: seg } = await sb.from("segments").select("rules").eq("id", segmentId).maybeSingle();
    if (seg?.rules && typeof seg.rules === "object") {
      rules = seg.rules as SegmentRules;
    }
  }

  const { data: leads } = await sb
    .from("leads")
    .select("*")
    .eq("opted_out", false)
    .order("score", { ascending: false })
    .limit(500);

  return (leads || []).filter((l) => matchesSegmentRules(l as Record<string, unknown>, rules));
}

export async function upsertSegment(input: {
  id?: string;
  slug: string;
  name: string;
  description?: string | null;
  rules: SegmentRules;
  actorEmail: string;
  sb?: SupabaseClient;
}): Promise<Record<string, unknown>> {
  const sb = input.sb || supabaseAdmin();
  const slug = sanitizeSingleLine(input.slug, 80).toLowerCase().replace(/[^a-z0-9_-]+/g, "_");
  if (!slug) throw new Error("Segment slug is required.");

  const payload = {
    slug,
    name: sanitizeSingleLine(input.name, 140),
    description: input.description ? sanitizeSingleLine(input.description, 300) : null,
    rules: input.rules,
    dynamic: true,
  };

  const { data, error } = await sb
    .from("segments")
    .upsert(payload, { onConflict: "slug" })
    .select("*")
    .single();
  if (error || !data) throw error || new Error("Failed to save audience segment.");
  return data as Record<string, unknown>;
}

/** Creates/updates an email marketing campaign and generates its Approval Gate draft. */
export async function upsertCampaignWithApprovalDraft(input: {
  id?: string;
  name: string;
  type?: "newsletter" | "drip" | "behaviour_trigger" | "ab_test";
  audienceSegmentId?: string | null;
  subject: string;
  blocks: EmailBlock[];
  triggerEvent?: BehaviourTriggerEvent | null;
  abEnabled?: boolean;
  abMetric?: "open_rate" | "click_rate" | "reply_rate";
  abMinSampleSize?: number;
  variantBSubject?: string | null;
  variantBBody?: string | null;
  scheduledAt?: string | null;
  actorEmail: string;
  sb?: SupabaseClient;
}): Promise<{ campaign: Record<string, unknown>; draftId: string }> {
  const sb = input.sb || supabaseAdmin();
  const safeSubject = sanitizeSingleLine(input.subject, 200);
  const rendered = renderEmailBlocks({
    subject: safeSubject,
    blocks: input.blocks,
    unsubscribeUrl: "https://thehoneypalaceafrica.com/unsubscribe/preview",
  });

  const draft = await createDraft({
    entityType: "content",
    channel: "email",
    subject: safeSubject,
    body: rendered.text,
    purpose: "marketing",
    createdBy: input.actorEmail,
    notifyExternal: false,
    sb,
  });

  const rowPayload: Record<string, unknown> = {
    name: sanitizeSingleLine(input.name, 160),
    type: input.type || (input.abEnabled ? "ab_test" : "newsletter"),
    audience_segment_id: input.audienceSegmentId || null,
    status: "draft",
    subject: safeSubject,
    blocks: input.blocks,
    rendered_html: rendered.html,
    rendered_text: rendered.text,
    trigger_event: input.triggerEvent || null,
    ab_enabled: Boolean(input.abEnabled),
    ab_metric: input.abMetric || "open_rate",
    ab_min_sample_size: Math.max(2, Math.min(1000, input.abMinSampleSize || 20)),
    ab_variant_a: { subject: safeSubject, body: rendered.text, sent: 0, opened: 0, clicked: 0, replied: 0 },
    ab_variant_b: {
      subject: sanitizeSingleLine(input.variantBSubject || safeSubject, 200),
      body: sanitizeText(input.variantBBody || rendered.text, 3500),
      sent: 0,
      opened: 0,
      clicked: 0,
      replied: 0,
    },
    approval_draft_id: draft.id,
    scheduled_at: input.scheduledAt || null,
    created_by: sanitizeSingleLine(input.actorEmail, 160),
  };

  let saved: Record<string, unknown> | null = null;
  if (input.id) {
    const { data, error } = await sb.from("campaigns").update(rowPayload).eq("id", input.id).select("*").single();
    if (error || !data) throw error || new Error("Failed to update campaign.");
    saved = data as Record<string, unknown>;
  } else {
    const { data, error } = await sb.from("campaigns").insert(rowPayload).select("*").single();
    if (error || !data) throw error || new Error("Failed to create campaign.");
    saved = data as Record<string, unknown>;
  }

  await recordAudit(
    {
      actorEmail: input.actorEmail,
      actorType: "user",
      action: "campaign_upsert",
      entityType: "campaign",
      entityId: String(saved.id),
      summary: `Saved ${String(saved.type)} campaign "${String(saved.name)}" (pending approval)`,
      meta: { draft_id: draft.id, ab_enabled: Boolean(input.abEnabled) },
    },
    sb
  );

  return { campaign: saved, draftId: draft.id };
}

/**
 * Executes an approved campaign against its segment.
 * - Requires human approval via `assertDraftApprovedForSend(campaign.approval_draft_id)`
 * - Checks `marketing_consent` AND `suppression_list` before EVERY single send
 * - Splits 50/50 for A/B tests and updates metrics cleanly.
 */
export async function executeApprovedCampaign(input: {
  campaignId: string;
  dryRun?: boolean;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  sent: number;
  skippedConsent: number;
  skippedSuppressed: number;
  failed: number;
  error?: string;
}> {
  const sb = input.sb || supabaseAdmin();
  const { data: camp } = await sb.from("campaigns").select("*").eq("id", input.campaignId).maybeSingle();
  if (!camp) {
    return { ok: false, sent: 0, skippedConsent: 0, skippedSuppressed: 0, failed: 0, error: "Campaign not found." };
  }
  if (!camp.approval_draft_id) {
    return {
      ok: false,
      sent: 0,
      skippedConsent: 0,
      skippedSuppressed: 0,
      failed: 0,
      error: "Approval required: campaign has no linked approval draft.",
    };
  }

  let approvedBody: string;
  let reviewerId: string;
  try {
    const app = await assertDraftApprovedForSend(String(camp.approval_draft_id), sb);
    approvedBody = app.finalBody;
    reviewerId = app.draft.reviewer_id!;
  } catch (err) {
    return {
      ok: false,
      sent: 0,
      skippedConsent: 0,
      skippedSuppressed: 0,
      failed: 0,
      error: err instanceof Error ? err.message : "Campaign draft is not yet approved.",
    };
  }

  // Load segment leads directly (and still filter every row strictly for consent + suppression)
  const { data: allLeads } = await sb.from("leads").select("*").limit(500);
  let rules: SegmentRules = { requireMarketingConsent: true };
  if (camp.audience_segment_id) {
    const { data: seg } = await sb.from("segments").select("rules").eq("id", camp.audience_segment_id).maybeSingle();
    if (seg?.rules && typeof seg.rules === "object") {
      rules = seg.rules as SegmentRules;
    }
  }

  const dryRun = isOutreachDryRun(input.dryRun);
  const mailboxSel = await selectNextMailbox({ sb }).catch(() => null);
  const fromOverride = mailboxSel && mailboxSel.ok ? mailboxSel.mailbox.email : undefined;
  const mailboxId = mailboxSel && mailboxSel.ok && !mailboxSel.virtual ? mailboxSel.mailbox.id : null;

  let sent = 0;
  let skippedConsent = 0;
  let skippedSuppressed = 0;
  let failed = 0;

  const varA = ((camp.ab_variant_a || {}) as Partial<AbVariantStats>) || {};
  const varB = ((camp.ab_variant_b || {}) as Partial<AbVariantStats>) || {};
  let sentA = Number(varA.sent || 0);
  let sentB = Number(varB.sent || 0);

  for (const lead of allLeads || []) {
    // Segment structural match check ignoring consent so we accurately count skippedConsent
    const structuralRules: SegmentRules = { ...rules, requireMarketingConsent: false };
    if (lead.opted_out !== true && !matchesSegmentRules(lead as Record<string, unknown>, structuralRules)) {
      continue;
    }

    const email = sanitizeEmailAddress(lead.email);
    if (!email) continue;

    // 1. Strict consent & opt-out guard (Section 5.5 AC)
    const allowed = checkOutboundAllowed(lead as never, "marketing");
    if (!allowed.allowed) {
      if (allowed.code === "opted_out") skippedSuppressed++;
      else skippedConsent++;
      continue;
    }

    // 2. Global suppression list check
    const supp = await isAddressSuppressed({
      email,
      phone: lead.phone ? String(lead.phone) : null,
      channel: "email",
      sb,
    }).catch(() => ({ suppressed: false }));
    if (supp.suppressed) {
      skippedSuppressed++;
      continue;
    }

    // 3. A/B Variant assignment
    const useB = Boolean(camp.ab_enabled) && (sent + 1) % 2 === 0;
    const chosenSubject = useB
      ? String(varB.subject || camp.subject)
      : String(varA.subject || camp.subject);
    const chosenBody = useB ? String(varB.body || approvedBody) : approvedBody;

    const sendRes = await sendEmailToLead({
      leadId: String(lead.id),
      subject: chosenSubject,
      body: chosenBody,
      purpose: "marketing",
      author: `campaign:${String(camp.name)}`,
      dryRun,
      fromOverride,
      draftId: String(camp.approval_draft_id),
      approvedBy: reviewerId,
      approvedAt: new Date().toISOString(),
      mailboxId,
      sb,
      fetchImpl: input.fetchImpl,
    });

    if (sendRes.ok) {
      sent++;
      if (useB) sentB++;
      else sentA++;
      if (mailboxId) await recordMailboxSend(mailboxId, new Date(), sb).catch(() => {});
    } else if (sendRes.blocked) {
      skippedSuppressed++;
    } else {
      failed++;
    }
  }

  const nextMetrics = {
    sent,
    delivered: sent,
    opened: 0,
    clicked: 0,
    replied: 0,
    bounced: failed,
    unsubscribed: 0,
  };

  await sb
    .from("campaigns")
    .update({
      status: "completed",
      metrics: nextMetrics,
      ab_variant_a: { ...varA, sent: sentA },
      ab_variant_b: { ...varB, sent: sentB },
    })
    .eq("id", input.campaignId);

  await recordAudit(
    {
      actorEmail: reviewerId,
      actorType: "user",
      action: "campaign_sent",
      entityType: "campaign",
      entityId: input.campaignId,
      summary: `${dryRun ? "[DRY RUN] " : ""}Sent campaign "${String(camp.name)}" to ${sent} consented recipient(s)`,
      meta: { sent, skippedConsent, skippedSuppressed, failed },
    },
    sb
  );

  await emitEvent(
    {
      eventName: "campaign.sent",
      entityType: "campaign",
      entityId: input.campaignId,
      payload: { sent, skippedConsent, skippedSuppressed },
      actorType: "user",
      actorId: reviewerId,
    },
    { sb }
  );

  logger.info("campaign.executed", { campaign_id: input.campaignId, sent, skippedConsent, skippedSuppressed });

  return { ok: true, sent, skippedConsent, skippedSuppressed, failed };
}

/**
 * Evaluates an A/B test campaign using its configured metric (`open_rate` / `click_rate` / `reply_rate`)
 * and `ab_min_sample_size`, recording the winning variant (`"A"` or `"B"`).
 */
export async function evaluateCampaignAbWinner(input: {
  campaignId: string;
  actorEmail?: string;
  sb?: SupabaseClient;
}): Promise<{
  decided: boolean;
  winner?: "A" | "B";
  metric: string;
  rateA: number;
  rateB: number;
  reason: string;
}> {
  const sb = input.sb || supabaseAdmin();
  const { data: camp } = await sb.from("campaigns").select("*").eq("id", input.campaignId).maybeSingle();
  if (!camp) {
    return { decided: false, metric: "open_rate", rateA: 0, rateB: 0, reason: "Campaign not found." };
  }

  const metric = String(camp.ab_metric || "open_rate") as "open_rate" | "click_rate" | "reply_rate";
  const minSample = Math.max(2, Number(camp.ab_min_sample_size || 20));
  const a = (camp.ab_variant_a || {}) as Partial<AbVariantStats>;
  const b = (camp.ab_variant_b || {}) as Partial<AbVariantStats>;
  const sentA = Number(a.sent || 0);
  const sentB = Number(b.sent || 0);

  const numerator = (stats: Partial<AbVariantStats>) =>
    metric === "click_rate"
      ? Number(stats.clicked || 0)
      : metric === "reply_rate"
        ? Number(stats.replied || 0)
        : Number(stats.opened || 0);

  const rateA = sentA > 0 ? Math.round((numerator(a) / sentA) * 1000) / 10 : 0;
  const rateB = sentB > 0 ? Math.round((numerator(b) / sentB) * 1000) / 10 : 0;

  if (sentA < minSample || sentB < minSample) {
    return {
      decided: false,
      metric,
      rateA,
      rateB,
      reason: `Sample size too small (A=${sentA}, B=${sentB}; need >= ${minSample} per variant).`,
    };
  }

  const winner: "A" | "B" = rateB > rateA ? "B" : "A";
  const nowIso = new Date().toISOString();

  await sb
    .from("campaigns")
    .update({
      ab_winner: winner,
      ab_winner_decided_at: nowIso,
    })
    .eq("id", input.campaignId);

  await recordAudit(
    {
      actorEmail: input.actorEmail || "system:ab_tester",
      actorType: input.actorEmail ? "user" : "system",
      action: "campaign_ab_winner",
      entityType: "campaign",
      entityId: input.campaignId,
      summary: `Picked A/B Winner Variant ${winner} (${metric}: A=${rateA}%, B=${rateB}%)`,
      meta: { winner, metric, rateA, rateB, sentA, sentB },
    },
    sb
  );

  return {
    decided: true,
    winner,
    metric,
    rateA,
    rateB,
    reason: `Variant ${winner} won on ${metric} (${winner === "A" ? rateA : rateB}% vs ${winner === "A" ? rateB : rateA}%).`,
  };
}

/**
 * Handles behaviour triggers (`email_opened`, `email_clicked`, `pricing_visited`, `form_abandoned`)
 * by queueing a pending approval draft for consented, non-suppressed leads.
 */
export async function handleBehaviourTrigger(input: {
  leadId: string;
  event: BehaviourTriggerEvent;
  sb?: SupabaseClient;
}): Promise<{ triggered: number; draftIds: string[] }> {
  const sb = input.sb || supabaseAdmin();
  const { data: lead } = await sb.from("leads").select("*").eq("id", input.leadId).maybeSingle();
  if (!lead) return { triggered: 0, draftIds: [] };

  const consentCheck = checkOutboundAllowed(lead as never, "marketing");
  if (!consentCheck.allowed) return { triggered: 0, draftIds: [] };

  const supp = await isAddressSuppressed({
    email: lead.email ? String(lead.email) : null,
    phone: lead.phone ? String(lead.phone) : null,
    sb,
  }).catch(() => ({ suppressed: false }));
  if (supp.suppressed) return { triggered: 0, draftIds: [] };

  const { data: triggerCampaigns } = await sb
    .from("campaigns")
    .select("id,name,subject,rendered_text,status")
    .eq("type", "behaviour_trigger")
    .eq("trigger_event", input.event)
    .in("status", ["approved", "running"])
    .limit(5);

  const draftIds: string[] = [];
  for (const camp of triggerCampaigns || []) {
    const channel = lead.email ? "email" : "whatsapp";
    const recipientAddress = lead.email ? String(lead.email) : lead.phone ? String(lead.phone) : null;
    const draft = await createDraft({
      entityType: "outreach",
      leadId: String(lead.id),
      channel,
      recipientAddress,
      subject: String(camp.subject || `Following up (${input.event})`),
      body: String(
        camp.rendered_text ||
          `Hello ${String(lead.name || "there")}, we noticed you checked our honey options recently. Ready to order with code WELCOME10? Reply STOP anytime to opt out.`
      ),
      purpose: "marketing",
      createdBy: `behaviour_trigger:${input.event}`,
      notifyExternal: false,
      sb,
    });
    draftIds.push(draft.id);
  }

  return { triggered: draftIds.length, draftIds };
}
