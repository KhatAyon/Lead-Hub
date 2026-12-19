"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import {
  checkSpamScoreAction,
  correctReplyClassificationAction,
  dispatchApprovedQueueAction,
  runOutreachDrafterNowAction,
  toggleMailboxStatusAction,
  upsertMailboxAction,
} from "@/app/actions";
import { when } from "@/lib/format";
import type { OutreachReport } from "@/modules/outreach/reporting";
import type { ReplyClassification } from "@/modules/outreach/replies";
import { TablePager, useTablePagination } from "./PaginatedTable";

export type InboundReplyRow = {
  id: string;
  lead_id: string | null;
  lead_label: string;
  channel: string;
  body: string;
  received_at: string;
  classification: ReplyClassification;
  confidence: number | null;
  corrected_by: string | null;
};

const REPLY_OPTIONS: Array<{ value: ReplyClassification; label: string }> = [
  { value: "interested", label: "Interested" },
  { value: "not_now", label: "Not Now" },
  { value: "wrong_person", label: "Wrong Person" },
  { value: "out_of_office", label: "Out of Office" },
  { value: "unsubscribe", label: "Unsubscribe (Opt Out)" },
  { value: "other", label: "Other" },
];

export default function OutreachEngineClient({
  initialReport,
  initialReplies,
  isAdmin,
  canWrite,
  dryRunEnv,
}: {
  initialReport: OutreachReport;
  initialReplies: InboundReplyRow[];
  isAdmin: boolean;
  canWrite: boolean;
  dryRunEnv: boolean;
}) {
  const [report, setReport] = useState<OutreachReport>(initialReport);
  const [replies, setReplies] = useState<InboundReplyRow[]>(initialReplies);
  const [newEmail, setNewEmail] = useState("");
  const [newDisplay, setNewDisplay] = useState("The Honey Palace Africa Outreach");
  const [newCap, setNewCap] = useState("50");
  const [newStart, setNewStart] = useState("10");
  const [newInc, setNewInc] = useState("5");
  const [drafterGoal, setDrafterGoal] = useState("Introduce 25L raw Ghanaian honey rate card and tasting samples");
  const [drafterChannel, setDrafterChannel] = useState<"email" | "whatsapp" | "sms" | "telegram" | "linkedin">("email");
  const [spamSubject, setSpamSubject] = useState("25L Pure Raw Ghanaian Honey Rate Card");
  const [spamBody, setSpamBody] = useState("");
  const [spamResult, setSpamResult] = useState<{ score: number; level: string; warnings: string[]; neverSay: string[] } | null>(null);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();
  const mailboxPager = useTablePagination(report.mailboxes, 10);
  const channelPager = useTablePagination(report.byChannel, 10);
  const repliesPager = useTablePagination(replies, 10);

  const handleDispatchQueue = (dryRun: boolean) => {
    setErr("");
    setMsg("");
    start(async () => {
      const res = await dispatchApprovedQueueAction(dryRun);
      if ("ok" in res && res.ok) {
        setMsg(
          `Approved queue run: ${res.sent} sent, ${res.deferred} deferred (window/cap), ${res.blocked} blocked, ${res.failed} failed.`
        );
      }
    });
  };

  const handleRunDrafter = (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setMsg("");
    start(async () => {
      const res = await runOutreachDrafterNowAction({
        channel: drafterChannel,
        goal: drafterGoal,
        maxLeads: 5,
      });
      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }
      if ("notice" in res) {
        if (!res.ok) setErr(res.notice);
        else setMsg(res.notice);
      }
    });
  };

  const handleSaveMailbox = (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setMsg("");
    start(async () => {
      const res = await upsertMailboxAction({
        email: newEmail,
        displayName: newDisplay,
        dailyCap: Number(newCap) || 50,
        warmupDailyStart: Number(newStart) || 10,
        warmupDailyIncrement: Number(newInc) || 5,
        warmupEnabled: true,
        status: "warming",
      });
      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }
      setMsg(`Saved dedicated sending mailbox ${newEmail} (warming). Reload to refresh rotation metrics.`);
      setNewEmail("");
    });
  };

  const handleToggleMailbox = (id: string, nextStatus: "active" | "warming" | "paused") => {
    setErr("");
    setMsg("");
    start(async () => {
      const res = await toggleMailboxStatusAction(id, nextStatus);
      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }
      setReport((prev) => ({
        ...prev,
        mailboxes: prev.mailboxes.map((m) => (m.id === id ? { ...m, status: nextStatus } : m)),
      }));
      setMsg(`Mailbox status updated to ${nextStatus}.`);
    });
  };

  const handleCorrectReply = (messageId: string, nextClass: ReplyClassification) => {
    setErr("");
    setMsg("");
    start(async () => {
      const res = await correctReplyClassificationAction(messageId, nextClass);
      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }
      setReplies((prev) =>
        prev.map((r) => (r.id === messageId ? { ...r, classification: nextClass, corrected_by: "staff" } : r))
      );
      setMsg(
        nextClass === "unsubscribe"
          ? "Reclassified as Unsubscribe — lead opted out and suppressed globally."
          : `Reply classification corrected to "${nextClass}".`
      );
    });
  };

  const handleSpamCheck = (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    start(async () => {
      const res = await checkSpamScoreAction(spamSubject, spamBody);
      if (res.ok) {
        setSpamResult({ ...res.spam, neverSay: res.neverSay });
      }
    });
  };

  return (
    <>
      <div className="greeting-banner">
        <div>
          <h1>Outreach Engine</h1>
          <p className="muted" style={{ margin: 0 }}>
            Approval-gated dispatch, dedicated sending domains &amp; warm-up, send windows, deliverability health, and reply classification.
          </p>
        </div>
        <span className="live-badge">
          {dryRunEnv ? "OUTREACH DRY RUN ON" : "APPROVAL GATE ENFORCED"}
        </span>
      </div>

      {err && <div className="alert" role="alert">{err}</div>}
      {msg && (
        <div className="card-white" role="status" style={{ marginBottom: 14, borderColor: "#000000", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
          <span className="small" style={{ fontWeight: 600 }}>{msg}</span>
          <Link href="/approvals" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }}>
            Open Approval Queue →
          </Link>
        </div>
      )}

      {/* 30-Day Deliverability & Funnel KPIs */}
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <div className="card">
          <div className="small muted">Outbound Sent (30d)</div>
          <div style={{ fontSize: 28, fontWeight: 800, marginTop: 4 }}>{report.totals.sent}</div>
          <div className="small muted">{report.totals.dryRun} dry-run · {report.totals.delivered} delivered</div>
        </div>
        <div className="card">
          <div className="small muted">Bounce / Failure Rate</div>
          <div style={{ fontSize: 28, fontWeight: 800, marginTop: 4 }}>{report.totals.bounceRatePct}%</div>
          <div className="small muted">{report.totals.bouncedOrRejected} bounced/failed</div>
        </div>
        <div className="card">
          <div className="small muted">Inbound Replies (30d)</div>
          <div style={{ fontSize: 28, fontWeight: 800, marginTop: 4 }}>{report.totals.inboundReplies}</div>
          <div className="small muted">{report.totals.replyRatePct}% reply rate · {report.replyClassifications.interested} interested</div>
        </div>
        <div className="card">
          <div className="small muted">Approval Queue</div>
          <div style={{ fontSize: 28, fontWeight: 800, marginTop: 4 }}>{report.approvals.pending}</div>
          <div className="small muted">{report.approvals.approved + report.approvals.edited} approved · {report.approvals.scheduled} scheduled</div>
        </div>
      </div>

      {/* Controls Row: Dispatch Approved Queue + Outreach Drafter */}
      <div className="grid g2" style={{ marginBottom: 16 }}>
        <div className="card">
          <h2>Approved Outreach Dispatcher</h2>
          <p className="small muted" style={{ marginTop: -4 }}>
            Only drafts with a recorded reviewer &amp; timestamp can send. Respects 07:00–20:00 recipient send windows and daily channel caps.
          </p>
          <div className="row" style={{ gap: 8 }}>
            {canWrite && (
              <>
                <button type="button" className="btn" disabled={pending} onClick={() => handleDispatchQueue(false)}>
                  Dispatch Approved Queue
                </button>
                <button type="button" className="btn ghost" disabled={pending} onClick={() => handleDispatchQueue(true)}>
                  Dry-Run Dispatch Queue
                </button>
              </>
            )}
            <Link href="/approvals" className="btn ghost">Review Pending ({report.approvals.pending})</Link>
          </div>
          <div className="small muted" style={{ marginTop: 10 }}>
            Sequences: {report.sequences.active} active · {report.sequences.paused} paused · {report.sequences.stopped} stopped · {report.sequences.completed} completed
          </div>
        </div>

        <form className="card" onSubmit={handleRunDrafter}>
          <h2>Outreach Drafter Bot</h2>
          <p className="small muted" style={{ marginTop: -4 }}>
            Writes personalized 1:1 drafts using your Knowledge Base &amp; rejection lessons. Queues drafts for approval — never sends directly.
          </p>
          <label htmlFor="drafter-goal">Campaign / Outreach Angle</label>
          <input id="drafter-goal" value={drafterGoal} onChange={(e) => setDrafterGoal(e.target.value)} />
          <div className="row" style={{ marginTop: 8, alignItems: "flex-end" }}>
            <div style={{ flex: 1 }}>
              <label htmlFor="drafter-channel">Preferred Channel</label>
              <select
                id="drafter-channel"
                value={drafterChannel}
                onChange={(e) => setDrafterChannel(e.target.value as typeof drafterChannel)}
              >
                <option value="email">Email (Dedicated Outreach Domain)</option>
                <option value="whatsapp">WhatsApp</option>
                <option value="sms">SMS</option>
                <option value="telegram">Telegram</option>
                <option value="linkedin">LinkedIn (Draft Export)</option>
              </select>
            </div>
            {isAdmin && (
              <button type="submit" className="btn" disabled={pending}>
                {pending ? "Drafting…" : "Generate Pending Drafts"}
              </button>
            )}
          </div>
        </form>
      </div>

      {/* Dedicated Sending Domain Mailboxes & Warm-up */}
      <div className="card" style={{ marginBottom: 16 }}>
        <h2>Dedicated Sending Domains &amp; Warm-up ({report.mailboxes.length})</h2>
        <p className="small muted" style={{ marginTop: -4 }}>
          Cold outreach never uses the main company domain (<code>thehoneypalaceafrica.com</code>). Active &amp; warming mailboxes rotate automatically.
        </p>
        <div className="tablewrap" style={{ marginBottom: 14 }}>
          <table>
            <thead>
              <tr>
                <th>Sender Mailbox</th>
                <th>Status</th>
                <th>Warm-up / Daily Cap</th>
                <th>Health (Bounce / Complaint)</th>
                <th>Controls</th>
              </tr>
            </thead>
            <tbody>
              {mailboxPager.pageItems.map((mb) => {
                return (
                  <tr key={mb.id}>
                    <td className="mono small" style={{ fontWeight: 700 }} title={`${mb.display_name} · ${mb.domain}`}>
                      {mb.email}
                    </td>
                    <td>
                      <span className={`pill ${mb.status === "active" ? "won" : mb.status === "warming" ? "warm" : "lost"}`}>
                        {mb.status} (d{mb.warmup_day})
                      </span>
                    </td>
                    <td className="small mono" title={`Hard max ${mb.daily_cap}/day`}>
                      {mb.sent_today} / {mb.effectiveCap}
                    </td>
                    <td className="small mono">
                      <span className={`pill ${mb.healthStatus === "healthy" ? "won" : mb.healthStatus === "warning" ? "warm" : "hot"}`}>
                        {mb.healthStatus}
                      </span>{" "}
                      {mb.bounce_rate_pct}% / {mb.complaint_rate_pct}%
                    </td>
                    <td className="cell-actions">
                      {isAdmin ? (
                        <div className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                          {mb.status !== "active" && (
                            <button type="button" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }} disabled={pending} onClick={() => handleToggleMailbox(mb.id, "active")}>
                              Activate
                            </button>
                          )}
                          {mb.status !== "paused" ? (
                            <button type="button" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }} disabled={pending} onClick={() => handleToggleMailbox(mb.id, "paused")}>
                              Pause
                            </button>
                          ) : (
                            <button type="button" className="btn" style={{ padding: "4px 10px", fontSize: 12 }} disabled={pending} onClick={() => handleToggleMailbox(mb.id, "warming")}>
                              Resume
                            </button>
                          )}
                        </div>
                      ) : (
                        <span className="small muted">Admin only</span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {report.mailboxes.length === 0 && (
                <tr>
                  <td colSpan={5} className="small muted">No dedicated outreach mailboxes configured yet.</td>
                </tr>
              )}
            </tbody>
          </table>
          <TablePager
            page={mailboxPager.page}
            totalPages={mailboxPager.totalPages}
            totalItems={report.mailboxes.length}
            startIndex={mailboxPager.startIndex}
            endIndex={mailboxPager.endIndex}
            onPageChange={mailboxPager.setPage}
          />
        </div>

        {isAdmin && (
          <form onSubmit={handleSaveMailbox} className="card-white" style={{ padding: 12 }}>
            <div className="small" style={{ fontWeight: 700, marginBottom: 8 }}>Add Dedicated Outreach Mailbox (Apex Domain Blocked)</div>
            <div className="grid g4">
              <div>
                <label htmlFor="mb-email">Sender Email</label>
                <input
                  id="mb-email"
                  required
                  placeholder="desk2@outreach.thehoneypalaceafrica.com"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="mb-name">Display Name</label>
                <input id="mb-name" value={newDisplay} onChange={(e) => setNewDisplay(e.target.value)} />
              </div>
              <div>
                <label htmlFor="mb-start">Warm-up Start / +Day</label>
                <div className="row" style={{ gap: 6 }}>
                  <input aria-label="Warm-up start" type="number" min={1} value={newStart} onChange={(e) => setNewStart(e.target.value)} style={{ width: 70 }} />
                  <input aria-label="Daily increment" type="number" min={0} value={newInc} onChange={(e) => setNewInc(e.target.value)} style={{ width: 70 }} />
                </div>
              </div>
              <div>
                <label htmlFor="mb-cap">Max Daily Cap</label>
                <div className="row" style={{ gap: 6 }}>
                  <input id="mb-cap" type="number" min={1} value={newCap} onChange={(e) => setNewCap(e.target.value)} style={{ width: 80 }} />
                  <button type="submit" className="btn" disabled={pending}>Save</button>
                </div>
              </div>
            </div>
          </form>
        )}
      </div>

      {/* Channel Metrics + Reply Classification Summary */}
      <div className="grid g2" style={{ marginBottom: 16 }}>
        <div className="card">
          <h2>Channel Breakdown (30d)</h2>
          <div className="tablewrap">
            <table>
              <thead>
                <tr><th>Channel</th><th>Sent</th><th>Delivered</th><th>Failed</th><th>Replies</th></tr>
              </thead>
              <tbody>
                {channelPager.pageItems.map((c) => (
                  <tr key={c.channel}>
                    <td className="mono small" style={{ fontWeight: 700 }}>{c.channel.toUpperCase()}</td>
                    <td className="mono small">{c.sent}</td>
                    <td className="mono small">{c.delivered}</td>
                    <td className="mono small">{c.failed}</td>
                    <td className="mono small">{c.replies}</td>
                  </tr>
                ))}
                {report.byChannel.length === 0 && (
                  <tr><td colSpan={5} className="small muted">No message activity recorded in the last 30 days.</td></tr>
                )}
              </tbody>
            </table>
            <TablePager
              page={channelPager.page}
              totalPages={channelPager.totalPages}
              totalItems={report.byChannel.length}
              startIndex={channelPager.startIndex}
              endIndex={channelPager.endIndex}
              onPageChange={channelPager.setPage}
            />
          </div>
        </div>

        <form className="card" onSubmit={handleSpamCheck}>
          <h2>Spam &amp; Never-Say Pre-Flight Checker</h2>
          <label htmlFor="spam-subj">Subject</label>
          <input id="spam-subj" value={spamSubject} onChange={(e) => setSpamSubject(e.target.value)} />
          <label htmlFor="spam-body">Message Body</label>
          <textarea
            id="spam-body"
            value={spamBody}
            onChange={(e) => setSpamBody(e.target.value)}
            style={{ minHeight: 72 }}
            placeholder="Paste outreach copy to score deliverability & Never-Say compliance…"
          />
          <div className="row" style={{ justifyContent: "space-between", marginTop: 8 }}>
            <button type="submit" className="btn ghost" disabled={pending || !spamBody.trim()}>
              Run Pre-Flight Check
            </button>
            {spamResult && (
              <span className={`pill ${spamResult.score >= 25 || spamResult.neverSay.length ? "hot" : "won"}`}>
                Spam: {spamResult.score}/100 ({spamResult.level}) · {spamResult.neverSay.length} Never-Say
              </span>
            )}
          </div>
          {spamResult && (spamResult.warnings.length > 0 || spamResult.neverSay.length > 0) && (
            <div className="alert" style={{ marginTop: 8 }}>
              {[...spamResult.neverSay, ...spamResult.warnings].join(" · ")}
            </div>
          )}
        </form>
      </div>

      {/* Classified Inbound Replies & Human Correction UI */}
      <div className="card">
        <h2>Inbound Reply Classification &amp; Correction ({replies.length})</h2>
        <p className="small muted" style={{ marginTop: -4 }}>
          Every reply automatically halts active sequences, creates a follow-up task, and queues a suggested reply in Approvals. Correct any misclassified label below.
        </p>
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Lead</th>
                <th>Channel</th>
                <th>Reply Snippet</th>
                <th>Classification</th>
                <th>Correct Label</th>
              </tr>
            </thead>
            <tbody>
              {repliesPager.pageItems.map((r) => (
                <tr key={r.id}>
                  <td className="small muted">{when(r.received_at)}</td>
                  <td className="small">
                    {r.lead_id ? <Link href={`/leads/${r.lead_id}`} style={{ fontWeight: 700 }}>{r.lead_label}</Link> : r.lead_label}
                  </td>
                  <td className="mono small">{r.channel.toUpperCase()}</td>
                  <td className="small" title={r.body}>{r.body}</td>
                  <td title={r.corrected_by ? `Corrected by ${r.corrected_by}` : undefined}>
                    <span className={`pill ${r.classification === "interested" ? "hot" : r.classification === "unsubscribe" ? "lost" : "warm"}`}>
                      {r.classification}
                    </span>
                  </td>
                  <td className="cell-actions">
                    {canWrite ? (
                      <select
                        id={`reply-class-${r.id}`}
                        name={`reply_class_${r.id}`}
                        aria-label={`Correct classification for ${r.lead_label}`}
                        value={r.classification}
                        disabled={pending}
                        style={{ padding: "5px 30px 5px 10px", width: "auto" }}
                        onChange={(e) => handleCorrectReply(r.id, e.target.value as ReplyClassification)}
                      >
                        {REPLY_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                      </select>
                    ) : (
                      <span className="small muted">View only</span>
                    )}
                  </td>
                </tr>
              ))}
              {replies.length === 0 && (
                <tr>
                  <td colSpan={6} className="small muted">No inbound replies recorded yet.</td>
                </tr>
              )}
            </tbody>
          </table>
          <TablePager
            page={repliesPager.page}
            totalPages={repliesPager.totalPages}
            totalItems={replies.length}
            startIndex={repliesPager.startIndex}
            endIndex={repliesPager.endIndex}
            onPageChange={repliesPager.setPage}
          />
        </div>
      </div>
    </>
  );
}
