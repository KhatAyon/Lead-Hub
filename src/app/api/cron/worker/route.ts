import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getRequestId, logger } from "@/lib/logger";
import { processPendingJobs } from "@/modules/jobs/queue";
import { runLeadResearcherBot, runOutreachDrafterBot, runContentWriterBot, runAnalystBot } from "@/modules/bots/runner";
import { sendApprovedDraftsQueue } from "@/modules/messaging/adapter";
import { publishDueScheduledContent, type ContentPlatform } from "@/modules/content/service";
import { retryDueWorkflowRuns } from "@/modules/workflows/engine";
import { processMeetingReminders } from "@/modules/conversion/service";
import type { DraftChannel } from "@/modules/approvals/service";
import type { Track } from "@/lib/knowledge";

export const dynamic = "force-dynamic";

function verifyCronSecret(req: Request): { ok: true } | { ok: false; status: 401 | 503; error: string } {
  const expected = process.env.CRON_SECRET?.trim();
  if (!expected) {
    return { ok: false, status: 503, error: "CRON_SECRET is not configured" };
  }

  const authHeader = req.headers.get("authorization")?.trim() || "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  const provided = bearer || req.headers.get("x-cron-secret")?.trim() || "";

  if (!provided || provided.length !== expected.length) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  if (!timingSafeEqual(Buffer.from(provided), Buffer.from(expected))) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  return { ok: true };
}

async function handleWorker(req: Request) {
  const requestId = getRequestId(req);
  const auth = verifyCronSecret(req);
  if (!auth.ok) {
    logger.warn("cron.worker.rejected", { status: auth.status }, requestId);
    return NextResponse.json({ error: auth.error }, { status: auth.status, headers: { "x-request-id": requestId } });
  }

  const jobsSummary = await processPendingJobs({
    handlers: {
      lead_researcher_run: async (payload) => {
        await runLeadResearcherBot({
          brief: typeof payload.brief === "string" ? payload.brief : undefined,
          track: typeof payload.track === "string" ? (payload.track as Track) : "horeca",
          location: typeof payload.location === "string" ? payload.location : "Accra, Ghana",
        });
      },
      outreach_drafter_run: async (payload) => {
        await runOutreachDrafterBot({
          goal: typeof payload.goal === "string" ? payload.goal : undefined,
          channel: typeof payload.channel === "string" ? (payload.channel as DraftChannel) : undefined,
          maxLeads: typeof payload.maxLeads === "number" ? payload.maxLeads : 5,
        });
      },
      send_approved_drafts: async (payload) => {
        await sendApprovedDraftsQueue({
          limit: typeof payload.limit === "number" ? payload.limit : 25,
          dryRun: typeof payload.dryRun === "boolean" ? payload.dryRun : undefined,
        });
      },
      content_writer_run: async (payload) => {
        await runContentWriterBot({
          updateText: typeof payload.updateText === "string" ? payload.updateText : "Pure raw Ghanaian honey update",
          title: typeof payload.title === "string" ? payload.title : undefined,
          platforms: Array.isArray(payload.platforms) ? (payload.platforms as ContentPlatform[]) : undefined,
        });
      },
      publish_scheduled_content: async (payload) => {
        await publishDueScheduledContent({
          dryRun: typeof payload.dryRun === "boolean" ? payload.dryRun : undefined,
        });
      },
      retry_failed_workflows: async () => {
        await retryDueWorkflowRuns({});
      },
      analyst_weekly_report: async (payload) => {
        await runAnalystBot({ type: payload.type === "monthly" ? "monthly" : "weekly" });
      },
      meeting_reminders: async () => {
        await processMeetingReminders({});
      },
    },
  });

  const url = new URL(req.url);
  let researcherSummary = null;
  if (url.searchParams.get("run_researcher") === "true") {
    researcherSummary = await runLeadResearcherBot({});
  }
  let outreachSummary = null;
  if (url.searchParams.get("dispatch_approved") === "true") {
    outreachSummary = await sendApprovedDraftsQueue({});
  }
  let contentSummary = null;
  if (url.searchParams.get("publish_content") === "true") {
    contentSummary = await publishDueScheduledContent({});
  }
  let workflowRetrySummary = null;
  if (url.searchParams.get("retry_workflows") === "true") {
    workflowRetrySummary = await retryDueWorkflowRuns({});
  }
  let reportSummary = null;
  if (url.searchParams.get("run_weekly_report") === "true") {
    reportSummary = await runAnalystBot({ type: "weekly" });
  }
  let remindersSummary = null;
  if (url.searchParams.get("run_meeting_reminders") === "true") {
    remindersSummary = await processMeetingReminders({});
  }

  logger.info(
    "cron.worker.completed",
    {
      ...jobsSummary,
      ran_researcher: Boolean(researcherSummary),
      dispatched_outreach: Boolean(outreachSummary),
      published_content: Boolean(contentSummary),
      retried_workflows: Boolean(workflowRetrySummary),
      ran_weekly_report: Boolean(reportSummary),
      ran_reminders: Boolean(remindersSummary),
    },
    requestId
  );
  return NextResponse.json(
    {
      ok: true,
      jobs: jobsSummary,
      researcher: researcherSummary,
      outreach: outreachSummary,
      content: contentSummary,
      workflows: workflowRetrySummary,
      report: reportSummary,
      reminders: remindersSummary,
      request_id: requestId,
    },
    { headers: { "Cache-Control": "no-store", "x-request-id": requestId } }
  );
}

export async function GET(req: Request) {
  return handleWorker(req);
}

export async function POST(req: Request) {
  return handleWorker(req);
}
