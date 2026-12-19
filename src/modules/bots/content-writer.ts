import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "../../lib/supabase/admin";
import { recordAudit } from "../../lib/audit";
import { sanitizeSingleLine, sanitizeText } from "../../lib/sanitize";
import { callClaude, checkSpendCaps, getActivePromptTemplate, type ClaudeModelTier } from "../ai/claude";
import { listRecentRejectionLessons } from "../approvals/service";
import {
  createContentDraft,
  repurposeUpdateToPlatforms,
  type ContentPlatform,
} from "../content/service";
import { compileKnowledgeContext } from "../knowledge/service";

/**
 * Content Writer AI Bot (least-privilege):
 * Allowed tools: read_knowledge, create_draft.
 * Turns company updates into LinkedIn, X, Instagram, Blog, and Newsletter drafts
 * inside Content Calendar + Approval Gate — NEVER publishes automatically.
 */
export async function runContentWriterBot(input: {
  updateText: string;
  title?: string | null;
  platforms?: ContentPlatform[];
  scheduledAt?: string | null;
  actorEmail?: string;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  status: "succeeded" | "paused_skipped" | "cap_blocked" | "failed";
  runId: string | null;
  itemsCreated: number;
  draftIds: string[];
  notice: string;
}> {
  const sb = input.sb || supabaseAdmin();
  const cleanUpdate = sanitizeText(input.updateText, 2000);
  if (!cleanUpdate) {
    return {
      ok: false,
      status: "failed",
      runId: null,
      itemsCreated: 0,
      draftIds: [],
      notice: "Update topic/text cannot be empty.",
    };
  }
  const platforms: ContentPlatform[] =
    input.platforms && input.platforms.length > 0
      ? input.platforms
      : ["linkedin", "x", "instagram", "newsletter"];

  const { data: bot } = await sb.from("bots").select("*").eq("slug", "content_writer").maybeSingle();
  const botId = bot?.id ? String(bot.id) : null;

  // 1. Respect paused status
  if (bot && bot.status === "paused") {
    let pausedRunId: string | null = null;
    if (botId) {
      const { data: r } = await sb
        .from("bot_runs")
        .insert({
          bot_id: botId,
          status: "paused_skipped",
          finished_at: new Date().toISOString(),
          input_summary: cleanUpdate.slice(0, 200),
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
      itemsCreated: 0,
      draftIds: [],
      notice: "Content Writer bot is paused — run skipped.",
    };
  }

  // 2. Enforce monthly USD spend caps
  const capStatus = await checkSpendCaps({
    botId,
    botName: bot?.name ? String(bot.name) : "Content Writer",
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
          input_summary: cleanUpdate.slice(0, 200),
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
      itemsCreated: 0,
      draftIds: [],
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
        input_summary: cleanUpdate.slice(0, 220),
      })
      .select("id")
      .single();
    if (runRow) runId = String(runRow.id);
  }

  let totalTokensIn = 0;
  let totalTokensOut = 0;
  let totalCostUsd = 0;
  const draftIds: string[] = [];

  try {
    const [{ text: knowledgeContext }, rejections, tpl] = await Promise.all([
      compileKnowledgeContext(sb),
      listRecentRejectionLessons(sb, 4),
      getActivePromptTemplate("content_writer", sb),
    ]);

    if (!process.env.ANTHROPIC_API_KEY?.trim()) {
      const rep = await repurposeUpdateToPlatforms({
        updateText: cleanUpdate,
        title: input.title,
        platforms,
        scheduledAt: input.scheduledAt,
        actorEmail: input.actorEmail || "content_writer",
        botRunId: runId,
        sb,
        fetchImpl: input.fetchImpl,
      });
      draftIds.push(...rep.draftIds);
    } else {
      const sourceUpdateId = crypto.randomUUID();
      const baseTitle = sanitizeSingleLine(input.title || "The Honey Palace Africa Update", 120);
      for (const platform of platforms) {
        const ai = await callClaude({
          botId,
          botName: "Content Writer",
          botSpendCapUsd: Number(bot?.spend_cap_usd || 10),
          modelTier: (bot?.model_tier as ClaudeModelTier) || "sonnet",
          system:
            tpl?.systemPrompt ||
            "You are the Content Writer bot for The Honey Palace Africa Ltd. Turn updates into platform-ready drafts using ONLY verified Knowledge Base facts. Never violate never-say rules or invent prices.",
          userPrompt: `Platform: ${platform}. Create one engaging post based on this verified brief.
${rejections.length ? `Rejection lessons:\n${rejections.join("\n")}\n` : ""}Knowledge:\n${knowledgeContext.slice(0, 2200)}
Output plain post copy only.`,
          untrustedContext: { update_brief: cleanUpdate },
          maxTokens: 450,
          kind: `content_writer_${platform}`,
          sb,
          fetchImpl: input.fetchImpl,
        });

        totalTokensIn += ai.tokensIn;
        totalTokensOut += ai.tokensOut;
        totalCostUsd += ai.costUsd;

        const copy =
          ai.ok && ai.text
            ? ai.text
            : `${baseTitle}\n\n${cleanUpdate}\n\n100% pure raw Ghanaian honey (FDA, GSA & Halal certified).`;

        const res = await createContentDraft({
          platform,
          type: platform === "newsletter" ? "newsletter" : platform === "blog" ? "blog" : "social_post",
          title: `${baseTitle} (${platform.toUpperCase()})`,
          body: copy,
          scheduledAt: input.scheduledAt || null,
          sourceUpdateId,
          createdBy: "content_writer",
          botRunId: runId,
          notifyExternal: false,
          sb,
          fetchImpl: input.fetchImpl,
        });
        draftIds.push(res.draftId);
      }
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
          output_ref: { items_created: draftIds.length, draft_ids: draftIds, platforms },
        })
        .eq("id", runId);
    }

    await recordAudit(
      {
        actorEmail: input.actorEmail || "bot:content_writer",
        actorType: input.actorEmail ? "user" : "bot",
        action: "content_created",
        entityType: "bot_run",
        entityId: runId,
        summary: `Content Writer queued ${draftIds.length} platform draft(s) in Approvals`,
        meta: { platforms, draft_ids: draftIds },
      },
      sb
    );

    return {
      ok: true,
      status: "succeeded",
      runId,
      itemsCreated: draftIds.length,
      draftIds,
      notice: `Content Writer queued ${draftIds.length} platform draft(s) in Content Calendar & Approvals.`,
    };
  } catch (err) {
    const errMsg = sanitizeSingleLine(err instanceof Error ? err.message : "Content Writer failed", 300);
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
      itemsCreated: draftIds.length,
      draftIds,
      notice: errMsg,
    };
  }
}
