"use client";

import { useState, useTransition } from "react";
import {
  enrollLeadInSequenceAction,
  setEnrollmentStatusAction,
  toggleSequenceActive,
} from "@/app/actions";

export function SequenceToggleButton({
  sequenceId,
  active,
  canManage,
}: {
  sequenceId: string;
  active: boolean;
  canManage: boolean;
}) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState("");
  if (!canManage) {
    return <span className={`pill ${active ? "hot" : "lost"}`}>{active ? "Active" : "Paused"}</span>;
  }
  return (
    <div className="row">
      <button
        className={`btn ${active ? "ghost" : ""}`}
        style={{ padding: "5px 12px", fontSize: 12 }}
        disabled={pending}
        onClick={() =>
          start(async () => {
            setErr("");
            const r = await toggleSequenceActive(sequenceId, !active);
            if ("error" in r && r.error) setErr(r.error);
          })
        }
      >
        {pending ? "Saving…" : active ? "Pause sequence" : "Activate"}
      </button>
      {err && <span className="small muted">{err}</span>}
    </div>
  );
}

export function ManualEnrollForm({
  leads,
  sequences,
}: {
  leads: Array<{ id: string; label: string }>;
  sequences: Array<{ id: string; name: string }>;
}) {
  const [leadId, setLeadId] = useState(leads[0]?.id || "");
  const [sequenceId, setSequenceId] = useState(sequences[0]?.id || "");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();

  return (
    <div>
      <div className="row">
        <select
          value={leadId}
          onChange={(e) => setLeadId(e.target.value)}
          style={{ flex: 1, minWidth: 200 }}
          aria-label="Select lead to enrol"
        >
          {leads.length === 0 && <option value="">No eligible open leads</option>}
          {leads.map((l) => (
            <option key={l.id} value={l.id}>
              {l.label}
            </option>
          ))}
        </select>

        <select
          value={sequenceId}
          onChange={(e) => setSequenceId(e.target.value)}
          style={{ flex: 1, minWidth: 220 }}
          aria-label="Select nurture sequence"
        >
          {sequences.length === 0 && <option value="">No active sequences</option>}
          {sequences.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>

        <button
          className="btn"
          disabled={pending || !leadId || !sequenceId}
          onClick={() =>
            start(async () => {
              setErr("");
              setMsg("");
              const r = await enrollLeadInSequenceAction(leadId, sequenceId);
              if ("error" in r && r.error) setErr(r.error);
              else setMsg("Lead enrolled in sequence.");
            })
          }
        >
          {pending ? "Enrolling…" : "Enrol Lead"}
        </button>
      </div>
      {err && <div className="alert" style={{ marginTop: 10 }}>{err}</div>}
      {msg && <p className="small" style={{ marginTop: 8, fontWeight: 600 }}>{msg}</p>}
    </div>
  );
}

export function EnrollmentActions({
  enrollmentId,
  status,
}: {
  enrollmentId: string;
  status: string;
}) {
  const [pending, start] = useTransition();
  if (status === "completed" || status === "stopped") {
    return <span className="small muted">—</span>;
  }
  return (
    <div className="row">
      {status === "active" ? (
        <button
          className="btn ghost"
          style={{ padding: "4px 10px", fontSize: 12 }}
          disabled={pending}
          onClick={() => start(async () => { await setEnrollmentStatusAction(enrollmentId, "paused"); })}
        >
          Pause
        </button>
      ) : (
        <button
          className="btn"
          style={{ padding: "4px 10px", fontSize: 12 }}
          disabled={pending}
          onClick={() => start(async () => { await setEnrollmentStatusAction(enrollmentId, "active"); })}
        >
          Resume
        </button>
      )}
      <button
        className="btn danger"
        style={{ padding: "4px 10px", fontSize: 12 }}
        disabled={pending}
        onClick={() => start(async () => { await setEnrollmentStatusAction(enrollmentId, "stopped"); })}
      >
        Stop
      </button>
    </div>
  );
}
