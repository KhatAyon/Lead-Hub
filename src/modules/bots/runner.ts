import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "../../lib/supabase/admin";
import { recordAudit } from "../../lib/audit";
import { runLeadDiscovery } from "../../lib/lead-engine";
import { upsertLead } from "../../lib/leads";
import { sanitizeSingleLine, sanitizeText } from "../../lib/sanitize";
import type { Track } from "../../lib/knowledge";
import { callClaude, checkSpendCaps, getActivePromptTemplate, type ClaudeModelTier } from "../ai/claude";
import { createDraft, listRecentRejectionLessons } from "../approvals/service";
import { isAddressSuppressed } from "../compliance/suppression";
import { emitEvent } from "../events/bus";
import { compileKnowledgeContext } from "../knowledge/service";
import { verifyEmailAddress, verifyPhoneNumber } from "../leads/core";

export type BotRecord = {
  id: string;
  slug: string;
  name: string;
  role: string;
  model_tier: ClaudeModelTier;
  model: string;
  system_prompt_ref: string;
  schedule: string;
  spend_cap_usd: number;
  status: "active" | "paused" | "cap_reached";
  allowed_tools: string[];
  spent_this_month_usd: number;
  tokens_in_month: number;
  tokens_out_month: number;
};

export type BotRunSummary = {
  id: string;
  bot_id: string;
  bot_slug?: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  model: string | null;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  input_summary: string | null;
  output_ref: Record<string, unknown>;
  error: string | null;
};

/** Returns all 4 platform bots with current-month token/cost usage and global spend cap status. */
export async function listBotsWithMonthlySpend(sb?: SupabaseClient): Promise<{
  bots: BotRecord[];
  recentRuns: BotRunSummary[];
  globalSpentUsd: number;
  globalCapUsd: number;
}> {
  const client = sb || supabaseAdmin();
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);

  const [botsRes, settingsRes, monthRunsRes, recentRes] = await Promise.all([
    client.from("bots").select("*").order("created_at", { ascending: true }),
    client.from("ai_settings").select("global_monthly_spend_cap_usd").eq("id", "default").maybeSingle(),
    client.from("bot_runs").select("bot_id,tokens_in,tokens_out,cost_usd").gte("started_at", monthStart.toISOString()).limit(1000),
    client.from("bot_runs").select("*").order("started_at", { ascending: false }).limit(25),
  ]);

  const byBot = new Map<string, { spent: number; tin: number; tout: number }>();
  let globalSpentUsd = 0;

  for (const r of monthRunsRes.data || []) {
    const id = String(r.bot_id);
    const cur = byBot.get(id) || { spent: 0, tin: 0, tout: 0 };
    const c = Number(r.cost_usd || 0);
    cur.spent += c;
    cur.tin += Number(r.tokens_in || 0);
    cur.tout += Number(r.tokens_out || 0);
    byBot.set(id, cur);
    globalSpentUsd += c;
  }

  const botNameMap = new Map<string, string>();
  const bots: BotRecord[] = (botsRes.data || []).map((b) => {
    const id = String(b.id);
    const usage = byBot.get(id) || { spent: 0, tin: 0, tout: 0 };
    botNameMap.set(id, String(b.slug));
    return {
      id,
      slug: String(b.slug),
      name: String(b.name),
      role: String(b.role),
      model_tier: String(b.model_tier || "sonnet") as ClaudeModelTier,
      model: String(b.model || "claude-sonnet-5-5"),
      system_prompt_ref: String(b.system_prompt_ref),
      schedule: String(b.schedule),
      spend_cap_usd: Number(b.spend_cap_usd || 20),
      status: String(b.status || "paused") as BotRecord["status"],
      allowed_tools: Array.isArray(b.allowed_tools) ? (b.allowed_tools as string[]) : [],
      spent_this_month_usd: Math.round(usage.spent * 10000) / 10000,
      tokens_in_month: usage.tin,
      tokens_out_month: usage.tout,
    };
  });

  const recentRuns: BotRunSummary[] = (recentRes.data || []).map((r) => ({
    id: String(r.id),
    bot_id: String(r.bot_id),
    bot_slug: botNameMap.get(String(r.bot_id)) || "bot",
    started_at: String(r.started_at),
    finished_at: r.finished_at ? String(r.finished_at) : null,
    status: String(r.status),
    model: r.model ? String(r.model) : null,
    tokens_in: Number(r.tokens_in || 0),
    tokens_out: Number(r.tokens_out || 0),
    cost_usd: Number(r.cost_usd || 0),
    input_summary: r.input_summary ? String(r.input_summary) : null,
    output_ref: (r.output_ref && typeof r.output_ref === "object" ? r.output_ref : {}) as Record<string, unknown>,
    error: r.error ? String(r.error) : null,
  }));

  return {
    bots,
    recentRuns,
    globalSpentUsd: Math.round(globalSpentUsd * 10000) / 10000,
    globalCapUsd: Number(settingsRes.data?.global_monthly_spend_cap_usd || 50),
  };
}

