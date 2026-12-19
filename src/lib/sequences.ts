import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "./supabase/admin";
import { draftFollowUp } from "./gemini";
import { sendSmsToLead } from "./sms";
import { sendEmailToLead } from "./email";
import { logger } from "./logger";
import { sanitizeEmailAddress, sanitizeSingleLine, sanitizeText } from "./sanitize";
import { normalisePhone } from "./leads";
import type { OutboundPurpose } from "./compliance";
import { createDraft } from "../modules/approvals/service";
import { isAddressSuppressed } from "../modules/compliance/suppression";

const DAY_MS = 86_400_000;
export const QUIET_START_HOUR_ACCRA = 20; // 20:00 Africa/Accra
export const QUIET_END_HOUR_ACCRA = 7;    // 07:00 Africa/Accra

export type SequenceStepRecord = {
  id: string;
  sequence_id: string;
  step_order: number;
  day_offset: number;
  channel: "sms" | "email" | "whatsapp" | "telegram" | "linkedin";
  purpose: OutboundPurpose;
  subject: string | null;
  template_id: string | null;
  template_body: string | null;
  ai_prompt: string | null;
};

export type SequenceEnrollmentRecord = {
  id: string;
  sequence_id: string;
  lead_id: string;
  step: number;
  enrolled_at: string;
  next_run_at: string | null;
  last_run_at: string | null;
  status: "active" | "paused" | "completed" | "stopped";
  stopped_reason: string | null;
};

/** Returns current hour (0-23) in Africa/Accra (GMT / UTC+0). */
export function getAccraHour(date: Date): number {
  const formatted = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Accra",
    hour: "2-digit",
    hour12: false,
  }).format(date);
  const hour = Number(formatted);
  return Number.isFinite(hour) ? hour % 24 : date.getUTCHours();
}

/** True during quiet hours (20:00 through 06:59 Africa/Accra). */
export function isQuietHoursAccra(date: Date): boolean {
  const h = getAccraHour(date);
  return h >= QUIET_START_HOUR_ACCRA || h < QUIET_END_HOUR_ACCRA;
}

/**
 * If `date` falls inside quiet hours (20:00-07:00 Africa/Accra), shifts it forward
 * to the next 07:00:00 Africa/Accra (UTC+0). Otherwise returns `date`.
 */
export function nextAllowedAccraTime(date: Date): Date {
  const h = getAccraHour(date);
  if (h < QUIET_END_HOUR_ACCRA) {
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), QUIET_END_HOUR_ACCRA, 0, 0, 0));
  }
  if (h >= QUIET_START_HOUR_ACCRA) {
    return new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1, QUIET_END_HOUR_ACCRA, 0, 0, 0)
    );
  }
  return new Date(date.getTime());
}

export function renderTemplateText(
  template: string,
  lead: { name?: string | null; company?: string | null }
): string {
  const rawName = sanitizeSingleLine(lead.name, 100);
  const firstName = rawName ? rawName.split(/\s+/)[0] : "there";
  const company = sanitizeSingleLine(lead.company, 120) || "your team";
  return template.replace(/\{\{\s*name\s*\}\}/gi, firstName).replace(/\{\{\s*company\s*\}\}/gi, company);
}

/**
 * Halts all active or paused sequence enrollments for a lead (called on reply, won, lost, or opt-out).
 */
export async function haltLeadEnrollments(
  leadId: string,
  reason: string,
  clientOverride?: SupabaseClient
): Promise<number> {
  const sb = clientOverride || supabaseAdmin();
  const safeReason = sanitizeSingleLine(reason, 200) || "Sequence halted";

  const { data: activeRows } = await sb
    .from("sequence_enrollments")
    .select("id,sequence_id,status")
    .eq("lead_id", leadId)
    .in("status", ["active", "paused"]);

  if (!Array.isArray(activeRows) || activeRows.length === 0) return 0;

  let halted = 0;
  for (const row of activeRows) {
    const { error } = await sb
      .from("sequence_enrollments")
      .update({
        status: "stopped",
        next_run_at: null,
        stopped_reason: safeReason,
      })
      .eq("id", row.id);
    if (!error) halted++;
  }

  if (halted > 0) {
    await sb.from("lead_activities").insert({
      lead_id: leadId,
      kind: "sequence_stopped",
      body: `Nurture sequence halted (${safeReason}).`,
      meta: { halted_count: halted, reason: safeReason },
    });
    logger.info("sequence.halted", { lead_id: leadId, halted, reason: safeReason });
  }

  return halted;
}

