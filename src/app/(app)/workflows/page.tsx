import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { sanitizeSingleLine } from "@/lib/sanitize";
import WorkflowsClient, { type WorkflowRunRow, type WorkflowUiRow } from "@/components/WorkflowsClient";

export default async function WorkflowsPage() {
  const staff = await requireStaff();
  if (!staff) redirect("/login");

  const sb = supabaseAdmin();
  const [wfRes, runsRes] = await Promise.all([
    sb.from("workflows").select("*").order("created_at", { ascending: false }).limit(50),
    sb.from("workflow_runs").select("*").order("started_at", { ascending: false }).limit(60),
  ]);

  const workflows: WorkflowUiRow[] = (wfRes.data || []).map((w) => ({
    id: String(w.id),
    name: sanitizeSingleLine(w.name, 140),
    description: w.description ? sanitizeSingleLine(w.description, 300) : null,
    status: String(w.status) as WorkflowUiRow["status"],
    current_version: Number(w.current_version || 1),
    trigger_type: String(w.trigger_type),
    definition: (w.definition && typeof w.definition === "object"
      ? w.definition
      : { conditions: [], actions: [] }) as WorkflowUiRow["definition"],
  }));

  const wfNameMap = new Map(workflows.map((w) => [w.id, w.name]));
  const runs: WorkflowRunRow[] = (runsRes.data || []).map((r) => ({
    id: String(r.id),
    workflow_id: String(r.workflow_id),
    workflow_name: wfNameMap.get(String(r.workflow_id)) || "Workflow",
    workflow_version: Number(r.workflow_version || 1),
    trigger_event: sanitizeSingleLine(r.trigger_event, 80),
    status: sanitizeSingleLine(r.status, 30),
    attempts: Number(r.attempts || 0),
    error: r.error ? sanitizeSingleLine(r.error, 300) : null,
    started_at: String(r.started_at),
  }));

  return <WorkflowsClient initialWorkflows={workflows} initialRuns={runs} canWrite={staff.role !== "viewer"} />;
}
