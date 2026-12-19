"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { z } from "zod";
import {
  canWritePlatform,
  requireStaff,
  supabaseServer,
  type StaffRole,
} from "@/lib/supabase/server";
import { canManageBots } from "@/lib/supabase/roles";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { DEV_SESSION_COOKIE, getDevLoginCredentials, isDevDemoMode } from "@/lib/dev-demo";
import { deleteLeadCompletely, exportLeadBundle, normaliseEmail, normalisePhone, scoreLead, upsertLead } from "@/lib/leads";
import {
  computeScoreFromRubric,
  evaluateQualificationGate,
  normalizeDecisionMakerStatus,
  normalizeQualification,
  normalizeResearchProfile,
  sanitizeWebsiteUrl,
  type QualificationData,
  type ResearchProfile,
} from "@/lib/lead-profile";
import { draftFollowUp, draftProFormaCoverNote, pipelineBriefing } from "@/lib/gemini";
import { STAGES } from "@/lib/format";
import { sanitizeSingleLine, sanitizeText } from "@/lib/sanitize";
import { parseCsv } from "@/lib/csv";
import { checkOutboundAllowed, type OutboundPurpose } from "@/lib/compliance";
import { recordAudit } from "@/lib/audit";
import { MAX_SMS_BODY_LENGTH, sendSmsToLead } from "@/lib/sms";
import { sendEmailToLead } from "@/lib/email";
import { MAX_WHATSAPP_BODY_LENGTH, sendWhatsAppToLead } from "@/lib/whatsapp";
import { enrollLeadInSequence, haltLeadEnrollments, nextAllowedAccraTime } from "@/lib/sequences";
import { DELIVERY_METHODS, formatGhsPesewas, type DeliveryMethod } from "@/lib/catalogue";
import { calculateQuoteTotals, createAndSendProForma, type QuoteCalculationInput } from "@/lib/quotes";
import {
  canAccessLead,
  createNotification,
  listActiveStaff,
  resolveMentionedStaff,
} from "@/lib/team";
import {
  chatGenerateLeadPrompts,
  DiscoveredLeadSchema,
  generateLeadPrompts,
  runLeadDiscovery,
  type DiscoveredLead,
  type PromptChatMessage,
} from "@/lib/lead-engine";
import {
  approveDraft,
  bulkApproveDrafts,
  createDraft,
  rejectDraft,
  type DraftChannel,
  type DraftEntityType,
} from "@/modules/approvals/service";
import { addToSuppressionList } from "@/modules/compliance/suppression";
import { KNOWLEDGE_TYPES, checkNeverSayViolations, listLatestKnowledgeEntries, upsertKnowledgeEntry, type KnowledgeType } from "@/modules/knowledge/service";
import { resolveClaudeModel, type ClaudeModelTier } from "@/modules/ai/claude";
import { runLeadResearcherBot, runOutreachDrafterBot, runContentWriterBot, runAnalystBot } from "@/modules/bots/runner";
import { dispatchApprovedDraft, sendApprovedDraftsQueue } from "@/modules/messaging/adapter";
import {
  extractDomainFromEmailOrHost,
  scoreMessageSpam,
  validateOutreachSenderEmail,
  type OutreachMailboxStatus,
} from "@/modules/outreach/deliverability";
import {
  REPLY_CLASSIFICATIONS,
  correctReplyClassification,
  type ReplyClassification,
} from "@/modules/outreach/replies";
import {
  createContentDraft,
  generateTrendMonitorBrief,
  ingestSocialInboxItem,
  publishApprovedContentItem,
  repurposeUpdateToPlatforms,
  type ContentPlatform,
  type SocialInboxPlatform,
} from "@/modules/content/service";
import {
  evaluateCampaignAbWinner,
  executeApprovedCampaign,
  upsertCampaignWithApprovalDraft,
  upsertSegment,
  type BehaviourTriggerEvent,
  type EmailBlock,
  type SegmentRules,
} from "@/modules/campaigns/service";
import { upsertLandingPage } from "@/modules/landing/service";
import {
  executeWorkflow,
  retryDueWorkflowRuns,
  setWorkflowStatus,
  upsertWorkflow,
  type WorkflowDefinition,
  type WorkflowTrigger,
} from "@/modules/workflows/engine";
import {
  bookMeeting,
  createPaystackPaymentLink,
  prepareProposalForSigning,
  processMeetingReminders,
  type CalendarProvider,
} from "@/modules/conversion/service";
import {
  createApiKey,
  revokeApiKey,
  upsertWorkspace,
} from "@/modules/platform/service";
import type { SupportedLocale } from "@/modules/i18n/multilingual";

const UuidSchema = z.string().uuid();
const StageSchema = z.enum(STAGES);
const ChannelSchema = z.enum(["whatsapp", "sms", "email"]);
const PurposeSchema = z.enum(["transactional", "marketing"]).default("transactional");
const SourceSchema = z
  .enum(["manual", "expo", "qr_refill", "website_form", "bulk_quote", "newsletter", "lead_magnet", "contact"])
  .default("manual");
const IsoDateSchema = z.string().datetime({ offset: true }).nullable();
const MAX_CSV_BYTES = 512_000;

async function staff(requiredRole?: StaffRole) {
  const user = await requireStaff(requiredRole);
  if (!user) throw new Error(requiredRole === "admin" ? "Admin access required" : "Not authorised");
  return user;
}

async function assertLeadAccess(user: { role: StaffRole; email: string }, leadId: string) {
  if (user.role === "admin") return;
  const { data: lead } = await supabaseAdmin()
    .from("leads")
    .select("assigned_to")
    .eq("id", leadId)
    .maybeSingle();
  if (!lead || !canAccessLead(user, lead)) {
    throw new Error("You can only access leads assigned to you or unassigned leads.");
  }
}

// ------------------------------------------------------------ auth
export async function signIn(formData: FormData) {
  const email = String(formData.get("email") || "").trim().slice(0, 254);
  const password = String(formData.get("password") || "").slice(0, 256);
  if (!email || !password) redirect("/login?error=1");

  if (isDevDemoMode()) {
    const expected = getDevLoginCredentials();
    if (email.toLowerCase() !== expected.email.toLowerCase() || password !== expected.password) {
      redirect("/login?error=1");
    }
    const cookieStore = await cookies();
    cookieStore.set(DEV_SESSION_COOKIE, "1", {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 12,
    });
    await recordAudit({
      actorEmail: expected.email,
      actorRole: "admin",
      action: "sign_in",
      entityType: "session",
      entityId: "00000000-0000-4000-8000-0000000000ad",
      summary: "Local dev preview session signed in",
    });
    redirect("/");
  }

  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    redirect("/login?error=config");
  }

  const sb = await supabaseServer();
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) redirect("/login?error=1");

  const authorised = await requireStaff();
  if (!authorised) {
    await sb.auth.signOut();
    redirect("/login?error=unauthorized");
  }
  await recordAudit({
    actorEmail: authorised.email,
    actorRole: authorised.role,
    action: "sign_in",
    entityType: "session",
    entityId: authorised.id,
    summary: "Staff user signed in",
  });
  redirect("/");
}

export async function signOut() {
  const current = await requireStaff().catch(() => null);
  if (isDevDemoMode()) {
    const cookieStore = await cookies();
    cookieStore.delete(DEV_SESSION_COOKIE);
    if (current) {
      await recordAudit({
        actorEmail: current.email,
        actorRole: current.role,
        action: "sign_out",
        entityType: "session",
        entityId: current.id,
        summary: "Local dev preview session signed out",
      });
    }
    redirect("/login");
  }

  const sb = await supabaseServer();
  await sb.auth.signOut();
  if (current) {
    await recordAudit({
      actorEmail: current.email,
      actorRole: current.role,
      action: "sign_out",
      entityType: "session",
      entityId: current.id,
      summary: "Staff user signed out",
    });
  }
  redirect("/login");
}

// ------------------------------------------------------------ leads
export async function createLead(formData: FormData) {
  const user = await staff();
  const rawSource = String(formData.get("source") || "manual");
  const source = SourceSchema.safeParse(rawSource).success ? rawSource : "manual";

  const { lead, isNew } = await upsertLead({
    name: sanitizeSingleLine(String(formData.get("name") || ""), 200),
    company: sanitizeSingleLine(String(formData.get("company") || ""), 200),
    phone: String(formData.get("phone") || "").slice(0, 40),
    email: String(formData.get("email") || "").slice(0, 200),
    location: sanitizeSingleLine(String(formData.get("location") || ""), 200),
    interest: sanitizeText(String(formData.get("interest") || ""), 1000),
    message: sanitizeText(String(formData.get("message") || ""), 3000),
    source,
    consent_status: "unknown",
    consent_source: `manual:${source}`,
  });
  await supabaseAdmin().from("lead_activities").insert({
    lead_id: lead.id,
    kind: "note",
    body: "Lead added manually",
    author: user.email,
  });
  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "create_lead",
    entityType: "lead",
    entityId: String(lead.id),
    summary: isNew ? `Created manual lead (source: ${source})` : `Merged manual lead entry (source: ${source})`,
    meta: { source, isNew },
  });
  revalidatePath("/", "layout");
  redirect(`/leads/${lead.id}`);
}

export async function moveStage(id: string, stage: string, lostReason?: string) {
  const user = await staff();
  const leadId = UuidSchema.parse(id);
  await assertLeadAccess(user, leadId);
  const nextStage = StageSchema.parse(stage);
  const cleanReason = lostReason ? sanitizeSingleLine(lostReason, 500) : null;

  const sb = supabaseAdmin();
  if (nextStage === "qualified") {
    const { data: currentLead } = await sb
      .from("leads")
      .select("qualification,score,next_followup_at")
      .eq("id", leadId)
      .maybeSingle();
    const qual = normalizeQualification(
      currentLead?.qualification,
      currentLead?.score,
      currentLead?.next_followup_at ? String(currentLead.next_followup_at) : null
    );
    const gate = evaluateQualificationGate(qual);
    if (!gate.canQualify) {
      throw new Error(
        `Cannot move to Qualified: complete all 6 checklist items and schedule a next action (missing: ${gate.missing.join(", ")}).`
      );
    }
  }

  const patch: Record<string, unknown> = { stage: nextStage };
  if (nextStage === "lost") patch.lost_reason = cleanReason;
  if (nextStage === "contacted") patch.last_contacted_at = new Date().toISOString();
  if (nextStage === "won" || nextStage === "lost") patch.next_followup_at = null;
  const { error } = await sb.from("leads").update(patch).eq("id", leadId);
  if (error) throw new Error("Failed to update stage");
  await sb.from("lead_activities").insert({
    lead_id: leadId,
    kind: "stage_change",
    body: `Moved to ${nextStage}${cleanReason ? ` (${cleanReason})` : ""}`,
    author: user.email,
  });
  if (nextStage === "won" || nextStage === "lost") {
    await haltLeadEnrollments(leadId, `Lead marked ${nextStage}`).catch(() => {});
  }
  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "stage_change",
    entityType: "lead",
    entityId: leadId,
    summary: `Changed stage to ${nextStage}${cleanReason ? ` (${cleanReason})` : ""}`,
    meta: { stage: nextStage, has_lost_reason: Boolean(cleanReason) },
  });
  revalidatePath("/", "layout");
}

export async function addNote(id: string, body: string) {
  const user = await staff();
  const leadId = UuidSchema.parse(id);
  await assertLeadAccess(user, leadId);
  const cleanBody = sanitizeText(body, 2000);
  if (!cleanBody) return;
  const sb = supabaseAdmin();
  const staffList = await listActiveStaff(sb);
  const mentioned = resolveMentionedStaff(cleanBody, staffList).filter(
    (m) => m.email.toLowerCase() !== user.email.toLowerCase()
  );

  const { error } = await sb.from("lead_activities").insert({
    lead_id: leadId,
    kind: "note",
    body: cleanBody,
    meta: mentioned.length > 0 ? { mentions: mentioned.map((m) => m.email) } : {},
    author: user.email,
  });
  if (error) throw new Error("Failed to save note");

  if (mentioned.length > 0) {
    const { data: lead } = await sb.from("leads").select("name,company").eq("id", leadId).maybeSingle();
    const leadLabel = sanitizeSingleLine(lead?.name || lead?.company || "a lead", 120);
    for (const m of mentioned) {
      await createNotification(
        {
          recipientEmail: m.email,
          kind: "mention",
          title: `${user.email} mentioned you on ${leadLabel}`,
          body: cleanBody.slice(0, 400),
          leadId,
          meta: { mentioned_by: user.email },
        },
        sb
      );
    }
  }

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "add_note",
    entityType: "lead",
    entityId: leadId,
    summary: `Added note (${cleanBody.length} chars${mentioned.length ? `, ${mentioned.length} @mention(s)` : ""})`,
    meta: { length: cleanBody.length, mentions_count: mentioned.length },
  });
  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/notifications");
}

