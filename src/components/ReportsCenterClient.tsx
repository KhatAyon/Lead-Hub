"use client";

import { useState, useTransition } from "react";
import { runAnalystReportAction } from "@/app/actions";
import { ghs, when } from "@/lib/format";
import type { ReconciledReportMetrics, SavedReportRecord } from "@/modules/reports/service";

export default function ReportsCenterClient({
  liveMetrics,
  initialReports,
  canWrite,
}: {
  liveMetrics: ReconciledReportMetrics;
  initialReports: SavedReportRecord[];
  canWrite: boolean;
}) {
  const [reports, setReports] = useState<SavedReportRecord[]>(initialReports);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();

  const handleGenerate = (type: "weekly" | "monthly") => {
    setErr("");
    setMsg("");
    start(async () => {
      const res = await runAnalystReportAction(type);
      if (!res.ok) {
        setErr(res.notice);
        return;
      }
      if (res.report) {
        setReports((prev) => [res.report!, ...prev]);
      }
      setMsg(res.notice);
    });
  };

  return (
    <>
      <div className="greeting-banner">
        <div>
          <h1>Performance Reports &amp; AI Analyst</h1>
          <p className="muted" style={{ margin: 0 }}>
            Automated weekly &amp; monthly reports reconciled strictly against CRM, messages, meetings, Paystack quotes, web events &amp; AI spend.
          </p>
        </div>
        {canWrite && (
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="btn" disabled={pending} onClick={() => handleGenerate("weekly")}>
              {pending ? "Compiling…" : "Generate Weekly Report"}
            </button>
            <button type="button" className="btn ghost" disabled={pending} onClick={() => handleGenerate("monthly")}>
              Generate Monthly Report
            </button>
          </div>
        )}
      </div>

      {err && <div className="alert" role="alert">{err}</div>}
      {msg && <div className="card-white" role="status" style={{ marginBottom: 14, borderColor: "#000000", fontWeight: 600 }}>{msg}</div>}

      {/* Reconciled Live 7-Day Snapshot */}
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <div className="card">
          <div className="small muted">7-Day Funnel</div>
          <div style={{ fontSize: 26, fontWeight: 800, marginTop: 4 }}>{liveMetrics.funnel.leads} leads</div>
          <div className="small muted">{liveMetrics.funnel.meetings} meetings · {liveMetrics.funnel.wonDeals} won</div>
        </div>
        <div className="card">
          <div className="small muted">Revenue (7d Won / Paid)</div>
          <div style={{ fontSize: 26, fontWeight: 800, marginTop: 4 }}>{ghs(liveMetrics.funnel.revenueGhs)}</div>
          <div className="small muted">{liveMetrics.funnel.proposals} proposals / quotes</div>
        </div>
        <div className="card">
          <div className="small muted">AI Spend &amp; CPL / CAC</div>
          <div style={{ fontSize: 26, fontWeight: 800, marginTop: 4 }}>${liveMetrics.costs.aiSpendUsd.toFixed(4)}</div>
          <div className="small muted">CPL ${liveMetrics.costs.cplUsd.toFixed(4)} · CAC ${liveMetrics.costs.cacUsd.toFixed(4)}</div>
        </div>
        <div className="card">
          <div className="small muted">Social &amp; Web Activity</div>
          <div style={{ fontSize: 26, fontWeight: 800, marginTop: 4 }}>{liveMetrics.social.publishedPosts} posts</div>
          <div className="small muted">{liveMetrics.web.pageViews} views · {liveMetrics.web.leadMagnetsDelivered} magnets</div>
        </div>
      </div>

      {/* Saved Reports Archive + Exports */}
      <div className="card">
        <h2>Generated Weekly &amp; Monthly Reports ({reports.length})</h2>
        <div className="grid" style={{ gap: 12 }}>
          {reports.map((r) => (
            <article key={r.id} className="card-white">
              <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start", marginBottom: 6 }}>
                <div>
                  <div className="row" style={{ gap: 8 }}>
                    <span className="pill hot">{r.type.toUpperCase()}</span>
                    <strong>{r.title}</strong>
                  </div>
                  <div className="small muted" style={{ marginTop: 4 }}>
                    Generated {when(r.created_at)} · Delivered via {r.delivery_channels?.join(", ") || "in_app"}
                  </div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <a href={`/api/reports/${r.id}/export?format=csv`} className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }}>
                    Export CSV
                  </a>
                  <a href={`/api/reports/${r.id}/export?format=xls`} className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }}>
                    Export Excel
                  </a>
                  <a href={`/api/reports/${r.id}/export?format=pdf`} target="_blank" rel="noopener noreferrer" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }}>
                    PDF / Print ↗
                  </a>
                </div>
              </div>
              <div className="small" style={{ whiteSpace: "pre-wrap", marginTop: 6 }}>{r.summary}</div>
            </article>
          ))}
          {reports.length === 0 && (
            <div className="small muted">No generated reports yet. Click Generate Weekly Report above to compile &amp; deliver your first report.</div>
          )}
        </div>
      </div>
    </>
  );
}