/**
 * Pauses all active sequence enrollments for a lead (e.g. on inbound WhatsApp message).
 */
export async function pauseLeadEnrollments(
  leadId: string,
  reason: string,
  clientOverride?: SupabaseClient
): Promise<number> {
  const sb = clientOverride || supabaseAdmin();
  const safeReason = sanitizeSingleLine(reason, 200) || "Sequence paused";

  const { data: activeRows } = await sb
    .from("sequence_enrollments")
    .select("id,sequence_id,status")
    .eq("lead_id", leadId)
    .eq("status", "active");

  if (!Array.isArray(activeRows) || activeRows.length === 0) return 0;

  let paused = 0;
  for (const row of activeRows) {
    const { error } = await sb
      .from("sequence_enrollments")
      .update({
        status: "paused",
        stopped_reason: safeReason,
      })
      .eq("id", row.id);
    if (!error) paused++;
  }

  if (paused > 0) {
    await sb.from("lead_activities").insert({
      lead_id: leadId,
      kind: "sequence_paused",
      body: `Nurture sequence paused (${safeReason}).`,
      meta: { paused_count: paused, reason: safeReason },
    });
    logger.info("sequence.paused", { lead_id: leadId, paused, reason: safeReason });
  }

  return paused;
}

/**
 * Enrols a lead into a specific active sequence if eligible and not already enrolled.
 */
export async function enrollLeadInSequence(
  leadId: string,
  sequenceId: string,
  opts: { now?: Date; sb?: SupabaseClient } = {}
): Promise<{ enrolled: boolean; enrollmentId?: string; reason?: string }> {
  const sb = opts.sb || supabaseAdmin();
  const now = opts.now || new Date();

  const { data: lead } = await sb
    .from("leads")
    .select("id,stage,opted_out,phone,email")
    .eq("id", leadId)
    .maybeSingle();

  if (!lead) return { enrolled: false, reason: "Lead not found" };
  if (lead.opted_out) return { enrolled: false, reason: "Lead is opted out" };
  const supp = await isAddressSuppressed({ phone: lead.phone, email: lead.email, sb }).catch(() => ({ suppressed: false }));
  if (supp.suppressed) return { enrolled: false, reason: "Contact is on global suppression list" };
  if (lead.stage === "replied" || lead.stage === "won" || lead.stage === "lost") {
    return { enrolled: false, reason: `Lead stage is ${lead.stage}` };
  }

  const { data: seq } = await sb
    .from("sequences")
    .select("id,name,active")
    .eq("id", sequenceId)
    .maybeSingle();
  if (!seq || !seq.active) return { enrolled: false, reason: "Sequence not active" };

  // Avoid duplicate active/paused enrollment in the same sequence
  const { data: existing } = await sb
    .from("sequence_enrollments")
    .select("id,status")
    .eq("lead_id", leadId)
    .eq("sequence_id", sequenceId)
    .in("status", ["active", "paused"])
    .maybeSingle();

  if (existing) return { enrolled: false, enrollmentId: String(existing.id), reason: "Already enrolled" };

  const { data: steps } = await sb
    .from("sequence_steps")
    .select("step_order,day_offset")
    .eq("sequence_id", sequenceId)
    .order("step_order", { ascending: true });

  if (!Array.isArray(steps) || steps.length === 0) {
    return { enrolled: false, reason: "Sequence has no steps" };
  }

  const firstStep = steps[0];
  const scheduled = nextAllowedAccraTime(new Date(now.getTime() + Number(firstStep.day_offset || 0) * DAY_MS));

  const { data: inserted, error } = await sb
    .from("sequence_enrollments")
    .insert({
      sequence_id: sequenceId,
      lead_id: leadId,
      step: Number(firstStep.step_order || 0),
      enrolled_at: now.toISOString(),
      next_run_at: scheduled.toISOString(),
      status: "active",
      stopped_reason: null,
    })
    .select("id")
    .single();

  if (error || !inserted) {
    return { enrolled: false, reason: error?.message || "Failed to enrol" };
  }

  await sb.from("lead_activities").insert({
    lead_id: leadId,
    kind: "sequence_enrolled",
    body: `Enrolled in sequence "${sanitizeSingleLine(seq.name, 120)}".`,
    meta: { sequence_id: sequenceId, enrollment_id: inserted.id, next_run_at: scheduled.toISOString() },
  });

  logger.info("sequence.enrolled", { lead_id: leadId, sequence_id: sequenceId, enrollment_id: inserted.id });
  return { enrolled: true, enrollmentId: String(inserted.id) };
}