export async function setFollowup(id: string, whenIso: string | null) {
  const user = await staff();
  const leadId = UuidSchema.parse(id);
  await assertLeadAccess(user, leadId);
  const validatedWhen = IsoDateSchema.parse(whenIso);
  const sb = supabaseAdmin();
  const { data: lead } = await sb.from("leads").select("opted_out").eq("id", leadId).maybeSingle();
  if (lead?.opted_out && validatedWhen !== null) {
    throw new Error("Cannot schedule outbound follow-up for an opted-out lead");
  }
  const { error } = await sb.from("leads").update({ next_followup_at: validatedWhen }).eq("id", leadId);
  if (error) throw new Error("Failed to update follow-up");
  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "set_followup",
    entityType: "lead",
    entityId: leadId,
    summary: validatedWhen ? `Scheduled follow-up for ${validatedWhen}` : "Cleared follow-up reminder",
    meta: { next_followup_at: validatedWhen },
  });
  revalidatePath("/", "layout");
}

export async function logContact(id: string, channel: string, purpose: OutboundPurpose = "transactional") {
  const user = await staff();
  const leadId = UuidSchema.parse(id);
  await assertLeadAccess(user, leadId);
  const validatedChannel = ChannelSchema.parse(channel);
  const validatedPurpose = PurposeSchema.parse(purpose);
  const sb = supabaseAdmin();
  const { data: lead } = await sb
    .from("leads")
    .select("stage,opted_out,marketing_consent,consent_status")
    .eq("id", leadId)
    .single();

  const allowed = checkOutboundAllowed(lead, validatedPurpose);
  if (!allowed.allowed) {
    throw new Error(allowed.reason);
  }

  const patch: Record<string, unknown> = {
    last_contacted_at: new Date().toISOString(),
    next_followup_at: new Date(Date.now() + 3 * 86400_000).toISOString(),
  };
  if (lead?.stage === "new") patch.stage = "contacted";
  const { error } = await sb.from("leads").update(patch).eq("id", leadId);
  if (error) throw new Error("Failed to log contact");
  await sb.from("lead_activities").insert({
    lead_id: leadId,
    kind: "message_sent",
    body: `Contacted via ${validatedChannel} (${validatedPurpose}). Follow-up scheduled in 3 days.`,
    author: user.email,
  });
  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "log_contact",
    entityType: "lead",
    entityId: leadId,
    summary: `Logged outbound ${validatedChannel} contact (${validatedPurpose})`,
    meta: { channel: validatedChannel, purpose: validatedPurpose },
  });
  revalidatePath("/", "layout");
}

export async function rescore(id: string) {
  const user = await staff();
  const parsed = UuidSchema.safeParse(id);
  if (!parsed.success) return { error: "Invalid lead id" };
  try {
    const updated = await scoreLead(parsed.data);
    await recordAudit({
      actorEmail: user.email,
      actorRole: user.role,
      action: "rescore",
      entityType: "lead",
      entityId: parsed.data,
      summary: `Re-scored lead with AI (score: ${updated?.score ?? 0}, track: ${updated?.track ?? "unknown"})`,
      meta: { score: updated?.score ?? 0, track: updated?.track ?? "unknown" },
    });
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "Scoring failed" };
  }
  revalidatePath("/", "layout");
  return { ok: true };
}

/** Act 843 "Delete my data": removes bot conversations, timeline activities, and lead record. */
export async function deleteLead(id: string) {
  const user = await staff("admin");
  const leadId = UuidSchema.parse(id);
  await deleteLeadCompletely(leadId);
  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "delete_lead",
    entityType: "lead",
    entityId: leadId,
    summary: "Permanently deleted lead, activities, and HoneyBot conversations (Act 843 erasure)",
  });
  revalidatePath("/", "layout");
  redirect("/leads");
}

/** Act 843 "Export my data": admin-only (agents cannot export or delete). */
export async function exportLeadData(id: string) {
  const user = await staff("admin");
  const parsed = UuidSchema.safeParse(id);
  if (!parsed.success) return { error: "Invalid lead id" };

  const bundle = await exportLeadBundle(parsed.data);
  if (!bundle) return { error: "Lead not found" };

  await supabaseAdmin().from("lead_activities").insert({
    lead_id: parsed.data,
    kind: "data_export",
    body: "Data subject export (JSON) generated under Act 843.",
    author: user.email,
  });
  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "export_lead",
    entityType: "lead",
    entityId: parsed.data,
    summary: `Exported lead DSAR bundle (${bundle.activities.length} activities, ${bundle.bot_conversations.length} conversations)`,
    meta: {
      activities_count: bundle.activities.length,
      conversations_count: bundle.bot_conversations.length,
    },
  });
  revalidatePath(`/leads/${parsed.data}`);
  return { ok: true, data: bundle };
}

export async function setOptOut(id: string, optedOut: boolean, reason?: string) {
  const user = await staff();
  const leadId = UuidSchema.parse(id);
  const cleanReason = reason ? sanitizeSingleLine(reason, 300) : optedOut ? "Marked opted out by staff" : null;
  const nowIso = new Date().toISOString();
  const sb = supabaseAdmin();

  const patch: Record<string, unknown> = optedOut
    ? {
        opted_out: true,
        opted_out_at: nowIso,
        opted_out_reason: cleanReason,
        marketing_consent: false,
        consent_status: "declined",
        next_followup_at: null,
      }
    : {
        opted_out: false,
        opted_out_at: null,
        opted_out_reason: null,
      };

  const { error } = await sb.from("leads").update(patch).eq("id", leadId);
  if (error) throw new Error("Failed to update opt-out status");
  await sb.from("lead_activities").insert({
    lead_id: leadId,
    kind: optedOut ? "opt_out" : "opt_in",
    body: optedOut
      ? `Opted out & globally suppressed (${cleanReason}).`
      : "Opt-out suppression lifted by staff (marketing consent remains unconfirmed until explicitly granted).",
    author: user.email,
  });
  if (optedOut) {
    await haltLeadEnrollments(leadId, cleanReason || "Lead opted out").catch(() => {});
    const { data: leadRow } = await sb.from("leads").select("phone,email").eq("id", leadId).maybeSingle();
    if (leadRow?.phone) {
      await addToSuppressionList({ address: String(leadRow.phone), reason: "unsubscribed", source: "dashboard", addedBy: user.email, sb }).catch(() => {});
    }
    if (leadRow?.email) {
      await addToSuppressionList({ address: String(leadRow.email), reason: "unsubscribed", source: "dashboard", addedBy: user.email, sb }).catch(() => {});
    }
  }
  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "set_opt_out",
    entityType: "lead",
    entityId: leadId,
    summary: optedOut ? `Enabled opt-out suppression (${cleanReason})` : "Lifted opt-out suppression",
    meta: { opted_out: optedOut },
  });
  revalidatePath("/", "layout");
}

export async function updateMarketingConsent(id: string, granted: boolean) {
  const user = await staff();
  const leadId = UuidSchema.parse(id);
  const sb = supabaseAdmin();
  const { data: lead } = await sb.from("leads").select("opted_out,tags").eq("id", leadId).single();
  if (!lead) return { error: "Lead not found" };
  if (lead.opted_out && granted) {
    return { error: "Lead is opted out. Lift suppression only after documented re-consent." };
  }

  const nextTags = Array.isArray(lead.tags)
    ? lead.tags.filter((t: string) => t !== "consent-unconfirmed")
    : [];

  const { error } = await sb
    .from("leads")
    .update({
      marketing_consent: granted,
      consent_status: granted ? "granted" : "declined",
      consent_source: "staff_confirmation",
      consent_at: new Date().toISOString(),
      tags: nextTags,
    })
    .eq("id", leadId);
  if (error) return { error: "Failed to update consent" };

  await sb.from("lead_activities").insert({
    lead_id: leadId,
    kind: "consent_update",
    body: granted
      ? "Marketing consent confirmed by staff."
      : "Marketing consent marked declined (transactional/1:1 only).",
    author: user.email,
  });
  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "update_consent",
    entityType: "lead",
    entityId: leadId,
    summary: granted ? "Confirmed marketing consent" : "Marked marketing consent declined",
    meta: { marketing_consent: granted },
  });
  revalidatePath("/", "layout");
  return { ok: true };
}

// ------------------------------------------------------------ AI helpers
export async function draftMessage(
  id: string,
  channel: "whatsapp" | "sms" | "email",
  goal: string,
  purpose: OutboundPurpose = "transactional"
) {
  const user = await staff();
  const parsedId = UuidSchema.safeParse(id);
  const parsedChannel = ChannelSchema.safeParse(channel);
  const parsedPurpose = PurposeSchema.safeParse(purpose);
  if (!parsedId.success || !parsedChannel.success || !parsedPurpose.success) return { error: "Invalid input" };
  const cleanGoal = sanitizeSingleLine(goal, 300);

  const sb = supabaseAdmin();
  const { data: lead } = await sb.from("leads").select("*").eq("id", parsedId.data).single();
  if (!lead) return { error: "Lead not found" };

  const suppression = checkOutboundAllowed(lead, parsedPurpose.data);
  if (!suppression.allowed) {
    return { error: suppression.reason };
  }

  const { data: acts } = await sb
    .from("lead_activities")
    .select("kind,body,created_at")
    .eq("lead_id", parsedId.data)
    .order("created_at", { ascending: false })
    .limit(8);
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
      channel: parsedChannel.data,
      goal: cleanGoal || undefined,
      history: (acts || []).map((a) => `${a.kind}: ${a.body}`).join("\n"),
      purpose: parsedPurpose.data,
    });
    await sb.from("lead_activities").insert({
      lead_id: parsedId.data,
      kind: "message_drafted",
      body: `AI drafted ${parsedChannel.data} message (${parsedPurpose.data})`,
      author: user.email,
    });
    await recordAudit({
      actorEmail: user.email,
      actorRole: user.role,
      action: "draft_message",
      entityType: "lead",
      entityId: parsedId.data,
      summary: `Drafted ${parsedChannel.data} follow-up (${parsedPurpose.data})`,
      meta: { channel: parsedChannel.data, purpose: parsedPurpose.data },
    });
    return {
      ok: true,
      subject: draft.subject ? sanitizeSingleLine(draft.subject, 200) : undefined,
      body: sanitizeText(draft.body, 2000),
    };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "Failed to draft message" };
  }
}

export async function sendSmsDraft(
  id: string,
  body: string,
  purpose: OutboundPurpose = "transactional"
) {
  const user = await staff();
  const parsedId = UuidSchema.safeParse(id);
  const parsedPurpose = PurposeSchema.safeParse(purpose);
  if (!parsedId.success || !parsedPurpose.success) return { error: "Invalid input" };
  const cleanBody = sanitizeText(body, MAX_SMS_BODY_LENGTH);
  if (!cleanBody) return { error: "SMS body cannot be empty" };

  const res = await sendSmsToLead({
    leadId: parsedId.data,
    body: cleanBody,
    purpose: parsedPurpose.data,
    author: user.email,
  });

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "send_sms",
    entityType: "lead",
    entityId: parsedId.data,
    summary: res.ok
      ? `${res.dryRun ? "[DRY RUN] " : ""}Sent SMS (${parsedPurpose.data}, status: ${res.status})`
      : `SMS blocked/failed (${parsedPurpose.data}): ${res.error}`,
    meta: {
      ok: res.ok,
      purpose: parsedPurpose.data,
      status: res.ok ? res.status : res.code || "failed",
      dry_run: res.ok ? res.dryRun : false,
    },
  });

  revalidatePath("/", "layout");
  if (!res.ok) return { error: res.error };
  return {
    ok: true,
    dryRun: res.dryRun,
    status: res.status,
    messageId: res.messageId,
    providerId: res.providerId,
  };
}

export async function sendEmailDraft(
  id: string,
  subject: string,
  body: string,
  purpose: OutboundPurpose = "transactional"
) {
  const user = await staff();
  const parsedId = UuidSchema.safeParse(id);
  const parsedPurpose = PurposeSchema.safeParse(purpose);
  if (!parsedId.success || !parsedPurpose.success) return { error: "Invalid input" };
  const cleanSubject = sanitizeSingleLine(subject, 200) || "Following up from The Honey Palace Africa";
  const cleanBody = sanitizeText(body, 3000);
  if (!cleanBody) return { error: "Email body cannot be empty" };

  const res = await sendEmailToLead({
    leadId: parsedId.data,
    subject: cleanSubject,
    body: cleanBody,
    purpose: parsedPurpose.data,
    author: user.email,
  });

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "send_email",
    entityType: "lead",
    entityId: parsedId.data,
    summary: res.ok
      ? `${res.dryRun ? "[DRY RUN] " : ""}Sent email from ${res.from} (${parsedPurpose.data}, status: ${res.status})`
      : `Email blocked/failed (${parsedPurpose.data}): ${res.error}`,
    meta: {
      ok: res.ok,
      purpose: parsedPurpose.data,
      from: res.ok ? res.from : null,
      status: res.ok ? res.status : res.code || "failed",
      dry_run: res.ok ? res.dryRun : false,
    },
  });

  revalidatePath("/", "layout");
  if (!res.ok) return { error: res.error };
  return {
    ok: true,
    dryRun: res.dryRun,
    status: res.status,
    from: res.from,
    messageId: res.messageId,
    providerId: res.providerId,
  };
}

