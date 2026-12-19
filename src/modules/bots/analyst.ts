import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "../../lib/supabase/admin";
import { recordAudit } from "../../lib/audit";
import { sanitizeSingleLine } from "../../lib/sanitize";
import { createNotification } from "../../lib/team";
import { callClaude, checkSpendCaps, getActivePromptTemplate, type ClaudeModelTier } from "../ai/claude";
import { emitEvent } from "../events/bus";
import {
  compilePeriodMetrics,
  deliverReportNotification,
  type ReconciledReportMetrics,
  type SavedReportRecord,
} from "../reports/service";

function buildDeterministicExecutiveSummary(type: "weekly" | "monthly", m: ReconciledReportMetrics): string {
  const topChannel = m.channels[0] ? `${m.channels[0].source} (${m.channels[0].leads} leads)` : "direct";
  return `${type === "weekly" ? "Weekly" : "Monthly"} reconciled summary: ${m.funnel.leads} new leads captured (${m.funnel.contacted} contacted, ${m.funnel.replied} replied, ${m.funnel.meetings} meetings, ${m.funnel.proposals} proposals, ${m.funnel.wonDeals} won deals worth GHS ${m.funnel.revenueGhs.toLocaleString(
    "en-GH"
  )}). Outbound sent ${m.campaigns.outboundSent} messages with ${m.campaigns.inboundReplies} replies (${m.campaigns.replyRatePct}% reply rate). Top acquisition source: ${topChannel}. AI spend for the period: $${m.costs.aiSpendUsd.toFixed(
    4
  )} (CPL $${m.costs.cplUsd.toFixed(4)}, CAC $${m.costs.cacUsd.toFixed(4)}). Social posts published: ${m.social.publishedPosts}; web lead magnets delivered: ${m.web.leadMagnetsDelivered}.`;
}

/**
 * Marketing Analyst AI Bot:
 * Queries raw tables via `compilePeriodMetrics`, summarizes with Claude Sonnet (or exact fallback),
 * persists to `reports`, notifies admins automatically, and logs `bot_runs` + `audit_log`.
 */
