"use client";

import { useState, useTransition } from "react";
import { createLeadTask, deleteLeadTask, toggleLeadTask } from "@/app/actions";
import { when } from "@/lib/format";

export type LeadTaskItem = {
  id: string;
  title: string;
  assigned_to: string | null;
  due_at: string | null;
  completed_at: string | null;
};

export default function LeadTasksCard({
  leadId,
  tasks,
  staffOptions,
  currentUserEmail,
}: {
  leadId: string;
  tasks: LeadTaskItem[];
  staffOptions: Array<{ email: string; display_name: string | null }>;
  currentUserEmail: string;
}) {
  const [title, setTitle] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [assignee, setAssignee] = useState(currentUserEmail.toLowerCase());
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();

  const nowMs = Date.now();
  const openCount = tasks.filter((t) => !t.completed_at).length;

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setErr("");
    start(async () => {
      const dueIso = dueDate ? new Date(`${dueDate}T17:00:00Z`).toISOString() : null;
      const r = await createLeadTask(leadId, title.trim(), dueIso, assignee || currentUserEmail);
      if ("error" in r && r.error) setErr(r.error);
      else {
        setTitle("");
        setDueDate("");
      }
    });
  };

  return (
    <div className="card">
      <h2>Tasks ({openCount} open)</h2>
      <form onSubmit={handleAdd} style={{ display: "grid", gap: 8, marginBottom: 12 }}>
        <input
          placeholder="Add task (e.g. Send sample kit, confirm MoMo payment)"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={240}
        />
        <div className="row" style={{ gap: 8 }}>
          <input
            type="date"
            aria-label="Task due date"
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
            style={{ width: "auto" }}
          />
          <select
            aria-label="Task assignee"
            value={assignee}
            onChange={(e) => setAssignee(e.target.value)}
            style={{ flex: 1, minWidth: 140 }}
          >
            {staffOptions.map((s) => (
              <option key={s.email} value={s.email.toLowerCase()}>
                {s.display_name || s.email}
              </option>
            ))}
          </select>
          <button type="submit" className="btn" disabled={pending || !title.trim()}>
            Add task
          </button>
        </div>
        {err && <div className="small muted">{err}</div>}
      </form>

      {tasks.length === 0 ? (
        <p className="small muted" style={{ margin: 0 }}>No tasks for this lead yet.</p>
      ) : (
        <div className="grid" style={{ gap: 8 }}>
          {tasks.map((t) => {
            const done = Boolean(t.completed_at);
            const overdue = !done && Boolean(t.due_at && new Date(t.due_at).getTime() < nowMs);
            return (
              <div
                key={t.id}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  justifyContent: "space-between",
                  gap: 10,
                  padding: "8px 10px",
                  border: "1px solid var(--border)",
                  borderRadius: 10,
                  opacity: done ? 0.65 : 1,
                }}
              >
                <label style={{ display: "flex", alignItems: "flex-start", gap: 8, margin: 0, cursor: "pointer", flex: 1 }}>
                  <input
                    type="checkbox"
                    checked={done}
                    disabled={pending}
                    onChange={(e) =>
                      start(() => {
                        void toggleLeadTask(t.id, e.target.checked);
                      })
                    }
                    style={{ width: "auto", marginTop: 3 }}
                  />
                  <span>
                    <span className="small" style={{ fontWeight: 600, textDecoration: done ? "line-through" : "none" }}>
                      {t.title}
                    </span>
                    <div className="small muted">
                      {t.assigned_to || "Unassigned"}
                      {t.due_at ? ` · Due ${when(t.due_at)}` : ""}
                      {overdue && <span className="pill hot" style={{ marginLeft: 6 }}>OVERDUE</span>}
                    </div>
                  </span>
                </label>
                <button
                  type="button"
                  className="btn ghost"
                  style={{ padding: "2px 8px", fontSize: 11 }}
                  disabled={pending}
                  onClick={() =>
                    start(() => {
                      void deleteLeadTask(t.id);
                    })
                  }
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