export async function sendWhatsAppReply(
  id: string,
  body: string,
  purpose: OutboundPurpose = "transactional",
  templateName?: string | null
) {
  const user = await staff();
  const parsedId = UuidSchema.safeParse(id);
  const parsedPurpose = PurposeSchema.safeParse(purpose);
  if (!parsedId.success || !parsedPurpose.success) return { error: "Invalid input" };
  const cleanBody = sanitizeText(body, MAX_WHATSAPP_BODY_LENGTH);
  if (!cleanBody) return { error: "WhatsApp message body cannot be empty" };

  let cleanTemplate: string | null = null;
  if (templateName && templateName.trim()) {
    const trimmed = templateName.trim();
    if (!/^[a-zA-Z0-9_]{1,128}$/.test(trimmed)) {
      return { error: "Template name must contain only letters, numbers, and underscores." };
    }
    cleanTemplate = trimmed;
  }

  const res = await sendWhatsAppToLead({
    leadId: parsedId.data,
    body: cleanBody,
    purpose: parsedPurpose.data,
    templateName: cleanTemplate,
    author: user.email,
  });

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "send_whatsapp",
    entityType: "lead",
    entityId: parsedId.data,
    summary: res.ok
      ? `${res.dryRun ? "[DRY RUN] " : ""}Sent WhatsApp ${res.usedTemplate ? `template (${res.templateName})` : "reply"} (${parsedPurpose.data}, status: ${res.status})`
      : `WhatsApp blocked/failed (${parsedPurpose.data}): ${res.error}`,
    meta: {
      ok: res.ok,
      purpose: parsedPurpose.data,
      status: res.ok ? res.status : res.code || "failed",
      used_template: res.ok ? res.usedTemplate : false,
      template_name: res.ok ? res.templateName : cleanTemplate,
      dry_run: res.ok ? res.dryRun : false,
    },
  });

  revalidatePath("/", "layout");
  revalidatePath("/inbox");
  if (!res.ok) return { error: res.error };
  return {
    ok: true,
    dryRun: res.dryRun,
    usedTemplate: res.usedTemplate,
    templateName: res.templateName,
    status: res.status,
    messageId: res.messageId,
    providerId: res.providerId,
  };
}

export async function markLeadInboxRead(id: string) {
  const user = await staff();
  const parsedId = UuidSchema.safeParse(id);
  if (!parsedId.success) return { error: "Invalid lead id" };

  const nowIso = new Date().toISOString();
  const sb = supabaseAdmin();

  await sb
    .from("messages")
    .update({ read_at: nowIso })
    .eq("lead_id", parsedId.data)
    .eq("direction", "inbound")
    .is("read_at", null);

  const { error } = await sb
    .from("leads")
    .update({ unread_inbound_count: 0 })
    .eq("id", parsedId.data);

  if (error) return { error: "Failed to mark inbox messages as read" };

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "mark_inbox_read",
    entityType: "lead",
    entityId: parsedId.data,
    summary: "Marked inbound WhatsApp messages as read",
  });

  revalidatePath("/inbox");
  revalidatePath(`/leads/${parsedId.data}`);
  return { ok: true };
}

export async function getBriefing() {
  const user = await staff();
  const sb = supabaseAdmin();
  const { data: leads } = await sb
    .from("leads")
    .select("name,company,track,stage,temperature,score,est_value_ghs,ai_next_action,next_followup_at")
    .not("stage", "in", "(won,lost)")
    .eq("opted_out", false)
    .order("score", { ascending: false })
    .limit(15);
  const { data: all } = await sb.from("leads").select("stage,track,temperature,opted_out");
  const stats: Record<string, number> = {};
  (all || []).forEach((l) => {
    stats[`stage:${l.stage}`] = (stats[`stage:${l.stage}`] || 0) + 1;
    stats[`track:${l.track}`] = (stats[`track:${l.track}`] || 0) + 1;
    stats[`temp:${l.temperature}`] = (stats[`temp:${l.temperature}`] || 0) + 1;
    if (l.opted_out) stats.opted_out = (stats.opted_out || 0) + 1;
  });
  try {
    const text = sanitizeText(await pipelineBriefing(stats, leads), 3000);
    await recordAudit({
      actorEmail: user.email,
      actorRole: user.role,
      action: "get_briefing",
      entityType: "pipeline",
      summary: `Generated AI daily briefing (${(all || []).length} leads analysed)`,
      meta: { total_leads: (all || []).length },
    });
    return { text };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "Briefing failed" };
  }
}

// ------------------------------------------------------------ CSV import
/** Import contacts (e.g. your 358 CRM contacts). Header row needed: name, phone, email, company, location, interest, tags */
export async function importCsv(csv: string, scoreWithAi: boolean) {
  const user = await staff("admin");
  if (typeof csv !== "string" || Buffer.byteLength(csv, "utf8") > MAX_CSV_BYTES) {
    return { error: "CSV payload is too large (max 500 KB)." };
  }
  const rows = parseCsv(csv);
  if (rows.length < 2) return { error: "CSV needs a header row and at least one contact." };
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const idx = (n: string) => header.indexOf(n);
  const col = (r: string[], n: string) => (idx(n) >= 0 ? r[idx(n)]?.trim() : undefined);

  let created = 0, merged = 0, failed = 0;
  const body = rows.slice(1, 1001);
  for (const r of body) {
    try {
      const tags = (col(r, "tags") || "")
        .split(/[;|]/)
        .map((t) => sanitizeSingleLine(t, 60))
        .filter(Boolean)
        .slice(0, 15);
      const { isNew } = await upsertLead(
        {
          name: col(r, "name"),
          phone: col(r, "phone"),
          email: col(r, "email"),
          company: col(r, "company"),
          location: col(r, "location"),
          interest: col(r, "interest"),
          source: "import",
          tags: ["imported", "consent-unconfirmed", ...tags],
          marketing_consent: null,
          consent_status: "unknown",
          consent_source: "legacy_import",
          consent_at: null,
        },
        { score: Boolean(scoreWithAi) && body.length <= 60 }
      );
      isNew ? created++ : merged++;
    } catch {
      failed++;
    }
  }
  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "import_csv",
    entityType: "import",
    summary: `Imported CSV: ${created} created, ${merged} merged, ${failed} skipped`,
    meta: { created, merged, failed, total_rows: body.length, score_with_ai: Boolean(scoreWithAi) },
  });
  revalidatePath("/", "layout");
  return {
    ok: true,
    created,
    merged,
    failed,
    note:
      scoreWithAi && body.length > 60
        ? "AI scoring skipped for large imports — use 'Score unscored leads' on the dashboard."
        : undefined,
  };
}

/** Batch-score leads that have never been scored (max 25 per click to stay in time limits). */
export async function scoreUnscored() {
  const user = await staff();
  const sb = supabaseAdmin();
  const { data } = await sb.from("leads").select("id").is("ai_scored_at", null).eq("opted_out", false).limit(25);
  let done = 0;
  for (const l of data || []) {
    try { await scoreLead(l.id); done++; } catch { /* continue */ }
  }
  const remaining = Math.max(0, (data?.length || 0) - done);
  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "score_unscored",
    entityType: "pipeline",
    summary: `Batch-scored ${done} unscored lead(s) (${remaining} failed in batch)`,
    meta: { done, remaining, batch_size: data?.length || 0 },
  });
  revalidatePath("/", "layout");
  return { done, remaining };
}

// ------------------------------------------------------------ Nurture sequences
export async function toggleSequenceActive(sequenceId: string, active: boolean) {
  const user = await staff("admin");
  const seqId = UuidSchema.parse(sequenceId);
  const { error } = await supabaseAdmin().from("sequences").update({ active: Boolean(active) }).eq("id", seqId);
  if (error) return { error: "Failed to update sequence" };
  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "toggle_sequence",
    entityType: "sequence",
    entityId: seqId,
    summary: active ? "Activated nurture sequence" : "Paused nurture sequence",
    meta: { active: Boolean(active) },
  });
  revalidatePath("/sequences");
  return { ok: true };
}

export async function enrollLeadInSequenceAction(leadId: string, sequenceId: string) {
  const user = await staff("admin");
  const parsedLead = UuidSchema.safeParse(leadId);
  const parsedSeq = UuidSchema.safeParse(sequenceId);
  if (!parsedLead.success || !parsedSeq.success) return { error: "Select a valid lead and sequence." };

  const res = await enrollLeadInSequence(parsedLead.data, parsedSeq.data);
  if (!res.enrolled) return { error: res.reason || "Could not enrol lead." };

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "enroll_sequence",
    entityType: "lead",
    entityId: parsedLead.data,
    summary: "Enrolled lead in nurture sequence",
    meta: { sequence_id: parsedSeq.data, enrollment_id: res.enrollmentId },
  });
  revalidatePath("/sequences");
  revalidatePath(`/leads/${parsedLead.data}`);
  return { ok: true, enrollmentId: res.enrollmentId };
}

export async function setEnrollmentStatusAction(
  enrollmentId: string,
  status: "active" | "paused" | "stopped"
) {
  const user = await staff("admin");
  const id = UuidSchema.parse(enrollmentId);
  const nextStatus = z.enum(["active", "paused", "stopped"]).parse(status);

  const patch: Record<string, unknown> = { status: nextStatus };
  if (nextStatus === "stopped") {
    patch.next_run_at = null;
    patch.stopped_reason = "Stopped by staff";
  } else if (nextStatus === "active") {
    patch.next_run_at = nextAllowedAccraTime(new Date()).toISOString();
    patch.stopped_reason = null;
  }

  const { data: row, error } = await supabaseAdmin()
    .from("sequence_enrollments")
    .update(patch)
    .eq("id", id)
    .select("lead_id,sequence_id")
    .single();
  if (error) return { error: "Failed to update enrollment" };

  const actionName =
    nextStatus === "paused" ? "pause_sequence" : nextStatus === "active" ? "resume_sequence" : "stop_sequence";
  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: actionName,
    entityType: "lead",
    entityId: row?.lead_id ? String(row.lead_id) : id,
    summary: `Set sequence enrollment status to ${nextStatus}`,
    meta: { enrollment_id: id, sequence_id: row?.sequence_id || null, status: nextStatus },
  });
  revalidatePath("/sequences");
  return { ok: true };
}

// ------------------------------------------------------------ Pro-forma quotes
const ProFormaPayloadSchema = z.object({
  leadId: UuidSchema,
  items: z
    .array(
      z.object({
        sku: z.string().min(1).max(60),
        quantity: z.number().int().min(1).max(10_000),
        usePromoPrice: z.boolean().optional(),
      })
    )
    .min(1)
    .max(50),
  discountType: z.enum(["none", "percent", "fixed"]).default("none"),
  discountValue: z.union([z.number(), z.string()]).optional(),
  discountReason: z.string().max(300).optional().nullable(),
  deliveryMethod: z.enum(["pickup", "accra", "nationwide", "export"]).default("accra"),
  deliveryFeeGhs: z.union([z.number(), z.string()]).optional(),
  deliveryAddress: z.string().max(300).optional().nullable(),
  coverNote: z.string().max(2500).optional().nullable(),
  validDays: z.number().int().min(1).max(90).optional(),
});

export async function draftProFormaNoteAction(input: {
  leadId: string;
  items: Array<{ sku: string; quantity: number; usePromoPrice?: boolean }>;
  discountType: "none" | "percent" | "fixed";
  discountValue?: number | string;
  discountReason?: string | null;
  deliveryMethod: DeliveryMethod;
  deliveryFeeGhs?: number | string;
}) {
  const user = await staff();
  const parsed = ProFormaPayloadSchema.safeParse(input);
  if (!parsed.success) {
    return { error: "Please select valid catalogue items and quantities before drafting a cover note." };
  }

  let calculated;
  try {
    calculated = calculateQuoteTotals(parsed.data as QuoteCalculationInput);
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Invalid quote calculation" };
  }

  const sb = supabaseAdmin();
  const { data: lead } = await sb
    .from("leads")
    .select("id,name,company,track,location,interest,stage")
    .eq("id", parsed.data.leadId)
    .maybeSingle();

  if (!lead) return { error: "Lead not found." };
  if (lead.stage !== "quoted") {
    return { error: `Lead must be in stage "quoted" to create a pro-forma.` };
  }

  const deliveryInfo = DELIVERY_METHODS.find((m) => m.value === calculated.deliveryMethod);
  const deliveryLabel = deliveryInfo ? `${deliveryInfo.label} (${deliveryInfo.eta})` : calculated.deliveryMethod;

  const draft = await draftProFormaCoverNote({
    lead: {
      name: lead.name,
      company: lead.company,
      track: lead.track,
      location: lead.location,
      interest: lead.interest,
    },
    items: calculated.items.map((i) => ({
      name: i.name,
      quantity: i.quantity,
      unitPriceGhs: i.unitPriceGhs,
      lineTotalGhs: i.lineTotalGhs,
    })),
    subtotalFormatted: formatGhsPesewas(calculated.subtotalPesewas),
    discountFormatted: calculated.discountPesewas > 0 ? formatGhsPesewas(calculated.discountPesewas) : null,
    discountReason: calculated.discountReason,
    deliveryLabel,
    deliveryFeeFormatted: formatGhsPesewas(calculated.deliveryFeePesewas),
    totalFormatted: formatGhsPesewas(calculated.totalPesewas),
  });

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "draft_proforma_note",
    entityType: "lead",
    entityId: parsed.data.leadId,
    summary: `Drafted AI pro-forma cover note (${formatGhsPesewas(calculated.totalPesewas)})`,
    meta: { total_pesewas: calculated.totalPesewas, ai_unavailable: Boolean(draft.ai_unavailable) },
  });

  return {
    ok: true,
    coverNote: sanitizeText(draft.cover_note, 2500),
    aiUnavailable: Boolean(draft.ai_unavailable),
  };
}