export async function runAnalystBot(input: {
  type?: "weekly" | "monthly";
  periodStart?: Date;
  periodEnd?: Date;
  actorEmail?: string;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
} = {}): Promise<{
  ok: boolean;
  status: "succeeded" | "paused_skipped" | "cap_blocked" | "failed";
  runId: string | null;
  report?: SavedReportRecord;
  notice: string;
}> {
  const sb = input.sb || supabaseAdmin();
  const type: "weekly" | "monthly" = input.type || "weekly";
  const periodEnd = input.periodEnd || new Date();
  const days = type === "monthly" ? 30 : 7;
  const periodStart = input.periodStart || new Date(periodEnd.getTime() - days * 86_400_000);

  const { data: bot } = await sb.from("bots").select("*").eq("slug", "analyst").maybeSingle();
  const botId = bot?.id ? String(bot.id) : null;

  if (bot && bot.status === "paused") {
    let pausedRunId: string | null = null;
    if (botId) {
      const { data: r } = await sb
        .from("bot_runs")
        .insert({
          bot_id: botId,
          status: "paused_skipped",
          finished_at: new Date().toISOString(),
          input_summary: `${type} performance report`,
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
      notice: "Analyst bot is paused — report skipped.",
    };
  }

  const capStatus = await checkSpendCaps({
    botId,
    botName: bot?.name ? String(bot.name) : "Analyst",
    botSpendCapUsd: bot?.spend_cap_usd ? Number(bot.spend_cap_usd) : 10,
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
          input_summary: `${type} performance report`,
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
      notice: capStatus.reason || "Monthly AI spending cap reached.",
    };
  }

  let runId: string | null = null;
  if (botId) {
    const { data: runRow } = await sb
      .from("bot_runs")
      .insert({
        bot_id: botId,
        status: "running",
        model: bot?.model ? String(bot.model) : "claude-sonnet-5-5",
        input_summary: `${type} report (${periodStart.toISOString().slice(0, 10)}..${periodEnd.toISOString().slice(0, 10)})`,
      })
      .select("id")
      .single();
    if (runRow) runId = String(runRow.id);
  }

  let tokensIn = 0;
  let tokensOut = 0;
  let costUsd = 0;

  try {
    const metrics = await compilePeriodMetrics({ periodStart, periodEnd, sb });
    let summary = buildDeterministicExecutiveSummary(type, metrics);

    if (process.env.ANTHROPIC_API_KEY?.trim()) {
      const tpl = await getActivePromptTemplate("weekly_analyst", sb);
      const ai = await callClaude({
        botId,
        botName: "Analyst",
        botSpendCapUsd: Number(bot?.spend_cap_usd || 10),
        modelTier: (bot?.model_tier as ClaudeModelTier) || "sonnet",
        system:
          tpl?.systemPrompt ||
          "You are the Marketing Analyst bot. Summarise verified funnel, reply, spend, and conversion metrics accurately without inventing any figures.",
        userPrompt: `Period: ${type} (${periodStart.toISOString().slice(0, 10)} to ${periodEnd.toISOString().slice(0, 10)})\nMetrics JSON:\n${JSON.stringify(
          metrics
        )}\nWrite a concise 4-5 sentence executive summary quoting exact numbers.`,
        maxTokens: 320,
        kind: `analyst_${type}_report`,
        sb,
        fetchImpl: input.fetchImpl,
      });
      if (ai.ok && ai.text) {
        summary = ai.text;
        tokensIn = ai.tokensIn;
        tokensOut = ai.tokensOut;
        costUsd = ai.costUsd;
      }
    }

    const title = `${type === "weekly" ? "Weekly" : "Monthly"} Marketing & Conversion Report (${periodEnd
      .toISOString()
      .slice(0, 10)})`;

    const { data: inserted, error } = await sb
      .from("reports")
      .insert({
        type,
        period_start: periodStart.toISOString(),
        period_end: periodEnd.toISOString(),
        title,
        summary,
        data: metrics,
        generated_by: input.actorEmail ? `user:${input.actorEmail}` : "analyst",
        bot_run_id: runId,
      })
      .select("*")
      .single();

    if (error || !inserted) throw error || new Error("Failed to save report.");

    const reportRecord: SavedReportRecord = {
      id: String(inserted.id),
      created_at: String(inserted.created_at),
      type,
      period_start: String(inserted.period_start),
      period_end: String(inserted.period_end),
      title: String(inserted.title),
      summary: String(inserted.summary),
      data: metrics,
      generated_by: String(inserted.generated_by),
      delivered_at: null,
      delivery_channels: [],
    };

    const channels = await deliverReportNotification(reportRecord, input.fetchImpl);
    const nowIso = new Date().toISOString();
    await sb
      .from("reports")
      .update({ delivered_at: nowIso, delivery_channels: channels })
      .eq("id", reportRecord.id);
    reportRecord.delivered_at = nowIso;
    reportRecord.delivery_channels = channels;

    // Notify admins in-app
    try {
      const { data: admins } = await sb
        .from("admin_users")
        .select("email")
        .in("role", ["admin", "manager"])
        .eq("active", true)
        .limit(10);
      for (const a of admins || []) {
        await createNotification(
          {
            recipientEmail: String(a.email),
            kind: "task_due",
            title,
            body: summary.slice(0, 180),
          },
          sb
        ).catch(() => {});
      }
    } catch {
      // non-fatal
    }

    if (runId) {
      await sb
        .from("bot_runs")
        .update({
          status: "succeeded",
          finished_at: nowIso,
          tokens_in: tokensIn,
          tokens_out: tokensOut,
          cost_usd: Math.round(costUsd * 1_000_000) / 1_000_000,
          output_ref: { report_id: reportRecord.id, leads: metrics.funnel.leads, won: metrics.funnel.wonDeals },
        })
        .eq("id", runId);
    }

    await recordAudit(
      {
        actorEmail: input.actorEmail || "bot:analyst",
        actorType: input.actorEmail ? "user" : "bot",
        action: "report_generated",
        entityType: "report",
        entityId: reportRecord.id,
        summary: `Generated & delivered ${type} report (${channels.join(", ")})`,
        meta: { leads: metrics.funnel.leads, revenue_ghs: metrics.funnel.revenueGhs },
      },
      sb
    );

    await emitEvent(
      {
        eventName: "report.generated",
        entityType: "report",
        entityId: reportRecord.id,
        payload: { type, channels },
        actorType: input.actorEmail ? "user" : "bot",
      },
      { sb }
    );

    return {
      ok: true,
      status: "succeeded",
      runId,
      report: reportRecord,
      notice: `Generated ${title} and delivered via ${channels.join(", ")}.`,
    };
  } catch (err) {
    const errMsg = sanitizeSingleLine(err instanceof Error ? err.message : "Analyst run failed", 300);
    if (runId) {
      await sb
        .from("bot_runs")
        .update({ status: "failed", finished_at: new Date().toISOString(), error: errMsg })
        .eq("id", runId);
    }
    return { ok: false, status: "failed", runId, notice: errMsg };
  }
}
