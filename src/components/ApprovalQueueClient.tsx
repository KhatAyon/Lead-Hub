"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import {
  approveDraftAction,
  bulkApproveDraftsAction,
  createManualDraftAction,
  dispatchApprovedDraftAction,
  rejectDraftAction,
} from "@/app/actions";
import { when } from "@/lib/format";
import EmptyState from "./EmptyState";

export type ApprovalDraftRow = {
  id: string;
  created_at: string;
  entity_type: string;
  lead_id: string | null;
  lead_label: string | null;
  channel: string;
  recipient_address: string | null;
  subject: string | null;
  original_body: string;
  edited_body: string | null;
  edit_diff: string | null;
  status: string;
  created_by: string;
  never_say_flags: string[];
  spam_score?: number;
  spam_warnings?: string[];
  send_error?: string | null;
  sent_at?: string | null;
  reviewer_id: string | null;
  reviewed_at: string | null;
  rejection_reason: string | null;
};

export default function ApprovalQueueClient({
  initialDrafts,
  canReview,
}: {
  initialDrafts: ApprovalDraftRow[];
  canReview: boolean;
}) {
  const [drafts, setDrafts] = useState<ApprovalDraftRow[]>(initialDrafts);
  const [filter, setFilter] = useState<"pending" | "approved" | "rejected" | "all">("pending");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingText, setEditingText] = useState<Record<string, string>>({});
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [err, setErr] = useState("");
  const [statusMsg, setStatusMsg] = useState("");
  const [showNew, setShowNew] = useState(false);
  const [newChannel, setNewChannel] = useState<"email" | "whatsapp" | "sms">("email");
  const [newRecipient, setNewRecipient] = useState("");
  const [newSubject, setNewSubject] = useState("");
  const [newBody, setNewBody] = useState("");
  const [pending, start] = useTransition();

  const pendingCount = drafts.filter((d) => d.status === "pending").length;
  const approvedCount = drafts.filter((d) => d.status === "approved" || d.status === "edited" || d.status === "sent").length;
  const rejectedCount = drafts.filter((d) => d.status === "rejected").length;

  const visible = useMemo(() => {
    return drafts.filter((d) => {
      if (filter === "pending") return d.status === "pending";
      if (filter === "approved") return d.status === "approved" || d.status === "edited" || d.status === "sent";
      if (filter === "rejected") return d.status === "rejected";
      return true;
    });
  }, [drafts, filter]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleApprove = (d: ApprovalDraftRow) => {
    setErr("");
    setStatusMsg("");
    const edited = editingText[d.id];
    start(async () => {
      const res = await approveDraftAction(d.id, edited);
      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }
      if ("ok" in res && res.ok) {
        setDrafts((prev) =>
          prev.map((row) =>
            row.id === d.id
              ? {
                  ...row,
                  status: res.status,
                  edited_body: res.status === "edited" ? (edited || row.original_body) : null,
                  edit_diff: res.editDiff || null,
                  reviewed_at: new Date().toISOString(),
                }
              : row
          )
        );
        setSelectedIds((prev) => prev.filter((x) => x !== d.id));
        setStatusMsg(`Draft ${res.status === "edited" ? "edited & approved" : "approved"} cleanly.`);
      }
    });
  };

  const handleReject = (id: string) => {
    setErr("");
    setStatusMsg("");
    start(async () => {
      const res = await rejectDraftAction(id, rejectReason.trim() || "Off-brand / needs rewrite");
      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }
      setDrafts((prev) =>
        prev.map((row) =>
          row.id === id
            ? { ...row, status: "rejected", rejection_reason: rejectReason.trim() || "Rejected", reviewed_at: new Date().toISOString() }
            : row
        )
      );
      setRejectingId(null);
      setRejectReason("");
      setStatusMsg("Draft rejected — reason saved to improve bot prompts.");
    });
  };

  const handleDispatch = (id: string, dryRun = false) => {
    setErr("");
    setStatusMsg("");
    start(async () => {
      const res = await dispatchApprovedDraftAction(id, dryRun);
      if ("error" in res && res.error) {
        if ("deferred" in res && res.deferred) {
          setDrafts((prev) =>
            prev.map((row) =>
              row.id === id ? { ...row, status: "scheduled", send_error: res.error } : row
            )
          );
          setStatusMsg(res.error);
        } else {
          setErr(res.error);
        }
        return;
      }
      if ("ok" in res && res.ok) {
        setDrafts((prev) =>
          prev.map((row) =>
            row.id === id
              ? { ...row, status: "sent", sent_at: new Date().toISOString(), send_error: null }
              : row
          )
        );
        setStatusMsg(`${res.dryRun ? "[DRY RUN] " : ""}Dispatched via ${res.channel.toUpperCase()} cleanly.`);
      }
    });
  };

  const handleBulkApprove = () => {
    if (selectedIds.length === 0) return;
    setErr("");
    setStatusMsg("");
    start(async () => {
      const res = await bulkApproveDraftsAction(selectedIds);
      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }
      if ("ok" in res && res.ok) {
        const approvedSet = new Set(selectedIds);
        setDrafts((prev) =>
          prev.map((row) =>
            approvedSet.has(row.id) && row.never_say_flags.length === 0
              ? { ...row, status: "approved", reviewed_at: new Date().toISOString() }
              : row
          )
        );
        setSelectedIds([]);
        setStatusMsg(`Bulk approve: ${res.approved} approved, ${res.skipped} skipped.`);
        if (res.errors?.length) setErr(res.errors[0]);
      }
    });
  };

  const handleCreateDraft = (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setStatusMsg("");
    start(async () => {
      const res = await createManualDraftAction({
        channel: newChannel,
        recipientAddress: newRecipient || null,
        subject: newChannel === "email" ? newSubject || null : null,
        body: newBody,
      });
      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }
      if ("ok" in res && res.ok && res.draft) {
        const created: ApprovalDraftRow = {
          id: res.draft.id,
          created_at: res.draft.created_at,
          entity_type: res.draft.entity_type,
          lead_id: res.draft.lead_id,
          lead_label: null,
          channel: res.draft.channel,
          recipient_address: res.draft.recipient_address,
          subject: res.draft.subject,
          original_body: res.draft.original_body,
          edited_body: res.draft.edited_body,
          edit_diff: res.draft.edit_diff,
          status: res.draft.status,
          created_by: res.draft.created_by,
          never_say_flags: res.draft.never_say_flags,
          reviewer_id: res.draft.reviewer_id,
          reviewed_at: res.draft.reviewed_at,
          rejection_reason: res.draft.rejection_reason,
        };
        setDrafts((prev) => [created, ...prev]);
        setNewBody("");
        setNewSubject("");
        setNewRecipient("");
        setShowNew(false);
        setFilter("pending");
        setStatusMsg("Draft submitted to Approval Gate.");
      }
    });
  };

  return (
    <>
      <div className="greeting-banner">
        <div>
          <h1>Approval Gate</h1>
          <p className="muted" style={{ margin: 0 }}>
            Mandatory human sign-off for all bot-generated outreach, replies, and content. No message can send without a recorded approver and Knowledge Base Never-Say scan.
          </p>
        </div>
        {canReview && (
          <button type="button" className="btn" onClick={() => setShowNew((v) => !v)}>
            {showNew ? "Close" : "+ New Test Draft"}
          </button>
        )}
      </div>

      {err && <div className="alert" role="alert">{err}</div>}
      {statusMsg && (
        <div className="card-white" role="status" style={{ marginBottom: 14, borderColor: "#000000" }}>
          <span className="small" style={{ fontWeight: 600 }}>{statusMsg}</span>
        </div>
      )}

      {showNew && canReview && (
        <form className="card" onSubmit={handleCreateDraft} style={{ marginBottom: 16 }}>
          <h2>Queue Draft for Approval</h2>
          <div className="grid g2">
            <div>
              <label htmlFor="draft-ch">Channel</label>
              <select id="draft-ch" value={newChannel} onChange={(e) => setNewChannel(e.target.value as typeof newChannel)}>
                <option value="email">Email</option>
                <option value="whatsapp">WhatsApp</option>
                <option value="sms">SMS</option>
              </select>
            </div>
            <div>
              <label htmlFor="draft-rec">Recipient (Phone or Email)</label>
              <input id="draft-rec" value={newRecipient} onChange={(e) => setNewRecipient(e.target.value)} placeholder="233244000000 or buyer@hotel.gh" />
            </div>
          </div>
          {newChannel === "email" && (
            <>
              <label htmlFor="draft-sub">Subject</label>
              <input id="draft-sub" value={newSubject} onChange={(e) => setNewSubject(e.target.value)} placeholder="Subject line" />
            </>
          )}
          <label htmlFor="draft-body">Draft Message</label>
          <textarea id="draft-body" value={newBody} onChange={(e) => setNewBody(e.target.value)} placeholder="Write message draft (automatically checked against Never-Say rules)…" required />
          <p style={{ marginBottom: 0 }}>
            <button type="submit" className="btn" disabled={pending}>Submit to Queue</button>
          </p>
        </form>
      )}

      <div className="row" style={{ justifyContent: "space-between", marginBottom: 14 }}>
        <div className="row" style={{ gap: 6 }}>
          {(
            [
              ["pending", `Pending (${pendingCount})`],
              ["approved", `Approved / Edited (${approvedCount})`],
              ["rejected", `Rejected (${rejectedCount})`],
              ["all", `All (${drafts.length})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`pill${filter === key ? " hot" : ""}`}
              style={{ cursor: "pointer" }}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>

        {canReview && selectedIds.length > 0 && (
          <button type="button" className="btn" disabled={pending} onClick={handleBulkApprove}>
            Approve Selected ({selectedIds.length})
          </button>
        )}
      </div>

      {visible.length === 0 ? (
        <div className="card">
          <EmptyState
            title={filter === "pending" ? "Approval queue is clear" : "No drafts in this view"}
            description="When the Lead Researcher or Outreach Drafter creates drafts, they wait here for your approval before sending."
          />
        </div>
      ) : (
        <div className="grid" style={{ gap: 12 }}>
          {visible.map((d) => {
            const currentBody = editingText[d.id] ?? (d.edited_body || d.original_body);
            const hasFlags = d.never_say_flags.length > 0;
            const isPending = d.status === "pending";

            return (
              <article
                key={d.id}
                className="card"
                style={hasFlags && isPending ? { border: "1.5px solid #000000" } : undefined}
              >
                <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
                  <div className="row" style={{ gap: 8 }}>
                    {isPending && canReview && (
                      <input
                        type="checkbox"
                        aria-label={`Select draft ${d.id}`}
                        checked={selectedIds.includes(d.id)}
                        onChange={() => toggleSelect(d.id)}
                        style={{ width: 18, height: 18 }}
                      />
                    )}
                    <span className={`pill ${isPending ? "warm" : d.status === "rejected" ? "lost" : "won"}`}>
                      {d.status.toUpperCase()}
                    </span>
                    <span className="pill">{d.channel.toUpperCase()} · {d.entity_type}</span>
                    {typeof d.spam_score === "number" && d.spam_score > 0 && (
                      <span className={`pill ${d.spam_score >= 25 ? "hot" : "warm"}`}>
                        Spam score: {d.spam_score}
                      </span>
                    )}
                    {hasFlags && (
                      <span className="pill hot">⚠ {d.never_say_flags.length} NEVER-SAY FLAG</span>
                    )}
                    <span className="small muted">by {d.created_by} · {when(d.created_at)}</span>
                  </div>
                  {d.lead_id && (
                    <Link href={`/leads/${d.lead_id}`} className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }}>
                      {d.lead_label || "Open lead"} →
                    </Link>
                  )}
                </div>

                {d.recipient_address && (
                  <div className="small muted mono" style={{ marginTop: 6 }}>
                    To: {d.recipient_address} {d.subject ? `· Subject: ${d.subject}` : ""}
                  </div>
                )}

                {hasFlags && (
                  <div className="alert" style={{ marginTop: 10, marginBottom: 8 }}>
                    <strong>Never-Say Guardrail Flagged:</strong> {d.never_say_flags.join(" · ")}
                    {isPending ? " — Edit the copy below before approving." : ""}
                  </div>
                )}

                {d.spam_warnings && d.spam_warnings.length > 0 && (
                  <div className="card-white small" style={{ marginTop: 8, padding: "8px 10px" }}>
                    <strong>Deliverability / Spam notes:</strong> {d.spam_warnings.join(" · ")}
                  </div>
                )}

                {d.send_error && (
                  <div className="small muted" style={{ marginTop: 6 }}>
                    <strong>Dispatch note:</strong> {d.send_error}
                  </div>
                )}

                {isPending && canReview ? (
                  <div style={{ marginTop: 10 }}>
                    <textarea
                      aria-label={`Edit draft body for ${d.lead_label || d.id}`}
                      value={currentBody}
                      onChange={(e) => setEditingText((prev) => ({ ...prev, [d.id]: e.target.value }))}
                      style={{ minHeight: 88 }}
                    />
                  </div>
                ) : (
                  <div
                    className="card-white"
                    style={{ marginTop: 10, whiteSpace: "pre-wrap", background: "#ffffff" }}
                  >
                    {d.edited_body || d.original_body}
                  </div>
                )}

                {d.edit_diff && (
                  <pre className="draft" style={{ marginTop: 8, fontSize: 12 }}>
                    {d.edit_diff}
                  </pre>
                )}

                {d.rejection_reason && (
                  <div className="small muted" style={{ marginTop: 8 }}>
                    <strong>Rejection feedback:</strong> {d.rejection_reason}
                  </div>
                )}

                {d.reviewer_id && d.reviewed_at && (
                  <div className="small muted" style={{ marginTop: 6 }}>
                    Reviewed by {d.reviewer_id} · {when(d.reviewed_at)}
                    {d.sent_at ? ` · Sent ${when(d.sent_at)}` : ""}
                  </div>
                )}

                {canReview && (d.status === "approved" || d.status === "edited" || d.status === "scheduled") && (
                  <div className="row" style={{ marginTop: 10, gap: 8 }}>
                    <button
                      type="button"
                      className="btn"
                      disabled={pending}
                      onClick={() => handleDispatch(d.id, false)}
                    >
                      Send Approved Draft
                    </button>
                    <button
                      type="button"
                      className="btn ghost"
                      disabled={pending}
                      onClick={() => handleDispatch(d.id, true)}
                    >
                      Dry Run Dispatch
                    </button>
                  </div>
                )}

                {isPending && canReview && (
                  <div className="row" style={{ marginTop: 10, justifyContent: "space-between" }}>
                    <div className="row">
                      <button
                        type="button"
                        className="btn"
                        disabled={pending}
                        onClick={() => handleApprove(d)}
                      >
                        {currentBody.trim() !== d.original_body.trim() ? "Save Edit & Approve" : "Approve Draft"}
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        disabled={pending}
                        onClick={() => {
                          setRejectingId(rejectingId === d.id ? null : d.id);
                          setRejectReason("");
                        }}
                      >
                        Reject
                      </button>
                    </div>
                  </div>
                )}

                {rejectingId === d.id && (
                  <div className="row" style={{ marginTop: 10 }}>
                    <input
                      placeholder="Rejection reason (recorded as feedback for bots)"
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                      style={{ flex: 1, minWidth: 200 }}
                    />
                    <button type="button" className="btn danger" disabled={pending} onClick={() => handleReject(d.id)}>
                      Confirm Reject
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </>
  );
}
