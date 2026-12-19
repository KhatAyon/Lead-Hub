import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "../../lib/supabase/admin";
import { recordAudit } from "../../lib/audit";
import { sanitizeEmailAddress, sanitizeSingleLine, sanitizeText } from "../../lib/sanitize";
import { normalisePhone } from "../../lib/leads";
import { callClaude, checkSpendCaps, getActivePromptTemplate, type ClaudeModelTier } from "../ai/claude";
import { createDraft, listRecentRejectionLessons, type DraftChannel } from "../approvals/service";
import { isAddressSuppressed } from "../compliance/suppression";
import { compileKnowledgeContext } from "../knowledge/service";

function buildPersonalizedFallbackDraft(input: {
  name?: string | null;
  company?: string | null;
  location?: string | null;
  track?: string | null;
  interest?: string | null;
  channel: DraftChannel;
}): { subject: string | null; body: string } {
  const first = sanitizeSingleLine(input.name, 60).split(/\s+/)[0] || sanitizeSingleLine(input.company, 60) || "there";
  const org = sanitizeSingleLine(input.company, 100) || "your team";
  const loc = sanitizeSingleLine(input.location, 80) || "Ghana";
  const interest = sanitizeSingleLine(input.interest, 120);

  const trackLine =
    input.track === "horeca" || input.track === "manufacturer"
      ? `we supply 100% pure raw Ghanaian honey (Ghana FDA, GSA & Halal certified) in 25L food-grade jerrycans (GHS 1,500 / promo GHS 1,380) and 5L bulk bottles (GHS 380)`
      : input.track === "csr_beekeeping"
        ? `The Honey Palace Africa partners on smallholder apiculture training, hive supply, and guaranteed honey off-take across Ghana`
        : `our 100% pure raw Ghanaian honey (Ghana FDA, GSA & Halal certified) is available in 500ml (GHS 45), 1L (GHS 80), and curated gift hampers, with code WELCOME10`;

  const opener = interest
    ? `Hello ${first}, following your note on ${interest} at ${org} in ${loc}`
    : `Hello ${first}, hope operations at ${org} in ${loc} are going smoothly`;

  const body = `${opener} — ${trackLine}. Would you like our rate card or a tasting sample delivered in Accra (same-day) or nationwide (1-3 days)? Reply STOP anytime to opt out.`;

  return {
    subject:
      input.channel === "email"
        ? `Pure Raw Ghanaian Honey for ${org}`
        : null,
    body,
  };
}

/**
 * Outreach Drafter AI Bot (least-privilege):
 * Reads active Knowledge Base + rejection feedback, selects open non-suppressed leads,
 * writes personalized 1:1 outreach messages, and submits them as `pending` drafts ONLY.
 * NEVER sends or publishes any message without human approval.
 */
