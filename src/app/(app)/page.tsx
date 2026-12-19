import Link from "next/link";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { requireStaff } from "@/lib/supabase/server";
import { ghs, shortTrackLabel, trackLabel, when, STAGES } from "@/lib/format";
import { sanitizeSingleLine } from "@/lib/sanitize";
import { getLeadSlaStatus } from "@/lib/team";
import BriefingButton from "@/components/BriefingButton";

export default async function Dashboard() {
  const staff = await requireStaff();
  const sb = supabaseAdmin();
  let query = sb
    .from("leads")
    .select("id,name,company,track,stage,temperature,score,est_value_ghs,source,created_at,first_contacted_at,last_contacted_at,sla_due_at,next_followup_at,ai_next_action,ai_scored_at,opted_out,assigned_to")
    .order("created_at", { ascending: false })
    .limit(5000);
  if (staff?.role === "agent") {
    const safeEmail = staff.email.replace(/[,()]/g, "");
    query = query.or(`assigned_to.is.null,assigned_to.ilike.${safeEmail}`);
  }
  const { data } = await query;
  const leads = data || [];
  const now = Date.now();
  const open = leads.filter((l) => l.stage !== "won" && l.stage !== "lost" && !l.opted_out);
  const weekAgo = now - 7 * 86400_000;

  const newThisWeek = leads.filter((l) => new Date(l.created_at).getTime() > weekAgo).length;
  const hot = open.filter((l) => l.temperature === "hot");
  const slaOverdue = open.filter((l) => getLeadSlaStatus(l, new Date(now)).overdue);
  const overdue = open.filter((l) => l.next_followup_at && new Date(l.next_followup_at).getTime() < now);
  const pipelineValue = open.reduce((s, l) => s + Number(l.est_value_ghs || 0), 0);
  const won = leads.filter((l) => l.stage === "won");
  const closed = won.length + leads.filter((l) => l.stage === "lost").length;
  const winRate = closed ? Math.round((won.length / closed) * 100) : 0;
  const unscored = leads.filter((l) => !l.ai_scored_at && !l.opted_out).length;

  const byStage = STAGES.map((s) => ({ s, n: leads.filter((l) => l.stage === s).length }));
  const maxStage = Math.max(1, ...byStage.map((x) => x.n));
  const tracks = ["b2c", "horeca", "manufacturer", "csr_beekeeping", "unknown"].map((t) => {
    const ls = leads.filter((l) => l.track === t);
    return { t, n: ls.length, value: ls.reduce((s, l) => s + Number(l.est_value_ghs || 0), 0) };
  });
  const bySource = Object.entries(
    leads.reduce<Record<string, number>>((a, l) => ((a[l.source] = (a[l.source] || 0) + 1), a), {})
  ).sort((a, b) => b[1] - a[1]);

  const greetingName = staff?.role === "admin" ? "Administrator" : "Sales Agent";

  return (
    <>
      {/* JICM Coms Monochrome Greeting Module */}
      <div className="greeting-banner">
        <div>
          <h1>Hello {greetingName},</h1>
          <p className="muted" style={{ margin: 0 }}>
            Live view of The Honey Palace Africa leads funnel across all four tracks.
          </p>
        </div>
        <span className="live-badge">✦ Live Pipeline</span>
      </div>

      {/* Monochrome KPI Stat Cards */}
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <Link href="/leads" className="card stat" style={{ textDecoration: "none" }}>
          <div className="stat-head">
            <span className="stat-kicker">Total Leads</span>
            <span className="stat-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
              </svg>
            </span>
          </div>
          <div className="n">{leads.length}</div>
          <div className="l">{newThisWeek} new this week</div>
        </Link>

        <Link href="/leads?temp=hot" className="card stat" style={{ textDecoration: "none" }}>
          <div className="stat-head">
            <span className="stat-kicker">Hot Open</span>
            <span className="stat-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
              </svg>
            </span>
          </div>
          <div className="n">{hot.length}</div>
          <div className="l">Priority follow-ups</div>
        </Link>

        <Link href="/pipeline" className="card stat" style={{ textDecoration: "none" }}>
          <div className="stat-head">
            <span className="stat-kicker">Pipeline Value</span>
            <span className="stat-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                <line x1="12" y1="1" x2="12" y2="23" />
                <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
              </svg>
            </span>
          </div>
          <div className="n">{ghs(pipelineValue)}</div>
          <div className="l">AI estimated open value</div>
        </Link>

        <Link href="/my-leads" className="card stat" style={{ textDecoration: "none" }}>
          <div className="stat-head">
            <span className="stat-kicker">SLA Overdue / Win</span>
            <span className="stat-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" />
                <polyline points="12 7 12 12 15 15" />
              </svg>
            </span>
          </div>
          <div className="n">{slaOverdue.length}</div>
          <div className="l">SLA overdue ({overdue.length} follow-ups) · {winRate}% win</div>
        </Link>
      </div>

      {/* Monochrome Quick Actions Strip (JICM Coms style) */}
      <div className="card" style={{ marginBottom: 16 }}>
        <h3>Quick Actions</h3>
        <div className="shortcuts">
          <Link href="/discover" className="shortcut-tile">
            <span className="shortcut-icon" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />
              </svg>
            </span>
            <span>AI Lead Engine</span>
          </Link>
          <Link href="/leads/new" className="shortcut-tile">
            <span className="shortcut-icon" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </span>
            <span>Add Lead</span>
          </Link>
          <Link href="/my-leads" className="shortcut-tile">
            <span className="shortcut-icon" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                <circle cx="12" cy="7" r="4" />
              </svg>
            </span>
            <span>My Leads</span>
          </Link>
          <Link href="/pipeline" className="shortcut-tile">
            <span className="shortcut-icon" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="4" width="5" height="16" rx="1.2" />
                <rect x="10" y="4" width="5" height="11" rx="1.2" />
                <rect x="17" y="4" width="4" height="14" rx="1.2" />
              </svg>
            </span>
            <span>Pipeline</span>
          </Link>
          {staff?.role === "admin" ? (
            <>
              <Link href="/import" className="shortcut-tile">
                <span className="shortcut-icon" aria-hidden="true">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 3v12" />
                    <path d="m7 10 5 5 5-5" />
                    <path d="M4 19h16" />
                  </svg>
                </span>
                <span>Import CSV</span>
              </Link>
              <Link href="/analytics" className="shortcut-tile">
                <span className="shortcut-icon" aria-hidden="true">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="18" y1="20" x2="18" y2="10" />
                    <line x1="12" y1="20" x2="12" y2="4" />
                    <line x1="6" y1="20" x2="6" y2="14" />
                  </svg>
                </span>
                <span>Analytics</span>
              </Link>
            </>
          ) : (
            <Link href="/notifications" className="shortcut-tile">
              <span className="shortcut-icon" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                  <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                </svg>
              </span>
              <span>Notifications</span>
            </Link>
          )}
        </div>
      </div>

      {/* AI Daily Briefing */}
      <div className="card" style={{ marginBottom: 16 }}>
        <h2>Today&apos;s AI Briefing</h2>
        <BriefingButton unscored={unscored} />
      </div>

      {/* Stage & Track Breakdown */}
      <div className="grid g2">
        <div className="card">
          <h2>Pipeline by Stage</h2>
          <div className="card-white">
            {byStage.map(({ s, n }) => (
              <div key={s} style={{ marginBottom: 11 }}>
                <div className="row" style={{ justifyContent: "space-between", marginBottom: 4 }}>
                  <span style={{ textTransform: "capitalize", fontWeight: 600, fontSize: 13 }}>{s}</span>
                  <b className="mono">{n}</b>
                </div>
                <div className="bar"><i style={{ width: `${(n / maxStage) * 100}%` }} /></div>
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <h2>By Track</h2>
          <div className="card-white">
            <table className="kv-table">
              <tbody>
                {tracks.map((t) => (
                  <tr key={t.t}>
                    <td style={{ fontWeight: 600 }}>{trackLabel(t.t)}</td>
                    <td className="mono" style={{ textAlign: "right" }}>{t.n}</td>
                    <td className="muted mono" style={{ textAlign: "right" }}>{ghs(t.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3 style={{ marginTop: 16 }}>By Source</h3>
          <div className="row">
            {bySource.map(([s, n]) => (
              <span key={s} className="pill">{sanitizeSingleLine(s, 60)} · {n}</span>
            ))}
          </div>
        </div>
      </div>

      {/* Hottest Open Leads Table */}
      <div className="card" style={{ marginTop: 16 }}>
        <div className="row" style={{ justifyContent: "space-between", marginBottom: 12 }}>
          <h2 style={{ margin: 0 }}>Act Now — Hottest Open Leads</h2>
          <Link href="/leads" className="btn ghost" style={{ padding: "6px 12px", fontSize: 12 }}>
            View All →
          </Link>
        </div>
        <div className="tablewrap">
          <table>
            <thead>
              <tr><th>Lead</th><th>Track</th><th>Score</th><th>AI Next Action</th><th>Follow-up</th></tr>
            </thead>
            <tbody>
              {[...open].sort((a, b) => b.score - a.score).slice(0, 10).map((l) => {
                const name = sanitizeSingleLine(l.name, 120) || sanitizeSingleLine(l.company, 120) || "Unnamed";
                const company = sanitizeSingleLine(l.company, 120);
                const nextAction = sanitizeSingleLine(l.ai_next_action, 300);
                return (
                  <tr key={l.id}>
                    <td title={company ? `${name} — ${company}` : name}>
                      <Link href={`/leads/${l.id}`} style={{ fontWeight: 700 }}>{name}</Link>
                    </td>
                    <td className="small">{shortTrackLabel(l.track)}</td>
                    <td><span className={`pill ${l.temperature}`}>{l.score}</span></td>
                    <td className="small" title={nextAction || undefined}>
                      {nextAction || <span className="muted">Not scored yet</span>}
                    </td>
                    <td className="small mono">{when(l.next_followup_at)}</td>
                  </tr>
                );
              })}
              {open.length === 0 && (
                <tr><td colSpan={5} className="muted">No open leads yet. Import your contacts or embed the capture forms.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