export async function createProFormaAction(input: {
  leadId: string;
  items: Array<{ sku: string; quantity: number; usePromoPrice?: boolean }>;
  discountType: "none" | "percent" | "fixed";
  discountValue?: number | string;
  discountReason?: string | null;
  deliveryMethod: DeliveryMethod;
  deliveryFeeGhs?: number | string;
  deliveryAddress?: string | null;
  coverNote?: string | null;
  validDays?: number;
}) {
  const user = await staff();
  const parsed = ProFormaPayloadSchema.safeParse(input);
  if (!parsed.success) {
    return { error: "Please check your quote items, quantities, and discount fields." };
  }

  try {
    const res = await createAndSendProForma({
      leadId: parsed.data.leadId,
      quoteInput: {
        items: parsed.data.items,
        discountType: parsed.data.discountType,
        discountValue: parsed.data.discountValue,
        discountReason: parsed.data.discountReason,
        deliveryMethod: parsed.data.deliveryMethod,
        deliveryFeeGhs: parsed.data.deliveryFeeGhs,
      },
      deliveryAddress: parsed.data.deliveryAddress,
      coverNote: parsed.data.coverNote,
      validDays: parsed.data.validDays,
      author: user.email,
    });

    await recordAudit({
      actorEmail: user.email,
      actorRole: user.role,
      action: "create_proforma",
      entityType: "lead",
      entityId: parsed.data.leadId,
      summary: `Created pro-forma ${res.erpQuoteId || res.quoteNumber} (${formatGhsPesewas(res.calculated.totalPesewas)}, ${res.mode})`,
      meta: {
        quote_record_id: res.id,
        quote_number: res.quoteNumber,
        erp_quote_id: res.erpQuoteId,
        mode: res.mode,
        total_pesewas: res.calculated.totalPesewas,
        has_paystack: Boolean(res.paystackUrl),
      },
    });

    revalidatePath("/", "layout");
    revalidatePath(`/leads/${parsed.data.leadId}`);
    return {
      ok: true,
      id: res.id,
      quoteNumber: res.quoteNumber,
      erpQuoteId: res.erpQuoteId,
      paystackUrl: res.paystackUrl,
      mode: res.mode,
      totalPesewas: res.calculated.totalPesewas,
      printUrl: `/api/quotes/${res.id}/print`,
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Failed to create pro-forma quote" };
  }
}

// ------------------------------------------------------------ Team: assignment, tasks & notifications
export async function assignLeadAction(id: string, assigneeEmail: string | null) {
  const user = await staff();
  const leadId = UuidSchema.parse(id);
  await assertLeadAccess(user, leadId);

  const cleanAssignee = assigneeEmail ? sanitizeSingleLine(assigneeEmail, 254).toLowerCase() : null;
  if (cleanAssignee && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanAssignee)) {
    return { error: "Invalid staff email" };
  }
  // Agents may claim unassigned leads for themselves or release their own lead; admins can assign anyone
  if (user.role === "agent" && cleanAssignee && cleanAssignee !== user.email.toLowerCase()) {
    return { error: "Agents can only assign unassigned leads to themselves." };
  }

  const sb = supabaseAdmin();
  const nowIso = new Date().toISOString();
  const { data: lead, error } = await sb
    .from("leads")
    .update({
      assigned_to: cleanAssignee,
      assigned_at: cleanAssignee ? nowIso : null,
    })
    .eq("id", leadId)
    .select("name,company")
    .single();
  if (error) return { error: "Failed to update assignment" };

  await sb.from("lead_activities").insert({
    lead_id: leadId,
    kind: "lead_assigned",
    body: cleanAssignee ? `Assigned to ${cleanAssignee}` : "Lead unassigned",
    meta: { assigned_to: cleanAssignee },
    author: user.email,
  });

  if (cleanAssignee && cleanAssignee !== user.email.toLowerCase()) {
    const label = sanitizeSingleLine(lead?.name || lead?.company || "a lead", 120);
    await createNotification(
      {
        recipientEmail: cleanAssignee,
        kind: "lead_assigned",
        title: `Lead assigned to you: ${label}`,
        body: `${user.email} assigned ${label} to you.`,
        leadId,
        meta: { assigned_by: user.email },
      },
      sb
    );
  }

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "assign_lead",
    entityType: "lead",
    entityId: leadId,
    summary: cleanAssignee ? `Assigned lead to ${cleanAssignee}` : "Unassigned lead",
    meta: { assigned_to: cleanAssignee },
  });

  revalidatePath("/", "layout");
  revalidatePath("/my-leads");
  revalidatePath(`/leads/${leadId}`);
  return { ok: true };
}

export async function createLeadTask(
  leadId: string,
  title: string,
  dueAtIso?: string | null,
  assignedTo?: string | null
) {
  const user = await staff();
  const parsedLead = UuidSchema.safeParse(leadId);
  if (!parsedLead.success) return { error: "Invalid lead id" };
  await assertLeadAccess(user, parsedLead.data);

  const cleanTitle = sanitizeSingleLine(title, 240);
  if (!cleanTitle) return { error: "Task title is required" };

  let validatedDue: string | null = null;
  if (dueAtIso && dueAtIso.trim()) {
    const parsedDate = new Date(dueAtIso);
    if (!Number.isFinite(parsedDate.getTime())) return { error: "Invalid due date" };
    validatedDue = parsedDate.toISOString();
  }

  const cleanAssignee = assignedTo?.trim()
    ? sanitizeSingleLine(assignedTo, 254).toLowerCase()
    : user.email.toLowerCase();

  const sb = supabaseAdmin();
  const { data: task, error } = await sb
    .from("lead_tasks")
    .insert({
      lead_id: parsedLead.data,
      title: cleanTitle,
      due_at: validatedDue,
      assigned_to: cleanAssignee,
      created_by: user.email,
    })
    .select("id")
    .single();
  if (error || !task) return { error: "Failed to create task" };

  await sb.from("lead_activities").insert({
    lead_id: parsedLead.data,
    kind: "task_created",
    body: `Task created: ${cleanTitle}${validatedDue ? ` (due ${validatedDue.slice(0, 10)})` : ""}`,
    meta: { task_id: task.id, assigned_to: cleanAssignee, due_at: validatedDue },
    author: user.email,
  });

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "create_task",
    entityType: "lead",
    entityId: parsedLead.data,
    summary: `Created task "${cleanTitle}"`,
    meta: { task_id: task.id, due_at: validatedDue },
  });

  revalidatePath(`/leads/${parsedLead.data}`);
  revalidatePath("/my-leads");
  return { ok: true, id: String(task.id) };
}

export async function toggleLeadTask(taskId: string, completed: boolean) {
  const user = await staff();
  const parsedId = UuidSchema.safeParse(taskId);
  if (!parsedId.success) return { error: "Invalid task id" };

  const sb = supabaseAdmin();
  const { data: existing } = await sb
    .from("lead_tasks")
    .select("id,lead_id,title")
    .eq("id", parsedId.data)
    .maybeSingle();
  if (!existing) return { error: "Task not found" };
  await assertLeadAccess(user, String(existing.lead_id));

  const completedAt = completed ? new Date().toISOString() : null;
  const { error } = await sb
    .from("lead_tasks")
    .update({ completed_at: completedAt })
    .eq("id", parsedId.data);
  if (error) return { error: "Failed to update task" };

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "toggle_task",
    entityType: "lead",
    entityId: String(existing.lead_id),
    summary: `${completed ? "Completed" : "Reopened"} task "${sanitizeSingleLine(existing.title, 120)}"`,
    meta: { task_id: parsedId.data, completed },
  });

  revalidatePath(`/leads/${existing.lead_id}`);
  revalidatePath("/my-leads");
  return { ok: true };
}

export async function deleteLeadTask(taskId: string) {
  const user = await staff();
  const parsedId = UuidSchema.safeParse(taskId);
  if (!parsedId.success) return { error: "Invalid task id" };

  const sb = supabaseAdmin();
  const { data: existing } = await sb
    .from("lead_tasks")
    .select("id,lead_id,title")
    .eq("id", parsedId.data)
    .maybeSingle();
  if (!existing) return { error: "Task not found" };
  await assertLeadAccess(user, String(existing.lead_id));

  const { error } = await sb.from("lead_tasks").delete().eq("id", parsedId.data);
  if (error) return { error: "Failed to delete task" };

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "delete_task",
    entityType: "lead",
    entityId: String(existing.lead_id),
    summary: `Deleted task "${sanitizeSingleLine(existing.title, 120)}"`,
    meta: { task_id: parsedId.data },
  });

  revalidatePath(`/leads/${existing.lead_id}`);
  revalidatePath("/my-leads");
  return { ok: true };
}

export async function markNotificationReadAction(notificationId: string) {
  const user = await staff();
  const parsedId = UuidSchema.safeParse(notificationId);
  if (!parsedId.success) return { error: "Invalid notification id" };

  const sb = supabaseAdmin();
  let query = sb
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("id", parsedId.data);
  if (user.role !== "admin") {
    query = query.ilike("recipient_email", user.email);
  }
  const { error } = await query;
  if (error) return { error: "Failed to mark notification as read" };

  revalidatePath("/notifications");
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function markAllNotificationsReadAction() {
  const user = await staff();
  const sb = supabaseAdmin();
  const { error } = await sb
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .ilike("recipient_email", user.email)
    .is("read_at", null);
  if (error) return { error: "Failed to clear notifications" };

  revalidatePath("/notifications");
  revalidatePath("/", "layout");
  return { ok: true };
}

// ------------------------------------------------------------ Bulk lead actions & Saved views
const BulkLeadSchema = z.object({
  leadIds: z.array(UuidSchema).min(1).max(100),
  operation: z.enum(["assign", "tag", "move_stage", "enroll_sequence"]),
  assignee: z.string().max(254).nullable().optional(),
  tag: z.string().max(60).optional(),
  stage: StageSchema.optional(),
  sequenceId: UuidSchema.optional(),
});

export async function bulkLeadsAction(input: {
  leadIds: string[];
  operation: "assign" | "tag" | "move_stage" | "enroll_sequence";
  assignee?: string | null;
  tag?: string;
  stage?: string;
  sequenceId?: string;
}) {
  const user = await staff();
  const parsed = BulkLeadSchema.safeParse(input);
  if (!parsed.success) return { error: "Select at least one lead and a valid bulk action." };

  const { leadIds, operation } = parsed.data;
  if (operation === "enroll_sequence" && user.role !== "admin") {
    return { error: "Admin access required to enrol leads in nurture sequences." };
  }

  const sb = supabaseAdmin();
  const { data: rows } = await sb
    .from("leads")
    .select("id,assigned_to,tags,stage")
    .in("id", leadIds);

  const accessible = (rows || []).filter((r) => canAccessLead(user, r));
  if (accessible.length === 0) {
    return { error: "No accessible leads selected." };
  }

  const nowIso = new Date().toISOString();
  let updated = 0;
  let skipped = 0;

  if (operation === "assign") {
    const cleanAssignee = parsed.data.assignee ? sanitizeSingleLine(parsed.data.assignee, 254).toLowerCase() : null;
    if (cleanAssignee && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanAssignee)) {
      return { error: "Invalid staff email." };
    }
    if (user.role === "agent" && cleanAssignee && cleanAssignee !== user.email.toLowerCase()) {
      return { error: "Agents can only bulk-assign unassigned leads to themselves." };
    }
    const ids = accessible.map((r) => String(r.id));
    const { error } = await sb
      .from("leads")
      .update({ assigned_to: cleanAssignee, assigned_at: cleanAssignee ? nowIso : null })
      .in("id", ids);
    if (error) return { error: "Failed to assign selected leads." };
    updated = ids.length;
  } else if (operation === "tag") {
    const cleanTag = sanitizeSingleLine(parsed.data.tag || "", 60).toLowerCase();
    if (!cleanTag) return { error: "Enter a tag name." };
    for (const r of accessible) {
      const existingTags: string[] = Array.isArray(r.tags) ? r.tags : [];
      const nextTags = Array.from(new Set([...existingTags, cleanTag])).slice(0, 30);
      const { error } = await sb.from("leads").update({ tags: nextTags }).eq("id", r.id);
      if (error) skipped++;
      else updated++;
    }
  } else if (operation === "move_stage") {
    if (!parsed.data.stage) return { error: "Select a stage." };
    const nextStage = parsed.data.stage;
    const patch: Record<string, unknown> = { stage: nextStage };
    if (nextStage === "contacted") patch.last_contacted_at = nowIso;
    if (nextStage === "won" || nextStage === "lost") patch.next_followup_at = null;
    const ids = accessible.map((r) => String(r.id));
    const { error } = await sb.from("leads").update(patch).in("id", ids);
    if (error) return { error: "Failed to move stage." };
    if (nextStage === "won" || nextStage === "lost") {
      for (const id of ids) {
        await haltLeadEnrollments(id, `Bulk moved to ${nextStage}`).catch(() => {});
      }
    }
    updated = ids.length;
  } else if (operation === "enroll_sequence") {
    if (!parsed.data.sequenceId) return { error: "Select a sequence." };
    for (const r of accessible) {
      const res = await enrollLeadInSequence(String(r.id), parsed.data.sequenceId);
      if (res.enrolled) updated++;
      else skipped++;
    }
  }

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "bulk_leads_action",
    entityType: "lead",
    summary: `Bulk ${operation} on ${updated} lead(s)${skipped ? ` (${skipped} skipped)` : ""}`,
    meta: { operation, updated, skipped, requested: leadIds.length },
  });

  revalidatePath("/", "layout");
  revalidatePath("/leads");
  revalidatePath("/pipeline");
  revalidatePath("/my-leads");
  return { ok: true, updated, skipped };
}

