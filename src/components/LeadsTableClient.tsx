"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { bulkLeadsAction } from "@/app/actions";
import { ghs, shortTrackLabel, STAGES } from "@/lib/format";
import EmptyState from "./EmptyState";

export type LeadRowItem = {
  id: string;
  name: string;
  company: string | null;
  phone: string | null;
  email: string | null;
  track: string;
  stage: string;
  temperature: string;
  score: number;
  est_value_ghs: number;
  source: string;
  assigned_to: string | null;
  next_followup_at: string | null;
  opted_out: boolean;
  legacy_unconfirmed: boolean;
  sla_overdue: boolean;
  sla_label: string;
};

export default function LeadsTableClient({
  leads,
  staffOptions,
  sequences,
  isAdmin,
  currentUserEmail,
}: {
  leads: LeadRowItem[];
  staffOptions: Array<{ email: string; display_name: string | null }>;
  sequences: Array<{ id: string; name: string; track: string }>;
  isAdmin: boolean;
  currentUserEmail: string;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<string[]>([]);
  const [op, setOp] = useState<"assign" | "tag" | "move_stage" | "enroll_sequence">("move_stage");
  const [assignee, setAssignee] = useState(isAdmin ? "" : currentUserEmail.toLowerCase());
  const [tag, setTag] = useState("");
  const [stage, setStage] = useState<string>("contacted");
  const [sequenceId, setSequenceId] = useState(sequences[0]?.id || "");
  const [feedback, setFeedback] = useState("");
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();

  const allSelected = leads.length > 0 && selected.length === leads.length;

  const toggleOne = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleAll = () => {
    setSelected((prev) => (prev.length === leads.length ? [] : leads.map((l) => l.id)));
  };

  const runBulk = () => {
    if (selected.length === 0) return;
    setErr("");
    setFeedback("");
    start(async () => {
      const res = await bulkLeadsAction({
        leadIds: selected,
        operation: op,
        assignee: op === "assign" ? assignee || null : undefined,
        tag: op === "tag" ? tag : undefined,
        stage: op === "move_stage" ? stage : undefined,
        sequenceId: op === "enroll_sequence" ? sequenceId : undefined,
      });
      if ("error" in res && res.error) {
        setErr(res.error);
      } else if ("ok" in res && res.ok) {
        setFeedback(`Updated ${res.updated} lead(s)${res.skipped ? ` (${res.skipped} skipped)` : ""}.`);
        setSelected([]);
        setTag("");
      }
    });
  };

  if (leads.length === 0) {
    return (
      <div className="card">
        <EmptyState
          title="No leads match these filters"
          description="Try clearing your search or filters, or add a new lead manually."
          actionLabel="Add lead"
          actionHref="/leads/new"
        />
      </div>
    );
  }

  const assignableOptions = isAdmin
    ? staffOptions
    : staffOptions.filter((s) => s.email.toLowerCase() === currentUserEmail.toLowerCase());

  return (
    <>
      {selected.length > 0 && (
        <div className="bulk-bar" role="region" aria-label="Bulk actions">
          <strong className="small">{selected.length} selected</strong>
          <select
            aria-label="Bulk action type"
            value={op}
            onChange={(e) => setOp(e.target.value as typeof op)}
            style={{ width: "auto" }}
          >
            <option value="move_stage">Move stage</option>
            <option value="assign">Assign owner</option>
            <option value="tag">Add tag</option>
            {isAdmin && sequences.length > 0 && <option value="enroll_sequence">Enrol in sequence</option>}
          </select>

          {op === "move_stage" && (
            <select aria-label="Target stage" value={stage} onChange={(e) => setStage(e.target.value)} style={{ width: "auto" }}>
              {STAGES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          )}

          {op === "assign" && (
            <select aria-label="Target owner" value={assignee} onChange={(e) => setAssignee(e.target.value)} style={{ width: "auto" }}>
              <option value="">Unassigned</option>
              {assignableOptions.map((s) => (
                <option key={s.email} value={s.email.toLowerCase()}>
                  {s.display_name || s.email}
                </option>
              ))}
            </select>
          )}

          {op === "tag" && (
            <input
              aria-label="Tag to add"
              placeholder="e.g. vip, expo-accra"
              value={tag}
              onChange={(e) => setTag(e.target.value)}
              style={{ width: 170 }}
            />
          )}

          {op === "enroll_sequence" && (
            <select aria-label="Target sequence" value={sequenceId} onChange={(e) => setSequenceId(e.target.value)} style={{ width: "auto" }}>
              {sequences.map((s) => (
                <option key={s.id} value={s.id}>{s.name} ({s.track})</option>
              ))}
            </select>
          )}

          <button type="button" className="btn" disabled={pending} onClick={runBulk}>
            {pending ? "Applying…" : "Apply"}
          </button>
          <button type="button" className="btn ghost" onClick={() => setSelected([])}>
            Clear
          </button>
        </div>
      )}

      {err && <div className="alert" role="alert">{err}</div>}
      {feedback && <p className="small" role="status" style={{ fontWeight: 600 }}>{feedback}</p>}

      {/* Desktop ultra-clean single-line table (click row for full details) */}
      <div className="card desktop-only">
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th style={{ width: 38 }}>
                  <input
                    id="leads-select-all"
                    name="select_all"
                    type="checkbox"
                    aria-label="Select all leads on this page"
                    checked={allSelected}
                    onChange={toggleAll}
                    style={{ width: 16, height: 16 }}
                  />
                </th>
                <th>Lead</th>
                <th>Phone</th>
                <th>Track</th>
                <th>Stage</th>
                <th>Score</th>
                <th style={{ textAlign: "right" }}>Value</th>
              </tr>
            </thead>
            <tbody>
              {leads.map((l) => (
                <tr
                  key={l.id}
                  className="row-clickable"
                  onClick={(e) => {
                    if ((e.target as HTMLElement).closest("input,a,button,select,textarea")) return;
                    router.push(`/leads/${l.id}`);
                  }}
                >
                  <td>
                    <input
                      id={`lead-select-${l.id}`}
                      name={`lead_select_${l.id}`}
                      type="checkbox"
                      aria-label={`Select ${l.name}`}
                      checked={selected.includes(l.id)}
                      onChange={() => toggleOne(l.id)}
                      style={{ width: 16, height: 16 }}
                    />
                  </td>
                  <td title={l.company ? `${l.name} — ${l.company}` : l.name}>
                    <Link href={`/leads/${l.id}`} style={{ fontWeight: 700 }}>{l.name}</Link>
                    {l.opted_out && (
                      <span className="pill lost" style={{ marginLeft: 6, fontSize: 10 }}>OUT</span>
                    )}
                  </td>
                  <td className="small mono">{l.phone || l.email || "—"}</td>
                  <td className="small">{shortTrackLabel(l.track)}</td>
                  <td><span className={`pill ${l.stage}`}>{l.stage}</span></td>
                  <td><span className={`pill ${l.temperature}`}>{l.score}</span></td>
                  <td className="small mono cell-num">{ghs(l.est_value_ghs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Mobile 375px-optimised stacked card list */}
      <div className="mobile-only grid" style={{ gap: 10 }}>
        <div className="row" style={{ justifyContent: "space-between", padding: "0 4px" }}>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 8, margin: 0, textTransform: "none", letterSpacing: 0 }}>
            <input type="checkbox" checked={allSelected} onChange={toggleAll} style={{ width: 18, height: 18 }} />
            <span className="small">Select all on page ({leads.length})</span>
          </label>
        </div>
        {leads.map((l) => (
          <article
            key={l.id}
            className="card-white"
            style={l.sla_overdue ? { borderColor: "#000000", borderWidth: 1.5 } : undefined}
          >
            <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
              <div style={{ display: "flex", gap: 10, alignItems: "flex-start", minWidth: 0 }}>
                <input
                  type="checkbox"
                  aria-label={`Select ${l.name}`}
                  checked={selected.includes(l.id)}
                  onChange={() => toggleOne(l.id)}
                  style={{ width: 20, height: 20, marginTop: 2, flexShrink: 0 }}
                />
                <div style={{ minWidth: 0 }}>
                  <Link href={`/leads/${l.id}`} style={{ fontWeight: 700, fontSize: 15, display: "block" }}>
                    {l.name}
                  </Link>
                  {l.company && <div className="small muted">{l.company}</div>}
                  {l.phone && <div className="small mono">{l.phone}</div>}
                </div>
              </div>
              <span className={`pill ${l.temperature}`}>{l.score}</span>
            </div>
            <div className="row" style={{ marginTop: 10, gap: 6 }}>
              <span className={`pill ${l.stage}`}>{l.stage}</span>
              <span className="pill">{l.track}</span>
              {l.sla_overdue && <span className="pill hot">{l.sla_label}</span>}
              {l.opted_out && <span className="pill lost">OPTED OUT</span>}
            </div>
            <div className="row small muted" style={{ justifyContent: "space-between", marginTop: 8 }}>
              <span>{l.assigned_to || "Unassigned"}</span>
              <span className="mono">{ghs(l.est_value_ghs)}</span>
            </div>
          </article>
        ))}
      </div>
    </>
  );
}
