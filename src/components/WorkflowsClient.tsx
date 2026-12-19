"use client";

import { useState, useTransition } from "react";
import {
  retryWorkflowRunsAction,
  runWorkflowTestAction,
  toggleWorkflowStatusAction,
  upsertWorkflowAction,
} from "@/app/actions";
import { when } from "@/lib/format";
import type { WorkflowCondition, WorkflowAction, WorkflowTrigger } from "@/modules/workflows/engine";
import { TablePager, useTablePagination } from "./PaginatedTable";

const WORKFLOW_TRIGGERS: WorkflowTrigger[] = [
  "new_lead",
  "score_change",
  "reply_received",
  "form_submit",
  "no_response_days",
  "stage_change",
  "webhook",
];

export type WorkflowUiRow = {
  id: string;
  name: string;
  description: string | null;
  status: "active" | "paused" | "draft";
  current_version: number;
  trigger_type: string;
  definition: { conditions: WorkflowCondition[]; actions: WorkflowAction[] };
};

export type WorkflowRunRow = {
  id: string;
  workflow_id: string;
  workflow_name: string;
  workflow_version: number;
  trigger_event: string;
  status: string;
  attempts: number;
  error: string | null;
  started_at: string;
};

export default function WorkflowsClient({
  initialWorkflows,
  initialRuns,
  canWrite,
}: {
  initialWorkflows: WorkflowUiRow[];
  initialRuns: WorkflowRunRow[];
  canWrite: boolean;
}) {
  const [workflows, setWorkflows] = useState<WorkflowUiRow[]>(initialWorkflows);
  const [runs] = useState<WorkflowRunRow[]>(initialRuns);
  const [name, setName] = useState("Hot HoReCa Lead Triage");
  const [description, setDescription] = useState("Auto-tag hot HoReCa leads, queue an approval draft, and notify the sales line.");
  const [triggerType, setTriggerType] = useState<WorkflowTrigger>("new_lead");
  const [condField, setCondField] = useState<WorkflowCondition["field"]>("track");
  const [condVal, setCondVal] = useState("horeca");
  const [actionType, setActionType] = useState<WorkflowAction["type"]>("create_approval_draft");
  const [actionParam, setActionParam] = useState("Hello! Ready for our 25L raw Ghanaian honey rate card? Reply STOP to opt out.");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();
  const runsPager = useTablePagination(runs, 10);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setMsg("");
    const conditions: WorkflowCondition[] = condVal
      ? [{ field: condField, op: condField === "score_gte" ? "gte" : "eq", value: condField === "score_gte" ? Number(condVal) : condVal }]
      : [];
    const config: Record<string, unknown> =
      actionType === "create_approval_draft"
        ? { body: actionParam }
        : actionType === "add_tag"
          ? { tag: actionParam }
          : actionType === "outbound_webhook"
            ? { url: actionParam }
            : { title: actionParam };

    start(async () => {
      const res = await upsertWorkflowAction({
        name,
        description,
        status: "active",
        triggerType,
        definition: { conditions, actions: [{ type: actionType, config }] },
      });
      if (res.ok) {
        setMsg(`Saved workflow "${res.workflow.name}" (v${res.version}). Reload to refresh run history.`);
        setWorkflows((prev) => [
          {
            id: res.workflow.id,
            name: res.workflow.name,
            description: res.workflow.description,
            status: res.workflow.status,
            current_version: res.version,
            trigger_type: res.workflow.trigger_type,
            definition: res.workflow.definition,
          },
          ...prev,
        ]);
      }
    });
  };

  const handleToggle = (w: WorkflowUiRow) => {
    const next = w.status === "active" ? "paused" : "active";
    start(async () => {
      const res = await toggleWorkflowStatusAction(w.id, next);
      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }
      setWorkflows((prev) => prev.map((x) => (x.id === w.id ? { ...x, status: next } : x)));
      setMsg(`Workflow "${w.name}" is now ${next}.`);
    });
  };

  const handleTest = (id: string) => {
    setErr("");
    setMsg("");
    start(async () => {
      const res = await runWorkflowTestAction(id, null);
      if ("error" in res && res.error) setErr(res.error);
      else if ("status" in res) setMsg(`Workflow test finished: ${res.status}`);
    });
  };

  const handleRetryAll = () => {
    start(async () => {
      const res = await retryWorkflowRunsAction();
      setMsg(`Retried due workflows: ${res.succeeded} succeeded, ${res.retrying} retrying, ${res.failed} failed.`);
    });
  };

  return (
    <>
      <div className="greeting-banner">
        <div>
          <h1>Automation Workflows Builder</h1>
          <p className="muted" style={{ margin: 0 }}>
            Trigger → Condition → Action builder with version history, instant pause controls, Zapier/n8n/Make webhooks, and backoff retry error view.
          </p>
        </div>
        <span className="live-badge">{workflows.filter((w) => w.status === "active").length} Active Workflows</span>
      </div>

      {err && <div className="alert" role="alert">{err}</div>}
      {msg && <div className="card-white" role="status" style={{ marginBottom: 14, borderColor: "#000000", fontWeight: 600 }}>{msg}</div>}

      <div className="grid g2" style={{ marginBottom: 16 }}>
        <form className="card" onSubmit={handleSave}>
          <h2>Visual Trigger → Condition → Action Builder</h2>
          <label htmlFor="wf-name">Workflow Name</label>
          <input id="wf-name" required value={name} onChange={(e) => setName(e.target.value)} />
          <label htmlFor="wf-desc">Description</label>
          <input id="wf-desc" value={description} onChange={(e) => setDescription(e.target.value)} />

          <div className="card-white" style={{ marginTop: 10, padding: 10 }}>
            <div className="small" style={{ fontWeight: 700, marginBottom: 4 }}>1. TRIGGER</div>
            <select aria-label="Trigger type" value={triggerType} onChange={(e) => setTriggerType(e.target.value as WorkflowTrigger)}>
              {WORKFLOW_TRIGGERS.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>

            <div className="small" style={{ fontWeight: 700, marginTop: 10, marginBottom: 4 }}>2. CONDITION</div>
            <div className="row" style={{ gap: 6 }}>
              <select aria-label="Condition field" value={condField} onChange={(e) => setCondField(e.target.value as WorkflowCondition["field"])} style={{ width: 150 }}>
                <option value="track">track ==</option>
                <option value="stage">stage ==</option>
                <option value="temperature">temperature ==</option>
                <option value="score_gte">score &gt;=</option>
              </select>
              <input aria-label="Condition value" value={condVal} onChange={(e) => setCondVal(e.target.value)} style={{ flex: 1 }} />
            </div>

            <div className="small" style={{ fontWeight: 700, marginTop: 10, marginBottom: 4 }}>3. ACTION (Approval-Safe)</div>
            <select aria-label="Action type" value={actionType} onChange={(e) => setActionType(e.target.value as WorkflowAction["type"])}>
              <option value="create_approval_draft">Queue Message Draft in Approvals</option>
              <option value="add_tag">Add Tag</option>
              <option value="create_task">Create Follow-up Task</option>
              <option value="notify_team">Notify Team</option>
              <option value="enroll_sequence">Enrol in Track Sequence</option>
              <option value="outbound_webhook">Outbound Webhook (Zapier / n8n / Make)</option>
            </select>
            <input aria-label="Action value" value={actionParam} onChange={(e) => setActionParam(e.target.value)} style={{ marginTop: 6 }} />
          </div>

          <p style={{ marginBottom: 0 }}>
            {canWrite && (
              <button type="submit" className="btn" disabled={pending}>
                Save New Workflow / Version
              </button>
            )}
          </p>
        </form>

        <div className="card">
          <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
            <h2 style={{ margin: 0 }}>Active &amp; Versioned Workflows ({workflows.length})</h2>
          </div>
          <div className="grid" style={{ gap: 10 }}>
            {workflows.map((w) => (
              <div key={w.id} className="card-white">
                <div className="row" style={{ justifyContent: "space-between", marginBottom: 4 }}>
                  <div className="row" style={{ gap: 6 }}>
                    <span className={`pill ${w.status === "active" ? "won" : "cold"}`}>{w.status}</span>
                    <span className="pill">v{w.current_version}</span>
                    <span className="mono small">{w.trigger_type}</span>
                  </div>
                  {canWrite && (
                    <div className="row" style={{ gap: 6 }}>
                      <button type="button" className="btn ghost" style={{ padding: "3px 8px", fontSize: 12 }} disabled={pending} onClick={() => handleToggle(w)}>
                        {w.status === "active" ? "Pause" : "Activate"}
                      </button>
                      <button type="button" className="btn ghost" style={{ padding: "3px 8px", fontSize: 12 }} disabled={pending} onClick={() => handleTest(w.id)}>
                        Test Run
                      </button>
                    </div>
                  )}
                </div>
                <div style={{ fontWeight: 700 }}>{w.name}</div>
                {w.description && <div className="small muted">{w.description}</div>}
              </div>
            ))}
            {workflows.length === 0 && <div className="small muted">No workflows defined yet. Build one on the left.</div>}
          </div>
        </div>
      </div>

      {/* Retry & Error View */}
      <div className="card">
        <div className="row" style={{ justifyContent: "space-between", marginBottom: 10 }}>
          <h2 style={{ margin: 0 }}>Workflow Run History &amp; Retry Queue ({runs.length})</h2>
          {canWrite && (
            <button type="button" className="btn ghost" disabled={pending} onClick={handleRetryAll}>
              Retry Failed / Retrying Runs Now
            </button>
          )}
        </div>
        <div className="tablewrap">
          <table>
            <thead>
              <tr><th>Time</th><th>Workflow (Version)</th><th>Trigger</th><th>Status</th><th>Attempts</th><th>Error</th></tr>
            </thead>
            <tbody>
              {runsPager.pageItems.map((r) => (
                <tr key={r.id}>
                  <td className="small muted">{when(r.started_at)}</td>
                  <td className="small" style={{ fontWeight: 700 }}>{r.workflow_name} (v{r.workflow_version})</td>
                  <td className="mono small">{r.trigger_event}</td>
                  <td><span className={`pill ${r.status === "succeeded" ? "won" : r.status === "retrying" ? "warm" : r.status === "failed" ? "hot" : "cold"}`}>{r.status}</span></td>
                  <td className="mono small">{r.attempts}</td>
                  <td className="small muted" title={r.error || undefined}>{r.error || "—"}</td>
                </tr>
              ))}
              {runs.length === 0 && (
                <tr><td colSpan={6} className="small muted">No workflow runs executed yet.</td></tr>
              )}
            </tbody>
          </table>
          <TablePager
            page={runsPager.page}
            totalPages={runsPager.totalPages}
            totalItems={runs.length}
            startIndex={runsPager.startIndex}
            endIndex={runsPager.endIndex}
            onPageChange={runsPager.setPage}
          />
        </div>
      </div>
    </>
  );
}