const SavedViewSchema = z.object({
  name: z.string().trim().min(1).max(80),
  filters: z.object({
    q: z.string().max(100).optional(),
    track: z.string().max(40).optional(),
    stage: z.string().max(40).optional(),
    temp: z.string().max(20).optional(),
    assigned: z.string().max(120).optional(),
  }),
  shared: z.boolean().optional(),
});

export async function saveViewAction(input: {
  name: string;
  filters: { q?: string; track?: string; stage?: string; temp?: string; assigned?: string };
  shared?: boolean;
}) {
  const user = await staff();
  const parsed = SavedViewSchema.safeParse(input);
  if (!parsed.success) return { error: "Enter a view name (1-80 characters)." };

  const cleanName = sanitizeSingleLine(parsed.data.name, 80);
  const shared = user.role === "admin" ? Boolean(parsed.data.shared) : false;

  const { data, error } = await supabaseAdmin()
    .from("saved_views")
    .insert({
      owner_email: user.email.toLowerCase(),
      name: cleanName,
      filters: parsed.data.filters,
      shared,
    })
    .select("id")
    .single();
  if (error || !data) return { error: "Failed to save view." };

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "save_view",
    entityType: "saved_view",
    entityId: String(data.id),
    summary: `Saved filter view "${cleanName}"${shared ? " (shared)" : ""}`,
  });

  revalidatePath("/leads");
  return { ok: true, id: String(data.id) };
}

export async function deleteViewAction(viewId: string) {
  const user = await staff();
  const parsedId = UuidSchema.safeParse(viewId);
  if (!parsedId.success) return { error: "Invalid view id." };

  const sb = supabaseAdmin();
  let query = sb.from("saved_views").delete().eq("id", parsedId.data);
  if (user.role !== "admin") {
    query = query.ilike("owner_email", user.email);
  }
  const { error } = await query;
  if (error) return { error: "Failed to delete saved view." };

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "delete_view",
    entityType: "saved_view",
    entityId: parsedId.data,
    summary: "Deleted saved filter view",
  });

  revalidatePath("/leads");
  return { ok: true };
}

// ------------------------------------------------------------ AI Lead Engine (Prompt Studio & Scraper)
const GeneratePromptsInputSchema = z.object({
  track: z.enum(["b2c", "horeca", "manufacturer", "csr_beekeeping", "unknown"]).default("horeca"),
  location: z.string().trim().min(2).max(120).default("Accra, Ghana"),
  niche: z.string().trim().max(120).optional(),
  count: z.number().int().min(5).max(25).default(10),
  goal: z.string().trim().max(240).optional(),
});

export async function generateLeadPromptsAction(input: {
  track: "b2c" | "horeca" | "manufacturer" | "csr_beekeeping" | "unknown";
  location: string;
  niche?: string;
  count?: number;
  goal?: string;
}) {
  const user = await staff();
  const parsed = GeneratePromptsInputSchema.safeParse(input);
  if (!parsed.success) return { error: "Please provide a valid track and Ghana location." };

  const result = await generateLeadPrompts(parsed.data);

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "ai_generate_prompts",
    entityType: "lead_prompt",
    summary: `Generated ${result.prompts.length} lead prompt(s) for ${parsed.data.track} in ${parsed.data.location}`,
    meta: { track: parsed.data.track, location: parsed.data.location, mode: result.mode },
  });

  return { ok: true as const, prompts: result.prompts, mode: result.mode };
}

const SaveLeadPromptSchema = z.object({
  title: z.string().trim().min(2).max(120),
  track: z.enum(["b2c", "horeca", "manufacturer", "csr_beekeeping", "unknown"]).default("horeca"),
  location: z.string().trim().max(120).default("Accra, Ghana"),
  niche: z.string().trim().max(120).default(""),
  prompt: z.string().trim().min(10).max(1500),
  search_queries: z.array(z.string().max(200)).max(5).default([]),
  outreach_angle: z.string().max(500).optional(),
  shared: z.boolean().optional(),
});

export async function saveLeadPromptAction(input: {
  title: string;
  track: "b2c" | "horeca" | "manufacturer" | "csr_beekeeping" | "unknown";
  location: string;
  niche?: string;
  prompt: string;
  search_queries?: string[];
  outreach_angle?: string;
  shared?: boolean;
}) {
  const user = await staff();
  const parsed = SaveLeadPromptSchema.safeParse(input);
  if (!parsed.success) return { error: "Prompt title (2-120 chars) and prompt text (10-1500 chars) are required." };

  const { data, error } = await supabaseAdmin()
    .from("lead_prompts")
    .insert({
      owner_email: user.email.toLowerCase(),
      title: sanitizeSingleLine(parsed.data.title, 120),
      track: parsed.data.track,
      location: sanitizeSingleLine(parsed.data.location, 120) || "Accra, Ghana",
      niche: sanitizeSingleLine(parsed.data.niche, 120),
      prompt: sanitizeText(parsed.data.prompt, 1500),
      search_queries: parsed.data.search_queries.map((q) => sanitizeSingleLine(q, 200)).filter(Boolean),
      outreach_angle: parsed.data.outreach_angle ? sanitizeText(parsed.data.outreach_angle, 500) : null,
      shared: parsed.data.shared ?? true,
    })
    .select("id,created_at,owner_email,title,track,location,niche,prompt,search_queries,outreach_angle,shared")
    .single();

  if (error || !data) return { error: "Failed to save prompt." };

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "ai_save_prompt",
    entityType: "lead_prompt",
    entityId: String(data.id),
    summary: `Saved AI lead prompt "${parsed.data.title}"`,
  });

  revalidatePath("/discover");
  return { ok: true as const, item: data };
}

export async function deleteLeadPromptAction(promptId: string) {
  const user = await staff();
  const parsedId = UuidSchema.safeParse(promptId);
  if (!parsedId.success) return { error: "Invalid prompt id." };

  const sb = supabaseAdmin();
  let q = sb.from("lead_prompts").delete().eq("id", parsedId.data);
  if (user.role !== "admin") q = q.ilike("owner_email", user.email);
  const { error } = await q;
  if (error) return { error: "Failed to delete prompt." };

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "ai_delete_prompt",
    entityType: "lead_prompt",
    entityId: parsedId.data,
    summary: "Deleted saved AI lead prompt",
  });

  revalidatePath("/discover");
  return { ok: true as const };
}

const SendPromptChatSchema = z.object({
  sessionId: z.string().uuid().nullable().optional(),
  message: z.string().trim().min(2).max(1500),
  trackHint: z.enum(["b2c", "horeca", "manufacturer", "csr_beekeeping", "unknown"]).optional(),
  locationHint: z.string().trim().max(120).optional(),
});

export async function sendPromptChatMessageAction(input: {
  sessionId?: string | null;
  message: string;
  trackHint?: "b2c" | "horeca" | "manufacturer" | "csr_beekeeping" | "unknown";
  locationHint?: string;
}) {
  const user = await staff();
  const parsed = SendPromptChatSchema.safeParse(input);
  if (!parsed.success) return { error: "Type a message (2-1500 characters) to chat with the Prompt Studio." };

  const sb = supabaseAdmin();
  const cleanMsg = sanitizeText(parsed.data.message, 1500);
  const nowIso = new Date().toISOString();

  // Load active session history if continuing an existing chat
  let sessionId = parsed.data.sessionId || null;
  let existingMessages: PromptChatMessage[] = [];
  let sessionTitle = sanitizeSingleLine(cleanMsg, 64);

  if (sessionId) {
    let q = sb
      .from("prompt_chat_sessions")
      .select("id,owner_email,title,track,location,messages")
      .eq("id", sessionId);
    if (user.role !== "admin") q = q.ilike("owner_email", user.email);
    const { data: existing } = await q.maybeSingle();
    if (existing) {
      existingMessages = Array.isArray(existing.messages) ? (existing.messages as PromptChatMessage[]) : [];
      sessionTitle = sanitizeSingleLine(existing.title, 80) || sessionTitle;
    } else {
      sessionId = null;
    }
  }

  // Load long-term memory of saved prompts + recently generated prompts from previous chats
  const safeEmail = user.email.replace(/[,()]/g, "");
  const [savedRes, recentChatsRes] = await Promise.all([
    sb
      .from("lead_prompts")
      .select("title,track,location,prompt")
      .or(`shared.eq.true,owner_email.ilike.${safeEmail}`)
      .order("created_at", { ascending: false })
      .limit(8),
    sb
      .from("prompt_chat_sessions")
      .select("id,messages")
      .ilike("owner_email", user.email)
      .order("updated_at", { ascending: false })
      .limit(5),
  ]);

  const rememberedPrompts: Array<{ title: string; track: "b2c" | "horeca" | "manufacturer" | "csr_beekeeping" | "unknown"; location: string; prompt: string }> = [];
  const seenTitles = new Set<string>();

  for (const p of savedRes.data || []) {
    const title = sanitizeSingleLine(p.title, 120);
    if (title && !seenTitles.has(title.toLowerCase())) {
      seenTitles.add(title.toLowerCase());
      rememberedPrompts.push({
        title,
        track: (sanitizeSingleLine(p.track, 30) || "horeca") as "b2c" | "horeca" | "manufacturer" | "csr_beekeeping" | "unknown",
        location: sanitizeSingleLine(p.location, 120) || "Accra, Ghana",
        prompt: sanitizeText(p.prompt, 1500),
      });
    }
  }

  for (const ch of recentChatsRes.data || []) {
    const msgs = Array.isArray(ch.messages) ? (ch.messages as PromptChatMessage[]) : [];
    for (const m of msgs) {
      for (const p of m.prompts || []) {
        if (p.title && !seenTitles.has(p.title.toLowerCase()) && rememberedPrompts.length < 10) {
          seenTitles.add(p.title.toLowerCase());
          rememberedPrompts.push({
            title: p.title,
            track: p.track,
            location: p.location,
            prompt: p.prompt,
          });
        }
      }
    }
  }

  const aiReply = await chatGenerateLeadPrompts({
    message: cleanMsg,
    history: existingMessages,
    rememberedPrompts,
    trackHint: parsed.data.trackHint,
    locationHint: parsed.data.locationHint,
  });

  const userTurn: PromptChatMessage = {
    id: `u-${Date.now()}`,
    role: "user",
    text: cleanMsg,
    created_at: nowIso,
  };
  const assistantTurn: PromptChatMessage = {
    id: `a-${Date.now() + 1}`,
    role: "assistant",
    text: aiReply.reply,
    prompts: aiReply.prompts,
    suggested_followups: aiReply.suggested_followups,
    mode: aiReply.mode,
    created_at: new Date().toISOString(),
  };

  const nextMessages = [...existingMessages, userTurn, assistantTurn].slice(-40);

  let savedSession: Record<string, unknown> | null = null;
  if (sessionId) {
    const { data, error } = await sb
      .from("prompt_chat_sessions")
      .update({
        track: aiReply.inferredTrack,
        location: aiReply.inferredLocation,
        messages: nextMessages,
      })
      .eq("id", sessionId)
      .select("id,created_at,updated_at,owner_email,title,track,location,messages")
      .single();
    if (!error && data) savedSession = data;
  } else {
    const firstTitle = aiReply.prompts[0]?.title || sessionTitle || "New Lead Prompt Chat";
    const { data, error } = await sb
      .from("prompt_chat_sessions")
      .insert({
        owner_email: user.email.toLowerCase(),
        title: sanitizeSingleLine(firstTitle, 100),
        track: aiReply.inferredTrack,
        location: aiReply.inferredLocation,
        messages: nextMessages,
      })
      .select("id,created_at,updated_at,owner_email,title,track,location,messages")
      .single();
    if (!error && data) savedSession = data;
  }

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "ai_prompt_chat",
    entityType: "prompt_chat_session",
    entityId: savedSession?.id ? String(savedSession.id) : null,
    summary: `Prompt Studio chat turn (${aiReply.mode}): generated ${aiReply.prompts.length} prompt(s)`,
    meta: { track: aiReply.inferredTrack, location: aiReply.inferredLocation, prompts: aiReply.prompts.length },
  });

  revalidatePath("/discover");
  return {
    ok: true as const,
    session: savedSession
      ? {
          id: String(savedSession.id),
          created_at: String(savedSession.created_at),
          updated_at: String(savedSession.updated_at || savedSession.created_at),
          title: sanitizeSingleLine(savedSession.title, 100),
          track: aiReply.inferredTrack,
          location: aiReply.inferredLocation,
          messages: nextMessages,
        }
      : null,
    mode: aiReply.mode,
  };
}