/** Auto-enrols a newly classified lead into the active sequence for its track. */
export async function enrollLeadInTrackSequence(
  leadId: string,
  track: string,
  opts: { now?: Date; sb?: SupabaseClient } = {}
): Promise<{ enrolled: boolean; enrollmentId?: string; reason?: string }> {
  if (!track || track === "unknown") return { enrolled: false, reason: "Unclassified track" };
  const sb = opts.sb || supabaseAdmin();
  const { data: seq } = await sb
    .from("sequences")
    .select("id")
    .eq("track", track)
    .eq("active", true)
    .limit(1)
    .maybeSingle();

  if (!seq) return { enrolled: false, reason: "No active sequence for track" };
  return enrollLeadInSequence(leadId, String(seq.id), opts);
}

export type ProcessSequencesSummary = {
  ok: boolean;
  quietHours: boolean;
  now: string;
  processed: number;
  sent: number;
  draftsCreated: number;
  awaitingApproval: number;
  halted: number;
  completed: number;
  deferred: number;
  skipped: number;
  failed: number;
};

/** Advances a sequence enrollment to its next scheduled step or marks it completed. */
export async function advanceEnrollmentAfterStep(
  enrollment: { id: string; sequence_id: string; enrolled_at: string; step: number },
  currentStepOrder: number,
  now: Date = new Date(),
  sbOverride?: SupabaseClient
): Promise<"completed" | "advanced"> {
  const sb = sbOverride || supabaseAdmin();
  const nowIso = now.toISOString();
  const { data: stepsData } = await sb
    .from("sequence_steps")
    .select("step_order,day_offset")
    .eq("sequence_id", enrollment.sequence_id)
    .order("step_order", { ascending: true });

  const steps = (stepsData || []) as Array<{ step_order: number; day_offset: number }>;
  const currentStep = steps.find((s) => s.step_order === currentStepOrder) || {
    step_order: currentStepOrder,
    day_offset: 0,
  };
  const nextStep = steps.find((s) => s.step_order > currentStepOrder);

  if (!nextStep) {
    await sb
      .from("sequence_enrollments")
      .update({
        step: currentStepOrder + 1,
        last_run_at: nowIso,
        next_run_at: null,
        status: "completed",
      })
      .eq("id", enrollment.id);
    return "completed";
  }

  const enrolledMs = new Date(enrollment.enrolled_at).getTime();
  const targetMs = enrolledMs + nextStep.day_offset * DAY_MS;
  const minNextMs = now.getTime() + Math.max(1, nextStep.day_offset - currentStep.day_offset) * DAY_MS;
  const nextRun = nextAllowedAccraTime(new Date(Math.max(targetMs, minNextMs)));
  await sb
    .from("sequence_enrollments")
    .update({
      step: nextStep.step_order,
      last_run_at: nowIso,
      next_run_at: nextRun.toISOString(),
    })
    .eq("id", enrollment.id);
  return "advanced";
}

/**
 * Processes all due active sequence enrollments (called by /api/cron/sequences).
 * Respects Africa/Accra quiet hours (20:00-07:00), halts on reply/won/lost/opt-out,
 * personalises with Gemini ONLY when `step.ai_prompt` is non-empty, and guarantees
 * each step fires at most once in order.
 */
