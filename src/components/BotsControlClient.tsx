"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import {
  runLeadResearcherNowAction,
  runOutreachDrafterNowAction,
  updateBotConfigAction,
  updateGlobalSpendCapAction,
} from "@/app/actions";
import { when } from "@/lib/format";
import type { BotRecord, BotRunSummary } from "@/modules/bots/runner";
import type { ClaudeModelTier } from "@/modules/ai/claude";
import { TablePager, useTablePagination } from "./PaginatedTable";

export default function BotsControlClient({
  initialBots,
  initialRuns,
  initialGlobalSpent,
  initialGlobalCap,
  claudeConfigured,
}: {
  initialBots: BotRecord[];
  initialRuns: BotRunSummary[];
  initialGlobalSpent: number;
  initialGlobalCap: number;
  claudeConfigured: boolean;
}) {
  const [bots, setBots] = useState<BotRecord[]>(initialBots);
  const [runs, setRuns] = useState<BotRunSummary[]>(initialRuns);
  const runsPager = useTablePagination(runs, 10);
  const [globalCap, setGlobalCap] = useState(String(initialGlobalCap));
  const [pilotBrief, setPilotBrief] = useState(
    "Find 3 boutique hotels or bakeries in Osu and East Legon, Accra interested in bulk 25L raw honey."
  );
  const [pilotTrack, setPilotTrack] = useState<"horeca" | "manufacturer" | "b2c" | "csr_beekeeping">("horeca");
  const [pilotLoc, setPilotLoc] = useState("Accra, Ghana");
  const [pilotUrls, setPilotUrls] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();

  const saveGlobalCap = () => {
    setErr("");
    setMsg("");
    const num = Number(globalCap);
    start(async () => {
      const res = await updateGlobalSpendCapAction(num);
      if ("error" in res && res.error) setErr(res.error);
      else setMsg(`Updated global monthly spend cap to $${num.toFixed(2)}.`);
    });
  };

  const updateBot = (b: BotRecord, patch: Partial<BotRecord>) => {
    setErr("");
    setMsg("");
    const next = { ...b, ...patch };
    start(async () => {
      const res = await updateBotConfigAction({
        botId: b.id,
        status: next.status === "cap_reached" ? "paused" : next.status,
        modelTier: next.model_tier,
        spendCapUsd: next.spend_cap_usd,
        schedule: next.schedule,
      });
      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }
      setBots((prev) => prev.map((x) => (x.id === b.id ? next : x)));
      setMsg(`Updated ${b.name}.`);
    });
  };

  const runPilotNow = (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setMsg("");
    const urls = pilotUrls
      .split(/[\n,\s]+/)
      .map((s) => s.trim())
      .filter((s) => /^https?:\/\//i.test(s));

    start(async () => {
      const res = await runLeadResearcherNowAction({
        brief: pilotBrief,
        track: pilotTrack,
        location: pilotLoc,
        targetUrls: urls,
      });
      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }
      if ("notice" in res) {
        if (!res.ok) setErr(res.notice);
        else setMsg(res.notice);
      }
      if ("runId" in res && res.runId) {
        setRuns((prev) => [
          {
            id: res.runId!,
            bot_id: bots.find((b) => b.slug === "lead_researcher")?.id || "pilot",
            bot_slug: "lead_researcher",
            started_at: new Date().toISOString(),
            finished_at: new Date().toISOString(),
            status: res.status,
            model: "claude-sonnet-5-5",
            tokens_in: 0,
            tokens_out: 0,
            cost_usd: 0,
            input_summary: pilotBrief.slice(0, 140),
            output_ref: { leads_saved: res.leadsSaved, drafts_created: res.draftsCreated },
            error: res.ok ? null : res.notice,
          },
          ...prev,
        ]);
      }
    });
  };

  const capNum = Math.max(1, Number(globalCap) || initialGlobalCap);
  const pct = Math.min(100, Math.round((initialGlobalSpent / capNum) * 100));

  return (
    <>
      <div className="greeting-banner">
        <div>
          <h1>AI Agent Team</h1>
          <p className="muted" style={{ margin: 0 }}>
            Least-privilege bot controls, Claude model routing (Haiku / Sonnet / Opus), and hard monthly USD spend caps. Bots never send messages directly.
          </p>
        </div>
        <span className="live-badge">
          {claudeConfigured ? "Claude API Key Configured" : "Claude Fallback / Dry Mode"}
        </span>
      </div>

      {err && <div className="alert" role="alert">{err}</div>}
      {msg && (
        <div className="card-white" role="status" style={{ marginBottom: 14, borderColor: "#000000", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
          <span className="small" style={{ fontWeight: 600 }}>{msg}</span>
          <Link href="/approvals" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }}>
            Review Drafts →
          </Link>
        </div>
      )}

      {/* Global Monthly Spend Cap */}
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-end" }}>
          <div style={{ flex: 1, minWidth: 220 }}>
            <h2>Global Monthly AI Spend Cap</h2>
            <div className="small muted">
              Spent this month: <strong>${initialGlobalSpent.toFixed(4)}</strong> of <strong>${capNum.toFixed(2)} USD</strong> ({pct}%)
            </div>
            <div className="bar" style={{ marginTop: 8 }}>
              <i style={{ width: `${pct}%` }} />
            </div>
          </div>
          <div className="row" style={{ alignItems: "flex-end" }}>
            <div>
              <label htmlFor="global-cap">Global Cap (USD)</label>
              <input id="global-cap" type="number" min={1} max={10000} step={1} value={globalCap} onChange={(e) => setGlobalCap(e.target.value)} style={{ width: 120 }} />
            </div>
            <button type="button" className="btn" disabled={pending} onClick={saveGlobalCap}>
              Save Cap
            </button>
          </div>
        </div>
      </div>

      {/* 4 Managed Bots */}
      <div className="grid g2" style={{ marginBottom: 16 }}>
        {bots.map((b) => (
          <article key={b.id} className="card">
            <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
              <div>
                <h2 style={{ marginBottom: 2 }}>{b.name}</h2>
                <div className="small muted">{b.role}</div>
              </div>
              <span className={`pill ${b.status === "active" ? "won" : b.status === "cap_reached" ? "hot" : "cold"}`}>
                {b.status.toUpperCase()}
              </span>
            </div>

            <div className="row" style={{ marginTop: 10, gap: 5 }}>
              {b.allowed_tools.map((t) => (
                <span key={t} className="pill cold mono" style={{ fontSize: 11 }}>{t}</span>
              ))}
            </div>

            <div className="grid g2" style={{ marginTop: 12 }}>
              <div>
                <label htmlFor={`bot-model-${b.id}`}>Model Tier</label>
                <select
                  id={`bot-model-${b.id}`}
                  name={`bot_model_${b.id}`}
                  value={b.model_tier}
                  disabled={pending}
                  onChange={(e) => updateBot(b, { model_tier: e.target.value as ClaudeModelTier })}
                >
                  <option value="haiku">Claude Haiku 5.5 (fast scoring)</option>
                  <option value="sonnet">Claude Sonnet 5.5 (default)</option>
                  <option value="opus">Claude Opus 5.5 (strategy)</option>
                </select>
              </div>
              <div>
                <label htmlFor={`bot-cap-${b.id}`}>Bot Monthly Cap (USD)</label>
                <input
                  id={`bot-cap-${b.id}`}
                  name={`bot_cap_${b.id}`}
                  type="number"
                  min={0}
                  max={5000}
                  step={1}
                  value={b.spend_cap_usd}
                  onChange={(e) =>
                    setBots((prev) =>
                      prev.map((x) => (x.id === b.id ? { ...x, spend_cap_usd: Number(e.target.value) || 0 } : x))
                    )
                  }
                  onBlur={() => updateBot(b, { spend_cap_usd: b.spend_cap_usd })}
                />
              </div>
            </div>

            <div className="row" style={{ justifyContent: "space-between", marginTop: 12 }}>
              <span className="small muted mono">
                Month: ${b.spent_this_month_usd.toFixed(4)} · {b.tokens_in_month + b.tokens_out_month} tokens · cron: {b.schedule}
              </span>
              <button
                type="button"
                className={`btn${b.status === "active" ? " ghost" : ""}`}
                disabled={pending}
                onClick={() => updateBot(b, { status: b.status === "active" ? "paused" : "active" })}
              >
                {b.status === "active" ? "Pause Bot" : "Activate Bot"}
              </button>
            </div>
          </article>
        ))}
      </div>

      {/* Lead Researcher Pilot Manual Trigger */}
      <form className="card" onSubmit={runPilotNow} style={{ marginBottom: 16 }}>
        <h2>Run Lead Researcher Pilot Now</h2>
        <p className="small muted" style={{ marginTop: -6 }}>
          Finds &amp; verifies prospects, scores fit + intent, dedupes into the CRM, and creates pending intro drafts in Approvals (never sends automatically).
        </p>
        <label htmlFor="pilot-brief">Research Brief</label>
        <textarea id="pilot-brief" value={pilotBrief} onChange={(e) => setPilotBrief(e.target.value)} style={{ minHeight: 72 }} />
        <div className="grid g2" style={{ marginTop: 8 }}>
          <div>
            <label htmlFor="pilot-track">Track</label>
            <select id="pilot-track" value={pilotTrack} onChange={(e) => setPilotTrack(e.target.value as typeof pilotTrack)}>
              <option value="horeca">HoReCa</option>
              <option value="manufacturer">Manufacturer</option>
              <option value="b2c">B2C</option>
              <option value="csr_beekeeping">CSR / Beekeeping</option>
            </select>
          </div>
          <div>
            <label htmlFor="pilot-loc">Location</label>
            <input id="pilot-loc" value={pilotLoc} onChange={(e) => setPilotLoc(e.target.value)} />
          </div>
        </div>
        <label htmlFor="pilot-urls">Optional Public URLs to Scrape (one per line)</label>
        <textarea id="pilot-urls" value={pilotUrls} onChange={(e) => setPilotUrls(e.target.value)} style={{ minHeight: 56 }} placeholder="https://..." />
        <p style={{ marginBottom: 0 }}>
          <button type="submit" className="btn" disabled={pending}>
            {pending ? "Running Lead Researcher…" : "Run Lead Researcher Pilot"}
          </button>
        </p>
      </form>

      {/* Outreach Drafter Manual Trigger */}
      <div className="card" style={{ marginBottom: 16 }}>
        <h2>Run Outreach Drafter Now</h2>
        <p className="small muted" style={{ marginTop: -6 }}>
          Generates personalized 1:1 outreach drafts for top open non-suppressed leads and sends them to Approvals (never sends directly).
        </p>
        <div className="row" style={{ gap: 8 }}>
          <button
            type="button"
            className="btn ghost"
            disabled={pending}
            onClick={() => {
              setErr("");
              setMsg("");
              start(async () => {
                const res = await runOutreachDrafterNowAction({ maxLeads: 5 });
                if ("error" in res && res.error) setErr(res.error);
                else if ("notice" in res) {
                  if (!res.ok) setErr(res.notice);
                  else setMsg(res.notice);
                }
              });
            }}
          >
            Draft Personalized Outreach (Up to 5 Leads)
          </button>
          <Link href="/outreach" className="btn ghost">Open Outreach Engine →</Link>
        </div>
      </div>

      {/* Run History */}
      <div className="card">
        <h2>Bot Run History ({runs.length})</h2>
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Bot</th>
                <th>Status</th>
                <th>Model</th>
                <th>Tokens (In / Out)</th>
                <th>Cost</th>
                <th>Summary &amp; Output</th>
              </tr>
            </thead>
            <tbody>
              {runsPager.pageItems.map((r) => {
                const detail = [
                  r.input_summary || "—",
                  r.error ? `Error: ${r.error}` : "",
                  typeof r.output_ref?.drafts_created === "number"
                    ? `Leads: ${String(r.output_ref.leads_saved ?? 0)} · Drafts: ${String(r.output_ref.drafts_created)}`
                    : "",
                ].filter(Boolean).join(" · ");
                return (
                  <tr key={r.id}>
                    <td className="small muted">{when(r.started_at)}</td>
                    <td className="small" style={{ fontWeight: 700 }}>{r.bot_slug || "bot"}</td>
                    <td><span className={`pill ${r.status === "succeeded" ? "won" : r.status === "paused_skipped" ? "cold" : "hot"}`}>{r.status}</span></td>
                    <td className="small mono">{r.model || "—"}</td>
                    <td className="small mono">{r.tokens_in} / {r.tokens_out}</td>
                    <td className="small mono cell-num">${r.cost_usd.toFixed(4)}</td>
                    <td className="small" title={detail}>{detail}</td>
                  </tr>
                );
              })}
              {runs.length === 0 && (
                <tr>
                  <td colSpan={7} className="small muted">No bot runs recorded yet. Trigger the Lead Researcher pilot above to see run telemetry.</td>
                </tr>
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