export async function deletePromptChatSessionAction(sessionId: string) {
  const user = await staff();
  const parsedId = UuidSchema.safeParse(sessionId);
  if (!parsedId.success) return { error: "Invalid chat session id." };

  const sb = supabaseAdmin();
  let q = sb.from("prompt_chat_sessions").delete().eq("id", parsedId.data);
  if (user.role !== "admin") q = q.ilike("owner_email", user.email);
  const { error } = await q;
  if (error) return { error: "Failed to delete chat session." };

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "ai_delete_prompt_chat",
    entityType: "prompt_chat_session",
    entityId: parsedId.data,
    summary: "Deleted Prompt Studio chat thread",
  });

  revalidatePath("/discover");
  return { ok: true as const };
}

const RunDiscoveryInputSchema = z.object({
  prompt: z.string().trim().min(10).max(1500),
  track: z.enum(["b2c", "horeca", "manufacturer", "csr_beekeeping", "unknown"]).optional(),
  location: z.string().trim().max(120).optional(),
  targetUrls: z.array(z.string().max(400)).max(8).optional(),
  maxResults: z.number().int().min(3).max(25).default(10),
  scrapeDiscoveredUrls: z.boolean().default(true),
});

export async function runLeadDiscoveryAction(input: {
  prompt: string;
  track?: "b2c" | "horeca" | "manufacturer" | "csr_beekeeping" | "unknown";
  location?: string;
  targetUrls?: string[];
  maxResults?: number;
  scrapeDiscoveredUrls?: boolean;
}) {
  const user = await staff();
  const parsed = RunDiscoveryInputSchema.safeParse(input);
  if (!parsed.success) {
    return { error: "Enter a discovery prompt (at least 10 characters) to search & scrape leads." };
  }

  const output = await runLeadDiscovery(parsed.data);
  const sb = supabaseAdmin();

  // Check which discovered leads already exist in the CRM (by normalised phone or email)
  const phones = output.leads.map((l) => l.phone).filter((p): p is string => Boolean(p));
  const emails = output.leads.map((l) => l.email).filter((e): e is string => Boolean(e));

  const existingPhones = new Set<string>();
  const existingEmails = new Set<string>();

  if (phones.length > 0) {
    const { data: rows } = await sb.from("leads").select("phone").in("phone", phones);
    for (const r of rows || []) {
      if (r.phone) existingPhones.add(String(r.phone));
    }
  }
  if (emails.length > 0) {
    const { data: rows } = await sb.from("leads").select("email").in("email", emails);
    for (const r of rows || []) {
      if (r.email) existingEmails.add(String(r.email).toLowerCase());
    }
  }

  const enrichedLeads = output.leads.map((l) => ({
    ...l,
    in_crm: Boolean(
      (l.phone && existingPhones.has(l.phone)) ||
      (l.email && existingEmails.has(l.email.toLowerCase()))
    ),
  }));

  const { data: runRow } = await sb
    .from("discovery_runs")
    .insert({
      actor_email: user.email.toLowerCase(),
      prompt: output.prompt,
      track: output.track,
      location: output.location,
      mode: output.mode,
      target_urls: parsed.data.targetUrls || [],
      urls_scraped: output.urlsScraped,
      leads_found: enrichedLeads.length,
      leads_imported: 0,
      results: enrichedLeads,
      notes: output.notice,
    })
    .select("id,created_at")
    .single();

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "ai_discovery_run",
    entityType: "discovery_run",
    entityId: runRow?.id ? String(runRow.id) : null,
    summary: `Ran AI lead scrape (${output.mode}): ${enrichedLeads.length} lead(s) discovered`,
    meta: {
      mode: output.mode,
      track: output.track,
      location: output.location,
      urls_scraped: output.urlsScraped,
      leads_found: enrichedLeads.length,
    },
  });

  revalidatePath("/discover");
  return {
    ok: true as const,
    runId: runRow?.id ? String(runRow.id) : null,
    mode: output.mode,
    track: output.track,
    location: output.location,
    urlsAttempted: output.urlsAttempted,
    urlsScraped: output.urlsScraped,
    blockedUrls: output.blockedUrls,
    groundingSources: output.groundingSources,
    notice: output.notice,
    leads: enrichedLeads,
  };
}

export async function importDiscoveredLeadsAction(input: {
  runId?: string | null;
  leads: DiscoveredLead[];
}) {
  const user = await staff();
  const parsedLeads = z.array(DiscoveredLeadSchema).min(1).max(30).safeParse(input.leads);
  if (!parsedLeads.success) return { error: "Select at least one valid discovered lead to import." };

  const sb = supabaseAdmin();
  let created = 0;
  let merged = 0;
  let skipped = 0;
  const importedIds: string[] = [];

  for (const item of parsedLeads.data) {
    try {
      const { lead, isNew } = await upsertLead(
        {
          name: item.name || item.company,
          company: item.company,
          phone: item.phone || null,
          email: item.email || null,
          location: item.location || "Ghana",
          source: "ai_discovery",
          track: item.track,
          interest: item.interest || item.recommended_offer || null,
          message: [
            item.role_or_title ? `Role: ${item.role_or_title}` : "",
            item.fit_reason ? `AI Fit: ${item.fit_reason}` : "",
            item.recommended_offer ? `Suggested Offer: ${item.recommended_offer}` : "",
            item.source_url ? `Source URL: ${item.source_url}` : item.website ? `Website: ${item.website}` : "",
          ]
            .filter(Boolean)
            .join("\n"),
          tags: ["ai-discovered", "consent-unconfirmed", item.confidence],
          marketing_consent: null,
          consent_status: "unknown",
          consent_source: "ai_public_discovery",
          consent_text: "Publicly listed business contact discovered via AI Lead Engine (1:1 B2B outreach only until marketing consent is confirmed).",
        },
        { score: Boolean(process.env.GEMINI_API_KEY?.trim()), sb }
      );

      // If Gemini scoring didn't run (e.g. dev preview), preserve the engine's initial fit score & value
      if (!process.env.GEMINI_API_KEY?.trim() && isNew) {
        await sb
          .from("leads")
          .update({
            score: Math.round(item.score),
            temperature: item.temperature,
            est_value_ghs: item.est_value_ghs,
            ai_summary: sanitizeText(item.fit_reason, 1000) || null,
            ai_next_action: sanitizeSingleLine(item.recommended_offer, 400) || null,
          })
          .eq("id", lead.id);
      }

      if (isNew) created++;
      else merged++;
      importedIds.push(String(lead.id));
    } catch {
      skipped++;
    }
  }

  if (input.runId && UuidSchema.safeParse(input.runId).success) {
    const { data: existingRun } = await sb
      .from("discovery_runs")
      .select("leads_imported")
      .eq("id", input.runId)
      .maybeSingle();
    const prev = Number(existingRun?.leads_imported || 0);
    await sb
      .from("discovery_runs")
      .update({ leads_imported: prev + created + merged })
      .eq("id", input.runId);
  }

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "ai_import_discovered_leads",
    entityType: "lead",
    summary: `Imported AI-discovered leads: ${created} created, ${merged} merged${skipped ? `, ${skipped} skipped` : ""}`,
    meta: { run_id: input.runId || null, created, merged, skipped },
  });

  revalidatePath("/", "layout");
  revalidatePath("/leads");
  revalidatePath("/pipeline");
  revalidatePath("/my-leads");
  revalidatePath("/discover");

  return { ok: true as const, created, merged, skipped, importedIds };
}

// ------------------------------------------------------------ Phase 1: Approval Gate, Knowledge Base & AI Bots

async function writableStaff() {
  const user = await staff();
  if (!canWritePlatform(user.role)) {
    throw new Error("Viewer role has read-only access.");
  }
  return user;
}

export async function approveDraftAction(draftId: string, editedBody?: string | null) {
  const user = await writableStaff();
  const parsedId = UuidSchema.safeParse(draftId);
  if (!parsedId.success) return { error: "Invalid draft id." };
  const res = await approveDraft({
    draftId: parsedId.data,
    reviewerEmail: user.email,
    editedBody,
  });
  if (!res.ok) return { error: res.error };
  revalidatePath("/", "layout");
  revalidatePath("/approvals");
  return { ok: true as const, status: res.draft.status, editDiff: res.draft.edit_diff };
}

export async function rejectDraftAction(draftId: string, reason: string) {
  const user = await writableStaff();
  const parsedId = UuidSchema.safeParse(draftId);
  if (!parsedId.success) return { error: "Invalid draft id." };
  const res = await rejectDraft({
    draftId: parsedId.data,
    reviewerEmail: user.email,
    reason: reason || "Needs revision",
  });
  if (!res.ok) return { error: res.error };
  revalidatePath("/", "layout");
  revalidatePath("/approvals");
  return { ok: true as const };
}

export async function bulkApproveDraftsAction(draftIds: string[]) {
  const user = await writableStaff();
  const validIds = draftIds.filter((id) => UuidSchema.safeParse(id).success).slice(0, 50);
  if (validIds.length === 0) return { error: "Select at least one pending draft." };

  const res = await bulkApproveDrafts({ draftIds: validIds, reviewerEmail: user.email });
  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "draft_bulk_approve",
    entityType: "draft",
    summary: `Bulk approved ${res.approved} draft(s)${res.skipped ? `, skipped ${res.skipped}` : ""}`,
    meta: { approved: res.approved, skipped: res.skipped },
  });
  revalidatePath("/", "layout");
  revalidatePath("/approvals");
  return { ok: true as const, ...res };
}

export async function createManualDraftAction(input: {
  leadId?: string | null;
  entityType?: DraftEntityType;
  channel?: DraftChannel;
  recipientAddress?: string | null;
  subject?: string | null;
  body: string;
}) {
  const user = await writableStaff();
  if (!input.body?.trim()) return { error: "Draft text cannot be empty." };
  const draft = await createDraft({
    entityType: input.entityType || "outreach",
    leadId: input.leadId && UuidSchema.safeParse(input.leadId).success ? input.leadId : null,
    channel: input.channel || "email",
    recipientAddress: input.recipientAddress || null,
    subject: input.subject || null,
    body: input.body,
    createdBy: user.email,
  });
  revalidatePath("/", "layout");
  revalidatePath("/approvals");
  return { ok: true as const, draft };
}

const UpsertKbSchema = z.object({
  entryKey: z.string().trim().min(2).max(80),
  type: z.enum(KNOWLEDGE_TYPES),
  title: z.string().trim().min(2).max(160),
  body: z.string().trim().min(5).max(8000),
});

export async function upsertKnowledgeEntryAction(input: {
  entryKey: string;
  type: KnowledgeType;
  title: string;
  body: string;
}) {
  const user = await writableStaff();
  const parsed = UpsertKbSchema.safeParse(input);
  if (!parsed.success) return { error: "Please provide valid Knowledge Base entry fields." };

  const saved = await upsertKnowledgeEntry({
    ...parsed.data,
    updatedBy: user.email,
    approved: true,
  });

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "kb_upsert",
    entityType: "knowledge_base",
    entityId: saved.id,
    summary: `Saved Knowledge Base "${saved.title}" (v${saved.version})`,
    afterState: { entry_key: saved.entry_key, type: saved.type, version: saved.version },
  });

  revalidatePath("/knowledge");
  return { ok: true as const, entry: saved };
}

const BotUpdateSchema = z.object({
  botId: z.string().uuid(),
  status: z.enum(["active", "paused"]),
  modelTier: z.enum(["haiku", "sonnet", "opus"]),
  spendCapUsd: z.number().min(0).max(5000),
  schedule: z.string().trim().min(5).max(60).optional(),
});