export async function runOutreachDrafterBot(input: {
  leadIds?: string[];
  channel?: DraftChannel;
  goal?: string;
  maxLeads?: number;
  actorEmail?: string;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
} = {}): Promise<{
  ok: boolean;
  status: "succeeded" | "paused_skipped" | "cap_blocked" | "failed";
  runId: string | null;
  draftsCreated: number;
  draftIds: string[];
  skippedSuppressed: number;
  notice: string;
}> {
  const sb = input.sb || supabaseAdmin();
  const goal = sanitizeText(input.goal, 400) || "Personalized 1:1 raw honey introduction";
  const maxLeads = Math.max(1, Math.min(20, input.maxLeads || 5));

  const { data: bot } = await sb.from("bots").select("*").eq("slug", "outreach_drafter").maybeSingle();
  const botId = bot?.id ? String(bot.id) : null;

  // 1. Respect paused status immediately
  if (bot && bot.status === "paused") {
    let pausedRunId: string | null = null;
    if (botId) {
      const { data: r } = await sb
        .from("bot_runs")
        .insert({
          bot_id: botId,
          status: "paused_skipped",
          finished_at: new Date().toISOString(),
          input_summary: goal.slice(0, 200),
          output_ref: { reason: "Bot is paused" },
        })
        .select("id")
        .single();
      if (r) pausedRunId = String(r.id);
    }
    return {
      ok: true,
      status: "paused_skipped",
      runId: pausedRunId,
      draftsCreated: 0,
      draftIds: [],
      skippedSuppressed: 0,
      notice: "Outreach Drafter bot is paused — run skipped.",
    };
  }

  // 2. Enforce monthly spend caps before doing work
  const capStatus = await checkSpendCaps({
    botId,
    botName: bot?.name ? String(bot.name) : "Outreach Drafter",
    botSpendCapUsd: bot?.spend_cap_usd ? Number(bot.spend_cap_usd) : 15,
    sb,
  });

  if (!capStatus.allowed) {
    let blockedRunId: string | null = null;
    if (botId) {
      const { data: r } = await sb
        .from("bot_runs")
        .insert({
          bot_id: botId,
          status: "cap_blocked",
          finished_at: new Date().toISOString(),
          input_summary: goal.slice(0, 200),
          error: capStatus.reason,
        })
        .select("id")
        .single();
      if (r) blockedRunId = String(r.id);
    }
    return {
      ok: false,
      status: "cap_blocked",
      runId: blockedRunId,
      draftsCreated: 0,
      draftIds: [],
      skippedSuppressed: 0,
      notice: capStatus.reason || "Monthly AI spending cap reached.",
    };
  }

  // 3. Create running bot_run record
  let runId: string | null = null;
  if (botId) {
    const { data: runRow } = await sb
      .from("bot_runs")
      .insert({
        bot_id: botId,
        status: "running",
        model: bot?.model ? String(bot.model) : "claude-sonnet-5-5",
        input_summary: goal.slice(0, 220),
      })
      .select("id")
      .single();
    if (runRow) runId = String(runRow.id);
  }

  let totalTokensIn = 0;
  let totalTokensOut = 0;
  let totalCostUsd = 0;
  const draftIds: string[] = [];
  let skippedSuppressed = 0;

  try {
    const [{ text: knowledgeContext }, rejections, tpl] = await Promise.all([
      compileKnowledgeContext(sb),
      listRecentRejectionLessons(sb, 5),
      getActivePromptTemplate("outreach_drafter", sb),
    ]);

    let leadsQuery = sb
      .from("leads")
      .select("*")
      .eq("opted_out", false)
      .not("stage", "in", "(won,lost)")
      .order("score", { ascending: false })
      .limit(maxLeads * 2);

    if (input.leadIds && input.leadIds.length > 0) {
      leadsQuery = sb.from("leads").select("*").in("id", input.leadIds.slice(0, 20));
    }

    const { data: candidateLeads } = await leadsQuery;
    const rows = Array.isArray(candidateLeads) ? candidateLeads : [];

    for (const lead of rows) {
      if (draftIds.length >= maxLeads) break;
      const lid = String(lead.id);
      if (lead.opted_out || lead.stage === "won" || lead.stage === "lost") {
        skippedSuppressed++;
        continue;
      }

      const emailAddr = sanitizeEmailAddress(lead.email);
      const phoneAddr = normalisePhone(lead.phone);
      const telegramId = lead.telegram_chat_id ? sanitizeSingleLine(lead.telegram_chat_id, 64) : null;

      // Global suppression check
      const supp = await isAddressSuppressed({ phone: phoneAddr, email: emailAddr, sb }).catch(() => ({
        suppressed: false,
      }));
      if (supp.suppressed) {
        skippedSuppressed++;
        continue;
      }

      // Skip if a pending draft already exists for this lead
      const { data: existingPending } = await sb
        .from("drafts")
        .select("id")
        .eq("lead_id", lid)
        .eq("status", "pending")
        .limit(1);
      if (Array.isArray(existingPending) && existingPending.length > 0) continue;

      const chosenChannel: DraftChannel =
        input.channel ||
        (emailAddr ? "email" : phoneAddr ? "whatsapp" : telegramId ? "telegram" : "linkedin");
      const recipientAddress =
        chosenChannel === "email"
          ? emailAddr
          : chosenChannel === "telegram"
            ? telegramId
            : phoneAddr || emailAddr;

      if (!recipientAddress && chosenChannel !== "linkedin") continue;

      const fallback = buildPersonalizedFallbackDraft({
        name: lead.name ? String(lead.name) : null,
        company: lead.company ? String(lead.company) : null,
        location: lead.location ? String(lead.location) : null,
        track: lead.track ? String(lead.track) : null,
        interest: lead.interest ? String(lead.interest) : null,
        channel: chosenChannel,
      });

      let draftSubject = fallback.subject;
      let draftBody = fallback.body;

      if (process.env.ANTHROPIC_API_KEY?.trim()) {
        const claudeRes = await callClaude({
          botId,
          botName: "Outreach Drafter",
          botSpendCapUsd: Number(bot?.spend_cap_usd || 15),
          modelTier: (bot?.model_tier as ClaudeModelTier) || "sonnet",
          system:
            tpl?.systemPrompt ||
            "You are the Outreach Drafter bot. Write concise, personalized 1:1 drafts grounded strictly in the Knowledge Base. You NEVER send messages — you only create drafts for human approval. Never violate never-say rules.",
          userPrompt: `Create one personalized ${chosenChannel} outreach draft for goal: "${goal}".
${rejections.length ? `Rejection lessons to respect:\n${rejections.join("\n")}\n` : ""}Knowledge:\n${knowledgeContext.slice(0, 2200)}
${chosenChannel === "email" ? 'Return JSON {"subject":"...","body":"..."}' : "Return plain text message body only (3-4 sentences max) with an opt-out note."}`,
          untrustedContext: {
            lead_profile: JSON.stringify({
              name: lead.name,
              company: lead.company,
              location: lead.location,
              track: lead.track,
              interest: lead.interest,
              ai_summary: lead.ai_summary,
            }),
          },
          maxTokens: 320,
          kind: "outreach_drafter_draft",
          sb,
          fetchImpl: input.fetchImpl,
        });

        if (claudeRes.ok && claudeRes.text) {
          totalTokensIn += claudeRes.tokensIn;
          totalTokensOut += claudeRes.tokensOut;
          totalCostUsd += claudeRes.costUsd;
          if (chosenChannel === "email") {
            try {
              const m = claudeRes.text.match(/\{[\s\S]*\}/);
              const parsed = JSON.parse(m ? m[0] : claudeRes.text) as { subject?: string; body?: string };
              if (parsed.body) draftBody = parsed.body;
              if (parsed.subject) draftSubject = parsed.subject;
            } catch {
              draftBody = claudeRes.text;
            }
          } else {
            draftBody = claudeRes.text;
          }
        }
      }

      const created = await createDraft({
        entityType: "outreach",
        leadId: lid,
        channel: chosenChannel,
        recipientAddress,
        subject: draftSubject,
        body: draftBody,
        purpose: "transactional",
        createdBy: "outreach_drafter",
        createdByBotId: botId,
        botRunId: runId,
        notifyExternal: false,
        sb,
        fetchImpl: input.fetchImpl,
      });
      draftIds.push(created.id);
    }

    if (runId) {
      await sb
        .from("bot_runs")
        .update({
          status: "succeeded",
          finished_at: new Date().toISOString(),
          tokens_in: totalTokensIn,
          tokens_out: totalTokensOut,
          cost_usd: Math.round(totalCostUsd * 1_000_000) / 1_000_000,
          output_ref: {
            drafts_created: draftIds.length,
            draft_ids: draftIds,
            skipped_suppressed: skippedSuppressed,
          },
        })
        .eq("id", runId);
    }

    await recordAudit(
      {
        actorEmail: input.actorEmail || "bot:outreach_drafter",
        actorType: input.actorEmail ? "user" : "bot",
        action: "outreach_drafter_run",
        entityType: "bot_run",
        entityId: runId,
        summary: `Outreach Drafter queued ${draftIds.length} pending draft(s) for approval`,
        meta: { drafts_created: draftIds.length, skipped_suppressed: skippedSuppressed },
      },
      sb
    );

    return {
      ok: true,
      status: "succeeded",
      runId,
      draftsCreated: draftIds.length,
      draftIds,
      skippedSuppressed,
      notice: `Outreach Drafter created ${draftIds.length} pending draft(s) in Approvals (never auto-sent).`,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Outreach Drafter failed";
    if (runId) {
      await sb
        .from("bot_runs")
        .update({ status: "failed", finished_at: new Date().toISOString(), error: errMsg })
        .eq("id", runId);
    }
    return {
      ok: false,
      status: "failed",
      runId,
      draftsCreated: draftIds.length,
      draftIds,
      skippedSuppressed,
      notice: errMsg,
    };
  }
}
