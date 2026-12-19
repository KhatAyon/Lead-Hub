"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { moveStage } from "@/app/actions";
import { ghs, STAGES, trackLabel } from "@/lib/format";
import EmptyState from "./EmptyState";

export type KanbanCardItem = {
  id: string;
  name: string;
  company: string | null;
  phone?: string | null;
  track: string;
  stage: string;
  temperature: string;
  score: number;
  est_value_ghs: number;
  ai_next_action: string | null;
  next_followup_at?: string | null;
  due_date?: string | null;
  next_action_label?: string | null;
  assigned_to: string | null;
  sla_overdue: boolean;
  sla_label: string;
};

export default function KanbanBoard({
  initialLeads,
  onMoveStage,
}: {
  initialLeads: KanbanCardItem[];
  onMoveStage?: (leadId: string, nextStage: string, lostReason?: string) => void;
}) {
  const [leads, setLeads] = useState<KanbanCardItem[]>(initialLeads);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverStage, setDragOverStage] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [, start] = useTransition();

  useEffect(() => {
    setLeads(initialLeads);
  }, [initialLeads]);

  const applyStageChange = (leadId: string, nextStage: string) => {
    const current = leads.find((l) => l.id === leadId);
    if (!current || current.stage === nextStage) return;

    let lostReason: string | undefined;
    if (nextStage === "lost") {
      lostReason = prompt("Why was this lead lost? (optional)") || undefined;
    }

    if (onMoveStage) {
      onMoveStage(leadId, nextStage, lostReason);
      return;
    }

    const previousStage = current.stage;
    setErr("");
    // Optimistic UI update (zero layout shift)
    setLeads((prev) => prev.map((l) => (l.id === leadId ? { ...l, stage: nextStage } : l)));

    start(async () => {
      try {
        await moveStage(leadId, nextStage, lostReason);
      } catch (e) {
        // Roll back cleanly on failure
        setLeads((prev) => prev.map((l) => (l.id === leadId ? { ...l, stage: previousStage } : l)));
        setErr(e instanceof Error ? e.message : "Could not move lead stage — reverted.");
      }
    });
  };

  if (leads.length === 0) {
    return (
      <EmptyState
        title="No leads in the pipeline yet"
        description="Add your first lead manually, share a landing page, or import contacts to start tracking stages."
        actionLabel="Add lead"
        actionHref="/leads/new"
      />
    );
  }

  return (
    <>
      {err && (
        <div className="alert" role="alert" style={{ marginTop: 10 }}>
          {err}
        </div>
      )}
      <div className="kanban" style={{ marginTop: 14 }} aria-label="Sales pipeline board">
        {STAGES.map((stage) => {
          const col = leads.filter((l) => l.stage === stage);
          const totalVal = col.reduce((sum, l) => sum + Number(l.est_value_ghs || 0), 0);
          const isOver = dragOverStage === stage;

          return (
            <section
              key={stage}
              className={`col${isOver ? " drop-active" : ""}`}
              aria-label={`${stage} stage column`}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                if (dragOverStage !== stage) setDragOverStage(stage);
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null) && dragOverStage === stage) {
                  setDragOverStage(null);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                const droppedId = e.dataTransfer.getData("text/plain") || draggingId;
                setDraggingId(null);
                setDragOverStage(null);
                if (droppedId) applyStageChange(droppedId, stage);
              }}
            >
              <h3 style={{ textTransform: "capitalize" }}>
                <span>{stage}</span>
                <span className="muted mono">
                  {col.length} · {ghs(totalVal)}
                </span>
              </h3>

              {col.slice(0, 40).map((l) => (
                <article
                  key={l.id}
                  draggable
                  onDragStart={(e) => {
                    setDraggingId(l.id);
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", l.id);
                  }}
                  onDragEnd={() => {
                    setDraggingId(null);
                    setDragOverStage(null);
                  }}
                  className={`kcard${draggingId === l.id ? " dragging" : ""}`}
                  style={l.sla_overdue ? { borderColor: "#000000", borderWidth: 1.5 } : undefined}
                >
                  <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
                    <Link className="t" href={`/leads/${l.id}`}>
                      {l.name}
                    </Link>
                    <span className={`pill ${l.temperature}`}>{l.score}</span>
                  </div>
                  <div className="small muted">
                    {trackLabel(l.track)}
                    {l.company ? ` · ${l.company}` : ""}
                  </div>
                  {l.assigned_to && (
                    <div className="small muted mono" style={{ fontSize: 11, marginTop: 2 }}>
                      {l.assigned_to}
                    </div>
                  )}
                  {l.sla_overdue && (
                    <span className="pill hot" style={{ marginTop: 5 }}>
                      {l.sla_label}
                    </span>
                  )}
                  {l.ai_next_action && (
                    <div className="small" style={{ margin: "6px 0" }}>
                      {l.ai_next_action}
                    </div>
                  )}
                  <select
                    id={`kanban-stage-${l.id}`}
                    name={`kanban_stage_${l.id}`}
                    aria-label={`Move ${l.name} to stage`}
                    value={l.stage}
                    onChange={(e) => applyStageChange(l.id, e.target.value)}
                    style={{ width: "100%", marginTop: 6, minHeight: 38 }}
                  >
                    {STAGES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </article>
              ))}

              {col.length === 0 && (
                <div className="small muted" style={{ padding: "14px 4px", textAlign: "center" }}>
                  Drop a lead here
                </div>
              )}
              {col.length > 40 && (
                <div className="small muted">+{col.length - 40} more — see All Leads</div>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
}