export async function updateBotConfigAction(input: {
  botId: string;
  status: "active" | "paused";
  modelTier: ClaudeModelTier;
  spendCapUsd: number;
  schedule?: string;
}) {
  const user = await staff();
  if (!canManageBots(user.role)) return { error: "Only admins can configure AI bots and spending caps." };

  const parsed = BotUpdateSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid bot configuration values." };

  const sb = supabaseAdmin();
  const { data: before } = await sb.from("bots").select("*").eq("id", parsed.data.botId).maybeSingle();
  if (!before) return { error: "Bot not found." };

  const nextModel = resolveClaudeModel(parsed.data.modelTier);
  const { error } = await sb
    .from("bots")
    .update({
      status: parsed.data.status,
      model_tier: parsed.data.modelTier,
      model: nextModel,
      spend_cap_usd: parsed.data.spendCapUsd,
      schedule: parsed.data.schedule || before.schedule,
    })
    .eq("id", parsed.data.botId);

  if (error) return { error: "Failed to update bot configuration." };

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "bot_update",
    entityType: "bot",
    entityId: parsed.data.botId,
    summary: `Updated bot ${before.name}: ${parsed.data.status}, tier=${parsed.data.modelTier}, cap=$${parsed.data.spendCapUsd}`,
    beforeState: { status: before.status, model_tier: before.model_tier, spend_cap_usd: before.spend_cap_usd },
    afterState: { status: parsed.data.status, model_tier: parsed.data.modelTier, spend_cap_usd: parsed.data.spendCapUsd },
  });

  revalidatePath("/bots");
  return { ok: true as const };
}

export async function updateGlobalSpendCapAction(capUsd: number) {
  const user = await staff();
  if (!canManageBots(user.role)) return { error: "Only admins can change the global AI spending cap." };
  if (!Number.isFinite(capUsd) || capUsd < 1 || capUsd > 10_000) {
    return { error: "Global cap must be between $1 and $10,000 USD." };
  }

  const sb = supabaseAdmin();
  const { data: before } = await sb.from("ai_settings").select("global_monthly_spend_cap_usd").eq("id", "default").maybeSingle();
  const { error } = await sb
    .from("ai_settings")
    .upsert({
      id: "default",
      global_monthly_spend_cap_usd: capUsd,
      updated_by: user.email,
      updated_at: new Date().toISOString(),
    });
  if (error) return { error: "Failed to update global AI spending cap." };

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "bot_update",
    entityType: "ai_settings",
    entityId: "default",
    summary: `Updated global monthly AI spend cap to $${capUsd.toFixed(2)}`,
    beforeState: { global_monthly_spend_cap_usd: before?.global_monthly_spend_cap_usd },
    afterState: { global_monthly_spend_cap_usd: capUsd },
  });

  revalidatePath("/bots");
  return { ok: true as const };
}

export async function runLeadResearcherNowAction(input: {
  brief?: string;
  track?: "b2c" | "horeca" | "manufacturer" | "csr_beekeeping" | "unknown";
  location?: string;
  targetUrls?: string[];
}) {
  const user = await staff();
  if (!canManageBots(user.role)) return { error: "Only admins can trigger AI bot runs." };

  const res = await runLeadResearcherBot({
    brief: input.brief,
    track: input.track,
    location: input.location,
    targetUrls: input.targetUrls,
    maxResults: 3,
    actorEmail: user.email,
  });

  revalidatePath("/bots");
  revalidatePath("/approvals");
  revalidatePath("/leads");
  return res;
}

// ------------------------------------------------------------ Phase 2: Outreach Engine

export async function dispatchApprovedDraftAction(draftId: string, dryRun?: boolean) {
  await writableStaff();
  const parsedId = UuidSchema.safeParse(draftId);
  if (!parsedId.success) return { error: "Invalid draft id" };

  const res = await dispatchApprovedDraft({ draftId: parsedId.data, dryRun });
  revalidatePath("/", "layout");
  revalidatePath("/approvals");
  revalidatePath("/outreach");
  if (!res.ok) return { error: res.error, deferred: res.deferred, scheduledFor: res.scheduledFor };
  return res;
}

export async function dispatchApprovedQueueAction(dryRun?: boolean) {
  await writableStaff();
  const summary = await sendApprovedDraftsQueue({ limit: 25, dryRun });
  revalidatePath("/", "layout");
  revalidatePath("/approvals");
  revalidatePath("/outreach");
  return { ok: true as const, ...summary };
}

const MailboxUpsertSchema = z.object({
  email: z.string().trim().email().max(200),
  displayName: z.string().trim().min(2).max(120).optional(),
  dailyCap: z.number().int().min(1).max(2000).default(50),
  warmupDailyStart: z.number().int().min(1).max(500).default(10),
  warmupDailyIncrement: z.number().int().min(0).max(200).default(5),
  warmupEnabled: z.boolean().default(true),
  status: z.enum(["active", "warming", "paused"]).default("warming"),
});

export async function upsertMailboxAction(input: {
  email: string;
  displayName?: string;
  dailyCap?: number;
  warmupDailyStart?: number;
  warmupDailyIncrement?: number;
  warmupEnabled?: boolean;
  status?: "active" | "warming" | "paused";
}) {
  const user = await staff();
  if (!canManageBots(user.role)) return { error: "Only admins can configure outreach mailboxes." };

  const parsed = MailboxUpsertSchema.safeParse(input);
  if (!parsed.success) return { error: "Please enter a valid sender email and mailbox caps." };

  const domainCheck = validateOutreachSenderEmail(parsed.data.email);
  if (!domainCheck.ok) return { error: domainCheck.error };

  const sb = supabaseAdmin();
  const row = {
    email: domainCheck.email,
    display_name: sanitizeSingleLine(parsed.data.displayName || "The Honey Palace Outreach", 120),
    domain: extractDomainFromEmailOrHost(domainCheck.email),
    provider: "resend",
    status: parsed.data.status,
    warmup_enabled: parsed.data.warmupEnabled,
    warmup_daily_start: parsed.data.warmupDailyStart,
    warmup_daily_increment: parsed.data.warmupDailyIncrement,
    daily_cap: parsed.data.dailyCap,
  };

  const { data: saved, error } = await sb
    .from("outreach_mailboxes")
    .upsert(row, { onConflict: "email" })
    .select("*")
    .single();

  if (error || !saved) return { error: error?.message || "Failed to save mailbox." };

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "mailbox_upsert",
    entityType: "outreach_mailbox",
    entityId: String(saved.id),
    summary: `Configured outreach mailbox ${domainCheck.email} (${parsed.data.status}, cap=${parsed.data.dailyCap}/day)`,
    afterState: row,
  });

  revalidatePath("/outreach");
  return { ok: true as const, mailbox: saved };
}

export async function toggleMailboxStatusAction(mailboxId: string, status: OutreachMailboxStatus) {
  const user = await staff();
  if (!canManageBots(user.role)) return { error: "Only admins can update mailbox status." };
  const parsedId = UuidSchema.safeParse(mailboxId);
  if (!parsedId.success) return { error: "Invalid mailbox id." };
  if (!["active", "warming", "paused", "disabled"].includes(status)) return { error: "Invalid mailbox status." };

  const sb = supabaseAdmin();
  const { data: mb } = await sb.from("outreach_mailboxes").select("id,email,status").eq("id", parsedId.data).maybeSingle();
  if (!mb) return { error: "Mailbox not found." };

  const { error } = await sb.from("outreach_mailboxes").update({ status }).eq("id", parsedId.data);
  if (error) return { error: "Failed to update mailbox status." };

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: status === "paused" ? "mailbox_paused" : "mailbox_upsert",
    entityType: "outreach_mailbox",
    entityId: parsedId.data,
    summary: `Set outreach mailbox ${mb.email} status to ${status}`,
    beforeState: { status: mb.status },
    afterState: { status },
  });

  revalidatePath("/outreach");
  return { ok: true as const };
}

export async function runOutreachDrafterNowAction(input: {
  channel?: DraftChannel;
  goal?: string;
  maxLeads?: number;
}) {
  const user = await staff();
  if (!canManageBots(user.role)) return { error: "Only admins can run Outreach Drafter." };

  const res = await runOutreachDrafterBot({
    channel: input.channel,
    goal: input.goal,
    maxLeads: input.maxLeads || 5,
    actorEmail: user.email,
  });

  revalidatePath("/outreach");
  revalidatePath("/approvals");
  revalidatePath("/bots");
  return res;
}

export async function correctReplyClassificationAction(
  messageId: string,
  classification: ReplyClassification
) {
  const user = await writableStaff();
  const parsedId = UuidSchema.safeParse(messageId);
  if (!parsedId.success) return { error: "Invalid message id." };
  if (!(REPLY_CLASSIFICATIONS as readonly string[]).includes(classification)) {
    return { error: "Invalid classification." };
  }

  const res = await correctReplyClassification({
    messageId: parsedId.data,
    classification,
    actorEmail: user.email,
  });

  revalidatePath("/outreach");
  revalidatePath("/inbox");
  revalidatePath("/leads");
  return res;
}

export async function checkSpamScoreAction(subject: string, body: string) {
  await staff();
  const spam = scoreMessageSpam(subject, sanitizeText(body, 4000));
  const kb = await listLatestKnowledgeEntries({ approvedOnly: true }).catch(() => []);
  const neverSay = checkNeverSayViolations(sanitizeText(body, 4000), kb);
  return { ok: true as const, spam, neverSay };
}

// ------------------------------------------------------------ Phase 3: Content, Campaigns, Landing Pages, Workflows

export async function runContentWriterNowAction(input: {
  updateText: string;
  title?: string;
  platforms?: ContentPlatform[];
  scheduledAt?: string | null;
}) {
  const user = await writableStaff();
  const res = await runContentWriterBot({
    updateText: input.updateText,
    title: input.title,
    platforms: input.platforms,
    scheduledAt: input.scheduledAt || null,
    actorEmail: user.email,
  });
  revalidatePath("/content");
  revalidatePath("/approvals");
  revalidatePath("/bots");
  return res;
}

export async function createSingleContentDraftAction(input: {
  platform: ContentPlatform;
  title?: string;
  body: string;
  scheduledAt?: string | null;
}) {
  const user = await writableStaff();
  const created = await createContentDraft({
    platform: input.platform,
    title: input.title || null,
    body: input.body,
    scheduledAt: input.scheduledAt || null,
    createdBy: user.email,
  });
  revalidatePath("/content");
  revalidatePath("/approvals");
  return { ok: true as const, item: created.item, draftId: created.draftId };
}

export async function repurposeUpdateAction(input: {
  updateText: string;
  title?: string;
  platforms?: ContentPlatform[];
  scheduledAt?: string | null;
}) {
  const user = await writableStaff();
  const res = await repurposeUpdateToPlatforms({
    updateText: input.updateText,
    title: input.title || null,
    platforms: input.platforms,
    scheduledAt: input.scheduledAt || null,
    actorEmail: user.email,
  });
  revalidatePath("/content");
  revalidatePath("/approvals");
  return { ok: true as const, itemsCreated: res.items.length, items: res.items };
}

export async function publishContentItemAction(contentItemId: string, dryRun?: boolean) {
  await writableStaff();
  const parsedId = UuidSchema.safeParse(contentItemId);
  if (!parsedId.success) return { error: "Invalid content item id." };

  const res = await publishApprovedContentItem({ contentItemId: parsedId.data, dryRun });
  revalidatePath("/content");
  revalidatePath("/approvals");
  if (!res.ok) return { error: res.error };
  return res;
}

export async function ingestSocialInboxAction(input: {
  platform: SocialInboxPlatform;
  kind?: "comment" | "dm" | "mention";
  authorName?: string;
  authorHandle?: string;
  body: string;
}) {
  await writableStaff();
  const res = await ingestSocialInboxItem({
    platform: input.platform,
    kind: input.kind || "comment",
    authorName: input.authorName || null,
    authorHandle: input.authorHandle || null,
    body: input.body,
  });
  revalidatePath("/content");
  revalidatePath("/approvals");
  return { ok: true as const, ...res };
}

export async function generateTrendBriefAction(focus?: string) {
  await staff();
  return generateTrendMonitorBrief({ focus });
}

export async function upsertSegmentAction(input: {
  slug: string;
  name: string;
  description?: string;
  rules: SegmentRules;
}) {
  const user = await writableStaff();
  const segment = await upsertSegment({ ...input, actorEmail: user.email });
  revalidatePath("/campaigns");
  return { ok: true as const, segment };
}

export async function upsertCampaignAction(input: {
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
}) {
  const user = await writableStaff();
  const res = await upsertCampaignWithApprovalDraft({ ...input, actorEmail: user.email });
  revalidatePath("/campaigns");
  revalidatePath("/approvals");
  return { ok: true as const, ...res };
}

export async function executeCampaignAction(campaignId: string, dryRun?: boolean) {
  await writableStaff();
  const parsedId = UuidSchema.safeParse(campaignId);
  if (!parsedId.success) return { error: "Invalid campaign id." };
  const res = await executeApprovedCampaign({ campaignId: parsedId.data, dryRun });
  revalidatePath("/campaigns");
  revalidatePath("/outreach");
  if (!res.ok) return { error: res.error || "Failed to execute campaign." };
  return res;
}