export async function processDueSequences(opts: {
  now?: Date;
  limit?: number;
  dryRun?: boolean;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
} = {}): Promise<ProcessSequencesSummary> {
  const now = opts.now || new Date();
  const nowIso = now.toISOString();

  if (isQuietHoursAccra(now)) {
    logger.info("sequence.quiet_hours_skip", { accra_hour: getAccraHour(now) });
    return {
      ok: true,
      quietHours: true,
      now: nowIso,
      processed: 0,
      sent: 0,
      draftsCreated: 0,
      awaitingApproval: 0,
      halted: 0,
      completed: 0,
      deferred: 0,
      skipped: 0,
      failed: 0,
    };
  }

  const sb = opts.sb || supabaseAdmin();
  const maxBatch = Math.max(1, Math.min(100, opts.limit || 50));

  const { data: dueRows, error } = await sb
    .from("sequence_enrollments")
    .select("*")
    .eq("status", "active")
    .lte("next_run_at", nowIso)
    .order("next_run_at", { ascending: true })
    .limit(maxBatch);

  if (error || !Array.isArray(dueRows)) {
    return {
      ok: false,
      quietHours: false,
      now: nowIso,
      processed: 0,
      sent: 0,
      draftsCreated: 0,
      awaitingApproval: 0,
      halted: 0,
      completed: 0,
      deferred: 0,
      skipped: 0,
      failed: 1,
    };
  }

  const summary: ProcessSequencesSummary = {
    ok: true,
    quietHours: false,
    now: nowIso,
    processed: 0,
    sent: 0,
    draftsCreated: 0,
    awaitingApproval: 0,
    halted: 0,
    completed: 0,
    deferred: 0,
    skipped: 0,
    failed: 0,
  };

  for (const enrollment of dueRows as SequenceEnrollmentRecord[]) {
    summary.processed++;

    const { data: seq } = await sb
      .from("sequences")
      .select("id,slug,name,active,track,require_approval,mailbox_id,timezone")
      .eq("id", enrollment.sequence_id)
      .maybeSingle();

    if (!seq || !seq.active) {
      summary.skipped++;
      continue;
    }

    const { data: lead } = await sb.from("leads").select("*").eq("id", enrollment.lead_id).maybeSingle();
    if (!lead) {
      await sb
        .from("sequence_enrollments")
        .update({ status: "stopped", next_run_at: null, stopped_reason: "Lead deleted" })
        .eq("id", enrollment.id);
      summary.halted++;
      continue;
    }

    // Halt guard 1: opt-out, global suppression list, or replied/closed stage
    const suppCheck = await isAddressSuppressed({ phone: lead.phone, email: lead.email, sb }).catch(() => ({
      suppressed: false,
    }));
    if (lead.opted_out || suppCheck.suppressed) {
      await haltLeadEnrollments(lead.id, lead.opted_out ? "Lead opted out" : "Recipient suppressed", sb);
      summary.halted++;
      continue;
    }
    if (lead.stage === "replied" || lead.stage === "won" || lead.stage === "lost") {
      await haltLeadEnrollments(lead.id, `Lead marked ${lead.stage}`, sb);
      summary.halted++;
      continue;
    }

    // Halt guard 2b: email bounce/complaint recorded since enrollment
    const { data: bouncedMsgs } = await sb
      .from("messages")
      .select("id,status,error")
      .eq("lead_id", lead.id)
      .eq("direction", "outbound")
      .in("status", ["failed", "rejected"])
      .gt("created_at", enrollment.enrolled_at)
      .limit(5);

    const hasBounceOrComplaint = (bouncedMsgs || []).some((m) =>
      /bounce|complaint|spam/i.test(String(m.error || "")) || m.status === "rejected"
    );
    if (hasBounceOrComplaint) {
      await haltLeadEnrollments(lead.id, "Email bounced or complained", sb);
      summary.halted++;
      continue;
    }

    // Halt guard 2: inbound reply recorded since enrollment
    const { data: replyActs } = await sb
      .from("lead_activities")
      .select("id")
      .eq("lead_id", lead.id)
      .eq("kind", "inbound_repeat")
      .gt("created_at", enrollment.enrolled_at)
      .limit(1);

    const { data: replyMsgs } = await sb
      .from("messages")
      .select("id")
      .eq("lead_id", lead.id)
      .eq("direction", "inbound")
      .gt("created_at", enrollment.enrolled_at)
      .limit(1);

    if (
      (Array.isArray(replyActs) && replyActs.length > 0) ||
      (Array.isArray(replyMsgs) && replyMsgs.length > 0)
    ) {
      await haltLeadEnrollments(lead.id, "Lead replied", sb);
      summary.halted++;
      continue;
    }

    const { data: stepsData } = await sb
      .from("sequence_steps")
      .select("*")
      .eq("sequence_id", enrollment.sequence_id)
      .order("step_order", { ascending: true });

    const steps = (stepsData || []) as SequenceStepRecord[];
    const currentStep = steps.find((s) => s.step_order === enrollment.step);
    if (!currentStep) {
      await sb
        .from("sequence_enrollments")
        .update({ status: "completed", next_run_at: null, last_run_at: nowIso })
        .eq("id", enrollment.id);
      summary.completed++;
      continue;
    }

    // Resolve template body (template_id takes priority when linked, falling back to template_body)
    let baseTemplate = currentStep.template_body || "";
    if (currentStep.template_id) {
      const { data: tpl } = await sb
        .from("message_templates")
        .select("body")
        .eq("id", currentStep.template_id)
        .maybeSingle();
      if (tpl?.body) baseTemplate = String(tpl.body);
    }

    const hasEmail = Boolean(sanitizeEmailAddress(lead.email));
    const hasPhone = Boolean(normalisePhone(lead.phone));
    const hasTelegram = Boolean(lead.telegram_chat_id);
    const channel: SequenceStepRecord["channel"] =
      currentStep.channel === "telegram" && hasTelegram
        ? "telegram"
        : currentStep.channel === "whatsapp" && hasPhone
          ? "whatsapp"
          : currentStep.channel === "linkedin"
            ? "linkedin"
            : currentStep.channel === "email"
              ? hasEmail
                ? "email"
                : "sms"
              : hasPhone
                ? "sms"
                : "email";

    let messageBody = renderTemplateText(baseTemplate, lead);
    let subject = currentStep.subject || `${sanitizeSingleLine(seq.name, 120)} — The Honey Palace Africa`;

    // Personalise with Gemini ONLY when the step explicitly configures `ai_prompt`
    if (currentStep.ai_prompt && currentStep.ai_prompt.trim()) {
      try {
        const draft = await draftFollowUp({
          lead: {
            name: lead.name,
            company: lead.company,
            track: lead.track,
            stage: lead.stage,
            interest: lead.interest,
            message: lead.message,
            ai_summary: lead.ai_summary,
            opted_out: lead.opted_out,
            marketing_consent: lead.marketing_consent,
            consent_status: lead.consent_status,
          },
          channel:
            channel === "email" || channel === "sms" || channel === "whatsapp"
              ? channel
              : "email",
          goal: currentStep.ai_prompt,
          purpose: currentStep.purpose,
        });
        if (!draft.ai_unavailable && draft.body) {
          messageBody = sanitizeText(draft.body, channel === "sms" ? 480 : 2500);
          if (channel === "email" && draft.subject) {
            subject = sanitizeSingleLine(draft.subject, 200);
          }
        }
      } catch (err) {
        // Keep template fallback on AI failure unless opted out / suppressed
        logger.warn("sequence.ai_personalise_fallback", {
          enrollment_id: enrollment.id,
          step: currentStep.step_order,
          reason: err instanceof Error ? err.message : "ai_error",
        });
      }
    }

    // Approval Gate Mode (`require_approval === true`, default in production DB)
    if (seq.require_approval === true) {
      const { data: existingDrafts } = await sb
        .from("drafts")
        .select("id,status,reviewer_id,reviewed_at,scheduled_for")
        .eq("sequence_enrollment_id", enrollment.id)
        .eq("sequence_step_order", currentStep.step_order)
        .order("created_at", { ascending: false })
        .limit(1);

      const existingDraft = Array.isArray(existingDrafts) ? existingDrafts[0] : null;

      if (existingDraft) {
        const dStatus = String(existingDraft.status);
        if (dStatus === "pending") {
          summary.awaitingApproval++;
          continue;
        }
        if (dStatus === "rejected") {
          await sb
            .from("sequence_enrollments")
            .update({ status: "paused", stopped_reason: "Sequence step draft rejected by reviewer" })
            .eq("id", enrollment.id);
          summary.halted++;
          continue;
        }
        if (dStatus === "approved" || dStatus === "edited" || dStatus === "scheduled") {
          const { dispatchApprovedDraft } = await import("../modules/messaging/adapter");
          const dRes = await dispatchApprovedDraft({
            draftId: String(existingDraft.id),
            dryRun: opts.dryRun,
            skipEnrollmentAdvance: true,
            now,
            sb,
            fetchImpl: opts.fetchImpl,
          });
          if (!dRes.ok) {
            if (dRes.deferred && dRes.scheduledFor) {
              await sb
                .from("sequence_enrollments")
                .update({ next_run_at: dRes.scheduledFor })
                .eq("id", enrollment.id);
              summary.deferred++;
              continue;
            }
            if (dRes.code === "opted_out" || dRes.code === "suppressed") {
              await haltLeadEnrollments(lead.id, "Recipient opted out / suppressed", sb);
              summary.halted++;
              continue;
            }
            summary.failed++;
            continue;
          }
          summary.sent++;
          const adv = await advanceEnrollmentAfterStep(enrollment, currentStep.step_order, now, sb);
          if (adv === "completed") summary.completed++;
          continue;
        }
        if (dStatus === "sent") {
          const adv = await advanceEnrollmentAfterStep(enrollment, currentStep.step_order, now, sb);
          if (adv === "completed") summary.completed++;
          continue;
        }
      }

      // Generate new pending draft waiting for human approval before sending
      const recipientAddress =
        channel === "email"
          ? sanitizeEmailAddress(lead.email)
          : channel === "telegram"
            ? lead.telegram_chat_id ? String(lead.telegram_chat_id) : null
            : normalisePhone(lead.phone);

      await createDraft({
        entityType: "sequence_step",
        leadId: lead.id,
        channel: channel as "email" | "sms" | "whatsapp" | "telegram" | "linkedin",
        recipientAddress,
        subject: channel === "email" ? subject : null,
        body: messageBody,
        purpose: currentStep.purpose,
        sequenceEnrollmentId: enrollment.id,
        sequenceStepOrder: currentStep.step_order,
        mailboxId: seq.mailbox_id ? String(seq.mailbox_id) : null,
        createdBy: `sequence:${seq.slug || seq.name}`,
        notifyExternal: false,
        sb,
        fetchImpl: opts.fetchImpl,
      });
      summary.draftsCreated++;
      continue;
    }

    const sendResult =
      channel === "email"
        ? await sendEmailToLead({
            leadId: lead.id,
            subject,
            body: messageBody,
            purpose: currentStep.purpose,
            author: `sequence:${seq.name}`,
            dryRun: opts.dryRun,
            sb,
            fetchImpl: opts.fetchImpl,
          })
        : await sendSmsToLead({
            leadId: lead.id,
            body: messageBody,
            purpose: currentStep.purpose,
            author: `sequence:${seq.name}`,
            dryRun: opts.dryRun,
            sb,
            fetchImpl: opts.fetchImpl,
          });

    if (!sendResult.ok) {
      if (sendResult.code === "opted_out") {
        await haltLeadEnrollments(lead.id, "Lead opted out", sb);
        summary.halted++;
        continue;
      }
      if (sendResult.code === "frequency_cap") {
        const deferredAt = nextAllowedAccraTime(new Date(now.getTime() + DAY_MS));
        await sb
          .from("sequence_enrollments")
          .update({ next_run_at: deferredAt.toISOString() })
          .eq("id", enrollment.id);
        summary.deferred++;
        continue;
      }
      if (sendResult.code === "marketing_consent_required" || sendResult.code === "missing_phone" || sendResult.code === "missing_email") {
        // Skip this step cleanly and advance to next step
        summary.skipped++;
      } else {
        summary.failed++;
        continue;
      }
    } else {
      summary.sent++;
    }

    // Advance to the next step strictly once in order
    const nextStep = steps.find((s) => s.step_order > currentStep.step_order);
    if (!nextStep) {
      await sb
        .from("sequence_enrollments")
        .update({
          step: currentStep.step_order + 1,
          last_run_at: nowIso,
          next_run_at: null,
          status: "completed",
        })
        .eq("id", enrollment.id);
      summary.completed++;
    } else {
      const enrolledMs = new Date(enrollment.enrolled_at).getTime();
      const targetMs = enrolledMs + nextStep.day_offset * DAY_MS;
      const minNextMs = now.getTime() + Math.max(1, nextStep.day_offset - currentStep.day_offset) * DAY_MS;
      const nextRun = nextAllowedAccraTime(new Date(Math.max(targetMs, minNextMs)));
      await sb
        .from("sequence_enrollments")
        .update({
          step: nextStep.step_order,
          last_run_at: nowIso,
          next_run_at: nextRun.toISOString(),
        })
        .eq("id", enrollment.id);
    }
  }

  logger.info("sequence.batch_processed", summary);
  return summary;
}