/**
 * Lead Researcher Pilot Bot (least-privilege):
 * Tools allowed: read_knowledge, public_web_scrape, upsert_lead, create_draft.
 * NEVER sends or publishes outbound messages directly — creates `pending` drafts in Approval Gate.
 */
export async function runLeadResearcherBot(input: {
  brief?: string;
  track?: Track;
  location?: string;
  targetUrls?: string[];
  maxResults?: number;
  actorEmail?: string;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  status: "succeeded" | "paused_skipped" | "cap_blocked" | "failed";
  runId: string | null;
  leadsSaved: number;
  draftsCreated: number;
  leadIds: string[];
  draftIds: string[];
  notice: string;
}> {
  const sb = input.sb || supabaseAdmin();
  const brief =
    sanitizeText(input.brief, 1200) ||
    "Find 5 Ghanaian boutique hotels, bakeries, or food processors in Accra interested in pure raw honey (25L bulk or retail).";
  const track: Track = input.track || "horeca";
  const location = sanitizeSingleLine(input.location, 120) || "Accra, Ghana";

  const { data: bot } = await sb.from("bots").select("*").eq("slug", "lead_researcher").maybeSingle();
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
          input_summary: brief.slice(0, 200),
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
      leadsSaved: 0,
      draftsCreated: 0,
      leadIds: [],
      draftIds: [],
      notice: "Lead Researcher bot is paused — run skipped.",
    };
  }

  // 2. Enforce monthly spend caps BEFORE doing work
  const capStatus = await checkSpendCaps({
    botId,
    botName: bot?.name ? String(bot.name) : "Lead Researcher",
    botSpendCapUsd: bot?.spend_cap_usd ? Number(bot.spend_cap_usd) : 20,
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
          input_summary: brief.slice(0, 200),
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
      leadsSaved: 0,
      draftsCreated: 0,
      leadIds: [],
      draftIds: [],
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
        input_summary: `${brief.slice(0, 220)} (${location})`,
      })
      .select("id")
      .single();
    if (runRow) runId = String(runRow.id);
  }

  let totalTokensIn = 0;
  let totalTokensOut = 0;
  let totalCostUsd = 0;
  const leadIds: string[] = [];
  const draftIds: string[] = [];

  try {
    const [{ text: knowledgeContext }, rejections, tpl] = await Promise.all([
      compileKnowledgeContext(sb),
      listRecentRejectionLessons(sb, 4),
      getActivePromptTemplate("outreach_drafter", sb),
    ]);

    // 4. Run SSRF-safe web scraper / discovery engine
    const discovery = await runLeadDiscovery({
      prompt: brief,
      track,
      location,
      targetUrls: input.targetUrls,
      maxResults: Math.min(10, Math.max(1, input.maxResults ?? 3)),
      fetchImpl: input.fetchImpl,
    });

    for (const candidate of discovery.leads) {
      const phoneCheck = verifyPhoneNumber(candidate.phone);
      const emailCheck = verifyEmailAddress(candidate.email);
      if (!phoneCheck.valid && !emailCheck.valid && !candidate.company) continue;

      // Never import suppressed contacts
      const supp = await isAddressSuppressed({
        phone: phoneCheck.normalized,
        email: emailCheck.normalized,
        sb,
      });
      if (supp.suppressed) continue;

      const { lead } = await upsertLead(
        {
          name: candidate.name || candidate.company,
          company: candidate.company,
          phone: phoneCheck.normalized,
          email: emailCheck.normalized,
          location: candidate.location || location,
          source: "lead_researcher_bot",
          track: candidate.track || track,
          interest: candidate.interest || brief.slice(0, 200),
          message: [
            candidate.fit_reason ? `Research fit: ${candidate.fit_reason}` : "",
            candidate.recommended_offer ? `Offer: ${candidate.recommended_offer}` : "",
            candidate.source_url ? `Source: ${candidate.source_url}` : "",
          ]
            .filter(Boolean)
            .join("\n"),
          tags: ["bot-researched", candidate.confidence],
          marketing_consent: null,
          consent_status: "unknown",
          consent_source: "lead_researcher_bot",
          consent_text: "Public business contact discovered by Lead Researcher bot (awaiting 1:1 outreach approval).",
        },
        { score: false, sb }
      );

      // Update baseline bot fit score if score is still 0
      if (Number(lead.score || 0) === 0 && candidate.score > 0) {
        await sb
          .from("leads")
          .update({
            score: Math.round(candidate.score),
            temperature: candidate.temperature,
            est_value_ghs: candidate.est_value_ghs,
            ai_summary: sanitizeText(candidate.fit_reason || candidate.interest, 800),
            ai_next_action: sanitizeSingleLine(candidate.recommended_offer, 400),
            ai_reasons: candidate.fit_reason ? [candidate.fit_reason] : [],
          })
          .eq("id", lead.id);
      }

      const lid = String(lead.id);
      leadIds.push(lid);

      // 5. Draft an intro message for HUMAN APPROVAL (never sends directly!)
      const channel = emailCheck.valid ? "email" : phoneCheck.valid ? "whatsapp" : "email";
      const recipientAddress = emailCheck.valid ? emailCheck.normalized : phoneCheck.normalized;

      let draftSubject = `Raw Ghanaian Honey Supply for ${candidate.company}`;
      let draftBody = `Hello ${candidate.name || candidate.company} team, we noticed your work in ${
        candidate.location || location
      }. The Honey Palace Africa Ltd supplies 100% pure raw Ghanaian honey (Ghana FDA, GSA, and Halal certified), from 1L retail bottles (GHS 80) to 25L bulk jerrycans (GHS 1,500 / promo GHS 1,380). Would you like us to share our rate card or a tasting sample? Reply STOP anytime to opt out.`;

      if (process.env.ANTHROPIC_API_KEY?.trim() || tpl) {
        const claudeRes = await callClaude({
          botId,
          botName: "Lead Researcher",
          botSpendCapUsd: Number(bot?.spend_cap_usd || 20),
          modelTier: (bot?.model_tier as ClaudeModelTier) || "sonnet",
          system:
            tpl?.systemPrompt ||
            "Write a short, polite 1:1 B2B intro draft from The Honey Palace Africa Ltd grounded in the Knowledge Base. Never violate never-say rules or invent prices.",
          userPrompt: `Create an intro ${channel} draft for ${candidate.company} (${candidate.track}).
Offer focus: ${candidate.recommended_offer || "Pure raw Ghanaian honey"}.
${rejections.length ? `Rejection lessons:\n${rejections.join("\n")}\n` : ""}Knowledge:\n${knowledgeContext.slice(0, 2200)}
Output plain text body only (3-4 sentences).`,
          untrustedContext: {
            scraped_lead: JSON.stringify({
              company: candidate.company,
              location: candidate.location,
              interest: candidate.interest,
            }),
          },
          maxTokens: 350,
          kind: "lead_researcher_draft",
          sb,
          fetchImpl: input.fetchImpl,
        });

        if (claudeRes.ok && claudeRes.text) {
          draftBody = claudeRes.text;
          totalTokensIn += claudeRes.tokensIn;
          totalTokensOut += claudeRes.tokensOut;
          totalCostUsd += claudeRes.costUsd;
        }
      }

      const draft = await createDraft({
        entityType: "outreach",
        leadId: lid,
        channel,
        recipientAddress,
        subject: channel === "email" ? draftSubject : null,
        body: draftBody,
        createdBy: "lead_researcher",
        createdByBotId: botId,
        botRunId: runId,
        notifyExternal: false,
        sb,
        fetchImpl: input.fetchImpl,
      });
      draftIds.push(draft.id);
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
            mode: discovery.mode,
            leads_saved: leadIds.length,
            drafts_created: draftIds.length,
            lead_ids: leadIds,
            draft_ids: draftIds,
          },
        })
        .eq("id", runId);
    }

    await recordAudit(
      {
        actorEmail: input.actorEmail || "lead_researcher_bot",
        actorType: input.actorEmail ? "user" : "bot",
        action: "bot_run",
        entityType: "bot_run",
        entityId: runId,
        summary: `Lead Researcher completed: saved ${leadIds.length} lead(s) & created ${draftIds.length} pending approval draft(s)`,
        meta: { leads_saved: leadIds.length, drafts_created: draftIds.length, mode: discovery.mode },
      },
      sb
    );

    await emitEvent(
      {
        eventName: "bot.run_completed",
        entityType: "bot_run",
        entityId: runId,
        payload: { bot: "lead_researcher", leads_saved: leadIds.length, drafts_created: draftIds.length },
        actorType: "bot",
        actorId: "lead_researcher",
      },
      { sb }
    );

    return {
      ok: true,
      status: "succeeded",
      runId,
      leadsSaved: leadIds.length,
      draftsCreated: draftIds.length,
      leadIds,
      draftIds,
      notice: `Saved ${leadIds.length} lead(s) and queued ${draftIds.length} draft(s) in Approvals (${discovery.mode}).`,
    };
  } catch (err) {
    const msg = sanitizeSingleLine(err instanceof Error ? err.message : "Lead Researcher run failed", 400);
    if (runId) {
      await sb
        .from("bot_runs")
        .update({
          status: "failed",
          finished_at: new Date().toISOString(),
          error: msg,
        })
        .eq("id", runId);
    }
    return {
      ok: false,
      status: "failed",
      runId,
      leadsSaved: leadIds.length,
      draftsCreated: draftIds.length,
      leadIds,
      draftIds,
      notice: msg,
    };
  }
}

export { runOutreachDrafterBot } from "./outreach-drafter";
export { runContentWriterBot } from "./content-writer";
export { runAnalystBot } from "./analyst";