export async function evaluateCampaignAbAction(campaignId: string) {
  const user = await writableStaff();
  const parsedId = UuidSchema.safeParse(campaignId);
  if (!parsedId.success) return { error: "Invalid campaign id." };
  const res = await evaluateCampaignAbWinner({ campaignId: parsedId.data, actorEmail: user.email });
  revalidatePath("/campaigns");
  return res;
}

export async function upsertLandingPageAction(input: {
  slug: string;
  title: string;
  headline: string;
  subheadline?: string;
  ctaLabel?: string;
  track?: "b2c" | "horeca" | "manufacturer" | "csr_beekeeping" | "unknown";
  theme?: "monochrome" | "honey_gold" | "minimal";
  leadMagnetTitle?: string;
  leadMagnetUrl?: string;
  leadMagnetSummary?: string;
  exitIntentOffer?: string;
  seoKeywords?: string[];
  status?: "draft" | "published" | "archived";
}) {
  const user = await writableStaff();
  const page = await upsertLandingPage(input, user.email);
  revalidatePath("/pages");
  revalidatePath(`/lp/${page.slug}`);
  return { ok: true as const, page };
}

export async function upsertWorkflowAction(input: {
  id?: string;
  name: string;
  description?: string;
  status?: "active" | "paused" | "draft";
  triggerType: WorkflowTrigger;
  definition: WorkflowDefinition;
}) {
  const user = await writableStaff();
  const res = await upsertWorkflow({ ...input, actorEmail: user.email });
  revalidatePath("/workflows");
  return { ok: true as const, ...res };
}

export async function toggleWorkflowStatusAction(workflowId: string, status: "active" | "paused" | "draft") {
  const user = await writableStaff();
  const parsedId = UuidSchema.safeParse(workflowId);
  if (!parsedId.success) return { error: "Invalid workflow id." };
  const res = await setWorkflowStatus(parsedId.data, status, user.email);
  revalidatePath("/workflows");
  return res;
}

export async function runWorkflowTestAction(workflowId: string, leadId?: string | null) {
  await writableStaff();
  const parsedId = UuidSchema.safeParse(workflowId);
  if (!parsedId.success) return { error: "Invalid workflow id." };
  const res = await executeWorkflow({
    workflowId: parsedId.data,
    triggerEvent: "manual_test",
    leadId: leadId && UuidSchema.safeParse(leadId).success ? leadId : null,
  });
  revalidatePath("/workflows");
  revalidatePath("/approvals");
  return res;
}

export async function retryWorkflowRunsAction() {
  await writableStaff();
  const res = await retryDueWorkflowRuns({ now: new Date(Date.now() + 365 * 86_400_000) });
  revalidatePath("/workflows");
  return { ok: true as const, ...res };
}

// ------------------------------------------------------------ Phase 4: Reports, Meetings, Conversion & Settings

export async function runAnalystReportAction(type: "weekly" | "monthly") {
  const user = await writableStaff();
  const res = await runAnalystBot({ type, actorEmail: user.email });
  revalidatePath("/reports");
  revalidatePath("/bots");
  return res;
}

export async function bookMeetingAction(input: {
  leadId?: string | null;
  attendeeName?: string;
  attendeeEmail?: string;
  attendeePhone?: string;
  title: string;
  startsAt: string;
  durationMinutes?: number;
  calendarProvider?: CalendarProvider;
}) {
  const user = await writableStaff();
  const res = await bookMeeting({
    leadId: input.leadId && UuidSchema.safeParse(input.leadId).success ? input.leadId : null,
    attendeeName: input.attendeeName || null,
    attendeeEmail: input.attendeeEmail || null,
    attendeePhone: input.attendeePhone || null,
    title: input.title,
    startsAt: input.startsAt,
    durationMinutes: input.durationMinutes || 30,
    calendarProvider: input.calendarProvider || "google",
    actorEmail: user.email,
  });
  revalidatePath("/meetings");
  revalidatePath("/leads");
  revalidatePath("/pipeline");
  return res;
}

export async function processRemindersNowAction() {
  await writableStaff();
  const res = await processMeetingReminders({});
  revalidatePath("/meetings");
  return { ok: true as const, ...res };
}

export async function prepareProposalSignAction(quoteId: string) {
  const user = await writableStaff();
  const parsedId = UuidSchema.safeParse(quoteId);
  if (!parsedId.success) return { error: "Invalid quote id." };
  const res = await prepareProposalForSigning({ quoteId: parsedId.data, actorEmail: user.email });
  revalidatePath("/meetings");
  revalidatePath("/leads");
  return res;
}

export async function createPaystackLinkAction(
  quoteId: string,
  paymentMethod: "paystack" | "mobile_money" | "bank_transfer" = "paystack",
  momoNetwork?: string
) {
  const user = await writableStaff();
  const parsedId = UuidSchema.safeParse(quoteId);
  if (!parsedId.success) return { error: "Invalid quote id." };
  const res = await createPaystackPaymentLink({
    quoteId: parsedId.data,
    paymentMethod,
    momoNetwork: momoNetwork || null,
    actorEmail: user.email,
  });
  revalidatePath("/meetings");
  revalidatePath("/leads");
  return res;
}

export async function upsertWorkspaceAction(input: {
  slug: string;
  name: string;
  brandName: string;
  primaryColor?: string;
  customDomain?: string;
  defaultLocale?: SupportedLocale;
}) {
  const user = await staff();
  if (!canManageBots(user.role)) return { error: "Only admins can configure workspaces and white-labelling." };
  const ws = await upsertWorkspace(input, user.email);
  revalidatePath("/settings");
  return { ok: true as const, workspace: ws };
}

export async function createApiKeyAction(name: string, scopes: string[]) {
  const user = await staff();
  if (!canManageBots(user.role)) return { error: "Only admins can create Public API keys." };
  const created = await createApiKey({ name, scopes, actorEmail: user.email });
  revalidatePath("/settings");
  return { ok: true as const, meta: created.meta, rawKey: created.rawKey };
}

export async function revokeApiKeyAction(id: string) {
  const user = await staff();
  if (!canManageBots(user.role)) return { error: "Only admins can revoke Public API keys." };
  const parsedId = UuidSchema.safeParse(id);
  if (!parsedId.success) return { error: "Invalid API key id." };
  const res = await revokeApiKey(parsedId.data, user.email);
  revalidatePath("/settings");
  return res;
}

const ProfileTrackSchema = z.enum(["b2c", "horeca", "manufacturer", "csr_beekeeping", "unknown"]);

export async function updateLeadProfileAction(
  id: string,
  input: {
    name?: string;
    company?: string;
    contact_role?: string;
    phone?: string;
    email?: string;
    whatsapp_number?: string;
    track?: string;
    industry?: string;
    location?: string;
    website?: string;
    social_media?: string;
    decision_maker_status?: string;
    research_profile?: Partial<ResearchProfile>;
  }
) {
  const user = await writableStaff();
  const leadId = UuidSchema.parse(id);
  await assertLeadAccess(user, leadId);
  const sb = supabaseAdmin();

  const cleanPhone = input.phone !== undefined ? normalisePhone(input.phone) : undefined;
  if (input.phone && input.phone.trim() && !cleanPhone) {
    return { ok: false as const, error: "Invalid phone format. Use Ghana 233XXXXXXXXX or 0XXXXXXXXX." };
  }
  const cleanWhatsapp = input.whatsapp_number !== undefined ? normalisePhone(input.whatsapp_number) : undefined;
  if (input.whatsapp_number && input.whatsapp_number.trim() && !cleanWhatsapp) {
    return { ok: false as const, error: "Invalid WhatsApp format. Use Ghana 233XXXXXXXXX or 0XXXXXXXXX." };
  }
  const cleanEmail = input.email !== undefined ? normaliseEmail(input.email) : undefined;
  if (input.email && input.email.trim() && !cleanEmail) {
    return { ok: false as const, error: "Invalid email address format." };
  }

  const { data: existing } = await sb
    .from("leads")
    .select("research_profile")
    .eq("id", leadId)
    .maybeSingle();

  const patch: Record<string, unknown> = {};
  if (input.name !== undefined) patch.name = sanitizeSingleLine(input.name, 200) || null;
  if (input.company !== undefined) patch.company = sanitizeSingleLine(input.company, 200) || null;
  if (input.contact_role !== undefined) patch.contact_role = sanitizeSingleLine(input.contact_role, 120) || null;
  if (input.phone !== undefined) patch.phone = cleanPhone || null;
  if (input.email !== undefined) patch.email = cleanEmail || null;
  if (input.whatsapp_number !== undefined) patch.whatsapp_number = cleanWhatsapp || null;
  if (input.track !== undefined) {
    const parsedTrack = ProfileTrackSchema.safeParse(input.track);
    if (parsedTrack.success) patch.track = parsedTrack.data;
  }
  if (input.industry !== undefined) patch.industry = sanitizeSingleLine(input.industry, 120) || null;
  if (input.location !== undefined) patch.location = sanitizeSingleLine(input.location, 200) || null;
  if (input.website !== undefined) {
    patch.website = input.website.trim() ? sanitizeWebsiteUrl(input.website) : null;
  }
  if (input.social_media !== undefined) patch.social_media = sanitizeSingleLine(input.social_media, 240) || null;
  if (input.decision_maker_status !== undefined) {
    patch.decision_maker_status = normalizeDecisionMakerStatus(input.decision_maker_status);
  }
  if (input.research_profile !== undefined) {
    const base = normalizeResearchProfile(existing?.research_profile);
    patch.research_profile = normalizeResearchProfile({ ...base, ...input.research_profile });
  }

  const { error } = await sb.from("leads").update(patch).eq("id", leadId);
  if (error) return { ok: false as const, error: "Failed to save lead profile." };

  await sb.from("lead_activities").insert({
    lead_id: leadId,
    kind: "profile_updated",
    body: input.research_profile ? "Updated contact & research dossier" : "Updated contact profile details",
    author: user.email,
  });

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "update_profile",
    entityType: "lead",
    entityId: leadId,
    summary: input.research_profile ? "Updated contact & research dossier" : "Updated contact profile",
    meta: { updated_fields: Object.keys(patch) },
  });

  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/leads");
  return { ok: true as const };
}

export async function updateLeadQualificationAction(
  id: string,
  input: QualificationData & { promoteToQualified?: boolean }
) {
  const user = await writableStaff();
  const leadId = UuidSchema.parse(id);
  await assertLeadAccess(user, leadId);
  const sb = supabaseAdmin();

  const normalized = normalizeQualification(input);
  const gate = evaluateQualificationGate(normalized);

  if (input.promoteToQualified && !gate.canQualify) {
    return {
      ok: false as const,
      error: `Complete all 6 checklist items and schedule a next action before moving to Qualified (missing: ${gate.missing.join(", ")}).`,
      missing: gate.missing,
    };
  }

  const scored = computeScoreFromRubric(normalized.rubric);

  let nextFollowupIso: string | null = null;
  if (normalized.due_date) {
    const timePart = normalized.due_time || "09:00";
    const parsedDate = new Date(`${normalized.due_date}T${timePart}:00Z`);
    if (!Number.isNaN(parsedDate.getTime())) {
      nextFollowupIso = parsedDate.toISOString();
    }
  }

  const patch: Record<string, unknown> = {
    qualification: normalized,
    score: scored.score100,
    temperature: scored.temperature,
    ai_scored_at: new Date().toISOString(),
  };
  if (nextFollowupIso) patch.next_followup_at = nextFollowupIso;
  if (normalized.next_action) {
    patch.ai_next_action = normalized.due_date
      ? `${normalized.next_action} (due ${normalized.due_date}${normalized.due_time ? ` ${normalized.due_time} GMT` : ""})`
      : normalized.next_action;
  }
  if (input.promoteToQualified) {
    patch.stage = "qualified";
  }

  const { error } = await sb.from("leads").update(patch).eq("id", leadId);
  if (error) return { ok: false as const, error: "Failed to save qualification." };

  const activityBody = input.promoteToQualified
    ? `Qualification passed (${gate.completedChecklistCount}/6 checklist · ${scored.score10}/10 ${scored.temperature}) — moved to Qualified`
    : `Updated qualification (${gate.completedChecklistCount}/6 checklist · ${scored.score10}/10 ${scored.temperature})`;

  await sb.from("lead_activities").insert({
    lead_id: leadId,
    kind: input.promoteToQualified ? "stage_change" : "qualification_updated",
    body: activityBody,
    author: user.email,
  });

  await recordAudit({
    actorEmail: user.email,
    actorRole: user.role,
    action: "update_qualification",
    entityType: "lead",
    entityId: leadId,
    summary: activityBody,
    meta: {
      checklist_completed: gate.completedChecklistCount,
      can_qualify: gate.canQualify,
      score_10: scored.score10,
      promoted: Boolean(input.promoteToQualified),
    },
  });

  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/leads");
  revalidatePath("/pipeline");
  revalidatePath("/");
  return {
    ok: true as const,
    score10: scored.score10,
    score100: scored.score100,
    temperature: scored.temperature,
    canQualify: gate.canQualify,
    promoted: Boolean(input.promoteToQualified),
  };
}
