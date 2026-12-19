import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "../../lib/supabase/admin";
import { recordAudit } from "../../lib/audit";
import { logger } from "../../lib/logger";
import { sanitizeSingleLine, sanitizeText } from "../../lib/sanitize";
import { enrollLeadInSequence, enrollLeadInTrackSequence } from "../../lib/sequences";
import { createNotification } from "../../lib/team";
import { createDraft, type DraftChannel } from "../approvals/service";
import { emitEvent } from "../events/bus";

export const WORKFLOW_TRIGGERS = [
  "new_lead",
  "score_change",
  "reply_received",
  "form_submit",
  "no_response_days",
  "stage_change",
  "webhook",
] as const;
export type WorkflowTrigger = (typeof WORKFLOW_TRIGGERS)[number];

export type WorkflowCondition = {
  field: "track" | "stage" | "temperature" | "source" | "score_gte" | "has_email" | "has_phone" | "marketing_consent";
  op: "eq" | "neq" | "gte" | "in";
  value: unknown;
};

export type WorkflowAction = {
  type:
    | "create_approval_draft"
    | "add_tag"
    | "assign_lead"
    | "create_task"
    | "notify_team"
    | "update_stage"
    | "enroll_sequence"
    | "outbound_webhook";
  config: Record<string, unknown>;
};

export type WorkflowDefinition = {
  conditions: WorkflowCondition[];
  actions: WorkflowAction[];
};

export type WorkflowRecord = {
  id: string;
  created_at: string;
  updated_at: string;
  name: string;
  description: string | null;
  status: "active" | "paused" | "draft";
  current_version: number;
  trigger_type: WorkflowTrigger;
  definition: WorkflowDefinition;
  created_by: string;
};

function isSafeWebhookUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    const h = u.hostname.toLowerCase();
    if (
      h === "localhost" ||
      h === "127.0.0.1" ||
      h === "::1" ||
      h.startsWith("10.") ||
      h.startsWith("192.168.") ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
      h.startsWith("169.254.") ||
      h.endsWith(".local")
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Creates or edits a workflow while preserving all prior versions in `workflow_versions`
 * and never deleting historical `workflow_runs`.
 */
export async function upsertWorkflow(input: {
  id?: string;
  name: string;
  description?: string | null;
  status?: "active" | "paused" | "draft";
  triggerType: WorkflowTrigger;
  definition: WorkflowDefinition;
  actorEmail: string;
  sb?: SupabaseClient;
}): Promise<{ workflow: WorkflowRecord; version: number }> {
  const sb = input.sb || supabaseAdmin();
  const cleanName = sanitizeSingleLine(input.name, 140);
  if (!cleanName) throw new Error("Workflow name is required.");
  const cleanDesc = input.description ? sanitizeSingleLine(input.description, 300) : null;
  const actor = sanitizeSingleLine(input.actorEmail, 160);

  let workflowRow: WorkflowRecord | null = null;
  let nextVersion = 1;

  if (input.id) {
    const { data: existing } = await sb.from("workflows").select("*").eq("id", input.id).maybeSingle();
    if (existing) {
      nextVersion = Number(existing.current_version || 1) + 1;
      const { data: updated, error } = await sb
        .from("workflows")
        .update({
          name: cleanName,
          description: cleanDesc,
          status: input.status || (existing.status as WorkflowRecord["status"]),
          trigger_type: input.triggerType,
          definition: input.definition,
          current_version: nextVersion,
        })
        .eq("id", input.id)
        .select("*")
        .single();
      if (error || !updated) throw error || new Error("Failed to update workflow.");
      workflowRow = updated as unknown as WorkflowRecord;
    }
  }

  if (!workflowRow) {
    const { data: inserted, error } = await sb
      .from("workflows")
      .insert({
        name: cleanName,
        description: cleanDesc,
        status: input.status || "active",
        trigger_type: input.triggerType,
        definition: input.definition,
        current_version: 1,
        created_by: actor,
      })
      .select("*")
      .single();
    if (error || !inserted) throw error || new Error("Failed to create workflow.");
    workflowRow = inserted as unknown as WorkflowRecord;
  }

  await sb.from("workflow_versions").insert({
    workflow_id: workflowRow.id,
    version: nextVersion,
    trigger_type: input.triggerType,
    definition: input.definition,
    created_by: actor,
  });

  await recordAudit(
    {
      actorEmail: actor,
      actorType: "user",
      action: "workflow_upsert",
      entityType: "workflow",
      entityId: workflowRow.id,
      summary: `Saved workflow "${cleanName}" v${nextVersion} (${workflowRow.status})`,
      meta: { version: nextVersion, trigger: input.triggerType },
    },
    sb
  );

  return { workflow: workflowRow, version: nextVersion };
}

export async function setWorkflowStatus(
  workflowId: string,
  status: "active" | "paused" | "draft",
  actorEmail: string,
  sbOverride?: SupabaseClient
): Promise<{ ok: true } | { ok: false; error: string }> {
  const sb = sbOverride || supabaseAdmin();
  const { error } = await sb.from("workflows").update({ status }).eq("id", workflowId);
  if (error) return { ok: false, error: "Failed to update workflow status." };

  await recordAudit(
    {
      actorEmail,
      actorType: "user",
      action: "workflow_upsert",
      entityType: "workflow",
      entityId: workflowId,
      summary: `Set workflow status to ${status}`,
      afterState: { status },
    },
    sb
  );
  return { ok: true };
}

export function evaluateWorkflowConditions(
  lead: Record<string, unknown> | null,
  conditions: WorkflowCondition[]
): boolean {
  if (!conditions || conditions.length === 0) return true;
  if (!lead) return false;

  for (const c of conditions) {
    let actual: unknown;
    switch (c.field) {
      case "track":
        actual = lead.track;
        break;
      case "stage":
        actual = lead.stage;
        break;
      case "temperature":
        actual = lead.temperature;
        break;
      case "source":
        actual = lead.source;
        break;
      case "score_gte":
        actual = Number(lead.score || 0);
        break;
      case "has_email":
        actual = Boolean(lead.email);
        break;
      case "has_phone":
        actual = Boolean(lead.phone);
        break;
      case "marketing_consent":
        actual = Boolean(lead.marketing_consent);
        break;
    }

    if (c.op === "eq" && actual !== c.value) return false;
    if (c.op === "neq" && actual === c.value) return false;
    if (c.op === "gte" && Number(actual || 0) < Number(c.value || 0)) return false;
    if (c.op === "in" && (!Array.isArray(c.value) || !c.value.includes(actual))) return false;
  }

  return true;
}

/**
 * Executes a single workflow run with sequential actions, Approval Gate enforcement
 * on any `create_approval_draft` action, and exponential backoff retry scheduling on errors.
 */
export async function executeWorkflow(input: {
  workflowId: string;
  triggerEvent: string;
  leadId?: string | null;
  payload?: Record<string, unknown>;
  existingRunId?: string;
  attempt?: number;
  now?: Date;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  runId: string;
  status: "succeeded" | "retrying" | "failed" | "skipped_paused";
  skippedByCondition?: boolean;
  error?: string;
}> {
  const sb = input.sb || supabaseAdmin();
  const now = input.now || new Date();
  const nowIso = now.toISOString();

  const { data: wf } = await sb.from("workflows").select("*").eq("id", input.workflowId).maybeSingle();
  if (!wf) throw new Error("Workflow not found.");

  const attempt = (input.attempt ?? 0) + 1;
  const maxAttempts = 3;

  // 1. Respect paused/draft workflow status immediately
  if (wf.status !== "active") {
    const { data: runRow } = await sb
      .from("workflow_runs")
      .insert({
        workflow_id: wf.id,
        workflow_version: Number(wf.current_version || 1),
        lead_id: input.leadId || null,
        trigger_event: sanitizeSingleLine(input.triggerEvent, 80),
        status: "skipped_paused",
        attempts: 0,
        max_attempts: maxAttempts,
        started_at: nowIso,
        finished_at: nowIso,
        action_results: [{ note: `Workflow status is ${wf.status}` }],
      })
      .select("id")
      .single();
    return {
      ok: true,
      runId: String(runRow?.id || ""),
      status: "skipped_paused",
    };
  }

  let runId = input.existingRunId || "";
  if (!runId) {
    const { data: runRow, error: insErr } = await sb
      .from("workflow_runs")
      .insert({
        workflow_id: wf.id,
        workflow_version: Number(wf.current_version || 1),
        lead_id: input.leadId || null,
        trigger_event: sanitizeSingleLine(input.triggerEvent, 80),
        status: "running",
        attempts: attempt,
        max_attempts: maxAttempts,
        started_at: nowIso,
      })
      .select("id")
      .single();
    if (insErr || !runRow) throw insErr || new Error("Failed to create workflow_runs row.");
    runId = String(runRow.id);
  } else {
    await sb
      .from("workflow_runs")
      .update({ status: "running", attempts: attempt })
      .eq("id", runId);
  }

  const def = (wf.definition || { conditions: [], actions: [] }) as WorkflowDefinition;
  const actionResults: Array<Record<string, unknown>> = [];

  try {
    let lead: Record<string, unknown> | null = null;
    if (input.leadId) {
      const { data } = await sb.from("leads").select("*").eq("id", input.leadId).maybeSingle();
      if (data) lead = data as Record<string, unknown>;
    }

    if (!evaluateWorkflowConditions(lead, def.conditions || [])) {
      await sb
        .from("workflow_runs")
        .update({
          status: "succeeded",
          finished_at: nowIso,
          action_results: [{ skipped: true, reason: "Conditions did not match" }],
        })
        .eq("id", runId);
      return { ok: true, runId, status: "succeeded", skippedByCondition: true };
    }

    for (const action of def.actions || []) {
      const cfg = action.config || {};
      switch (action.type) {
        case "create_approval_draft": {
          const channel = (String(cfg.channel || (lead?.email ? "email" : "whatsapp"))) as DraftChannel;
          const body = sanitizeText(
            String(cfg.body || "Hello from The Honey Palace Africa Ltd. Reply STOP anytime to opt out."),
            3000
          );
          const recipientAddress =
            channel === "email"
              ? lead?.email ? String(lead.email) : null
              : lead?.phone ? String(lead.phone) : null;
          const draft = await createDraft({
            entityType: "outreach",
            leadId: input.leadId || null,
            channel,
            recipientAddress,
            subject: cfg.subject ? sanitizeSingleLine(String(cfg.subject), 180) : `Workflow Follow-up (${String(wf.name)})`,
            body,
            createdBy: `workflow:${String(wf.name)}`,
            notifyExternal: false,
            sb,
            fetchImpl: input.fetchImpl,
          });
          actionResults.push({ type: action.type, draft_id: draft.id });
          break;
        }
        case "add_tag": {
          const tag = sanitizeSingleLine(String(cfg.tag || ""), 40);
          if (tag && lead && input.leadId) {
            const curTags = Array.isArray(lead.tags) ? (lead.tags as string[]) : [];
            const nextTags = Array.from(new Set([...curTags, tag]));
            await sb.from("leads").update({ tags: nextTags }).eq("id", input.leadId);
            actionResults.push({ type: action.type, tag });
          }
          break;
        }
        case "assign_lead": {
          const assignee = sanitizeSingleLine(String(cfg.assignee_email || ""), 160);
          if (assignee && input.leadId) {
            await sb.from("leads").update({ assigned_to: assignee }).eq("id", input.leadId);
            actionResults.push({ type: action.type, assigned_to: assignee });
          }
          break;
        }
        case "create_task": {
          if (input.leadId) {
            const title = sanitizeSingleLine(String(cfg.title || "Workflow follow-up task"), 200);
            const dueHours = Math.max(1, Number(cfg.due_hours || 24));
            await sb.from("lead_tasks").insert({
              lead_id: input.leadId,
              assignee_email: cfg.assignee_email ? String(cfg.assignee_email) : lead?.assigned_to ? String(lead.assigned_to) : null,
              title,
              due_at: new Date(now.getTime() + dueHours * 3_600_000).toISOString(),
              status: "open",
            });
            actionResults.push({ type: action.type, title });
          }
          break;
        }
        case "notify_team": {
          const recipientEmail = sanitizeSingleLine(String(cfg.recipient_email || lead?.assigned_to || ""), 160);
          if (recipientEmail) {
            await createNotification(
              {
                recipientEmail,
                kind: "task_due",
                title: sanitizeSingleLine(String(cfg.title || `Workflow: ${String(wf.name)}`), 160),
                body: sanitizeSingleLine(String(cfg.message || "Triggered workflow notification"), 300),
                leadId: input.leadId || null,
              },
              sb
            );
            actionResults.push({ type: action.type, recipientEmail });
          }
          break;
        }
        case "update_stage": {
          const stage = sanitizeSingleLine(String(cfg.stage || ""), 40);
          if (stage && input.leadId) {
            await sb.from("leads").update({ stage }).eq("id", input.leadId);
            actionResults.push({ type: action.type, stage });
          }
          break;
        }
        case "enroll_sequence": {
          if (input.leadId) {
            if (cfg.sequence_id) {
              const r = await enrollLeadInSequence(input.leadId, String(cfg.sequence_id), { now, sb });
              actionResults.push({ type: action.type, enrolled: r.enrolled });
            } else if (lead?.track) {
              const r = await enrollLeadInTrackSequence(input.leadId, String(lead.track), { now, sb });
              actionResults.push({ type: action.type, enrolled: r.enrolled });
            }
          }
          break;
        }
        case "outbound_webhook": {
          const targetUrl = String(cfg.url || "").trim();
          if (!isSafeWebhookUrl(targetUrl)) {
            throw new Error("Unsafe or invalid outbound webhook URL.");
          }
          const payloadStr = JSON.stringify({
            workflow_id: wf.id,
            workflow_version: wf.current_version,
            trigger_event: input.triggerEvent,
            lead_id: input.leadId || null,
            payload: input.payload || {},
          });
          const headers: Record<string, string> = { "Content-Type": "application/json" };
          const secret = process.env.AUTOMATION_WEBHOOK_SECRET?.trim();
          if (secret) {
            headers["x-automation-signature"] = `sha256=${createHmac("sha256", secret).update(payloadStr).digest("hex")}`;
          }
          const doFetch = input.fetchImpl || fetch;
          const res = await doFetch(targetUrl, {
            method: "POST",
            headers,
            body: payloadStr,
            signal: AbortSignal.timeout(8000),
          });
          if (!res.ok) {
            throw new Error(`Outbound webhook returned HTTP ${res.status}`);
          }
          actionResults.push({ type: action.type, status: res.status });
          break;
        }
      }
    }

    await sb
      .from("workflow_runs")
      .update({
        status: "succeeded",
        finished_at: nowIso,
        action_results: actionResults,
        error: null,
      })
      .eq("id", runId);

    await recordAudit(
      {
        actorEmail: "system:workflow",
        actorType: "system",
        action: "workflow_run",
        entityType: "workflow_run",
        entityId: runId,
        summary: `Workflow "${String(wf.name)}" v${wf.current_version} succeeded (${actionResults.length} action(s))`,
        meta: { workflow_id: wf.id, lead_id: input.leadId || null },
      },
      sb
    );

    return { ok: true, runId, status: "succeeded" };
  } catch (err) {
    const errMsg = sanitizeSingleLine(err instanceof Error ? err.message : "Workflow action failed", 400);
    const shouldRetry = attempt < maxAttempts;
    const backoffMs = Math.pow(2, attempt) * 60_000;
    const nextRetryAt = shouldRetry ? new Date(now.getTime() + backoffMs).toISOString() : null;
    const nextStatus = shouldRetry ? "retrying" : "failed";

    await sb
      .from("workflow_runs")
      .update({
        status: nextStatus,
        attempts: attempt,
        next_retry_at: nextRetryAt,
        finished_at: shouldRetry ? null : nowIso,
        action_results: actionResults,
        error: errMsg,
      })
      .eq("id", runId);

    if (!shouldRetry) {
      await emitEvent(
        {
          eventName: "workflow.failed",
          entityType: "workflow_run",
          entityId: runId,
          payload: { workflow_id: wf.id, error: errMsg, attempts: attempt },
          actorType: "system",
        },
        { sb }
      );
    }

    logger.warn("workflow.action_failed", { workflow_id: wf.id, run_id: runId, attempt, status: nextStatus, error: errMsg });

    return { ok: false, runId, status: nextStatus, error: errMsg };
  }
}

/** Triggers all active workflows matching `triggerType`. */
export async function triggerWorkflowsForEvent(input: {
  triggerType: WorkflowTrigger;
  leadId?: string | null;
  payload?: Record<string, unknown>;
  now?: Date;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
}): Promise<{ triggered: number; runIds: string[] }> {
  const sb = input.sb || supabaseAdmin();
  const { data: wfs } = await sb
    .from("workflows")
    .select("id")
    .eq("trigger_type", input.triggerType)
    .eq("status", "active");

  const runIds: string[] = [];
  for (const wf of wfs || []) {
    const res = await executeWorkflow({
      workflowId: String(wf.id),
      triggerEvent: input.triggerType,
      leadId: input.leadId,
      payload: input.payload,
      now: input.now,
      sb,
      fetchImpl: input.fetchImpl,
    });
    if (res.runId) runIds.push(res.runId);
  }
  return { triggered: runIds.length, runIds };
}

/** Retries all due workflow runs in `retrying` state with `next_retry_at <= now`. */
export async function retryDueWorkflowRuns(opts: {
  now?: Date;
  limit?: number;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
} = {}): Promise<{ processed: number; succeeded: number; retrying: number; failed: number }> {
  const sb = opts.sb || supabaseAdmin();
  const now = opts.now || new Date();
  const nowIso = now.toISOString();

  const { data: dueRuns } = await sb
    .from("workflow_runs")
    .select("*")
    .eq("status", "retrying")
    .lte("next_retry_at", nowIso)
    .order("next_retry_at", { ascending: true })
    .limit(opts.limit || 20);

  const summary = { processed: 0, succeeded: 0, retrying: 0, failed: 0 };
  for (const run of dueRuns || []) {
    summary.processed++;
    const res = await executeWorkflow({
      workflowId: String(run.workflow_id),
      triggerEvent: String(run.trigger_event || "retry"),
      leadId: run.lead_id ? String(run.lead_id) : null,
      existingRunId: String(run.id),
      attempt: Number(run.attempts || 1),
      now,
      sb,
      fetchImpl: opts.fetchImpl,
    });
    if (res.status === "succeeded") summary.succeeded++;
    else if (res.status === "retrying") summary.retrying++;
    else summary.failed++;
  }
  return summary;
}
