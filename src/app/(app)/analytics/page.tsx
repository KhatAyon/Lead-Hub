import { redirect } from "next/navigation";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { requireStaff } from "@/lib/supabase/server";
import { ghs, shortTrackLabel, trackLabel } from "@/lib/format";
import { describeScoreCorrelation, formatResponseMinutes } from "@/lib/attribution";
import { sanitizeSingleLine } from "@/lib/sanitize";
import { PaginatedTable } from "@/components/PaginatedTable";

type OverviewRow = {
  total_leads: number;
  won_leads: number;
  lost_leads: number;
  open_leads: number;
  closed_leads: number;
  closed_win_rate_pct: number | null;
  overall_win_rate_pct: number | null;
  won_revenue_ghs: number;
  pipeline_value_ghs: number;
  contacted_leads: number;
  median_response_minutes: number | null;
  avg_response_minutes: number | null;
  p90_response_minutes: number | null;
  score_win_correlation: number | null;
};

type TrackFunnelRow = {
  track: string;
  total_leads: number;
  stage_new: number;
  reached_contacted: number;
  reached_qualified: number;
  reached_quoted: number;
  won_leads: number;
  lost_leads: number;
  closed_win_rate_pct: number | null;
  overall_win_rate_pct: number | null;
  won_revenue_ghs: number;
  pipeline_value_ghs: number;
  avg_score: number | null;
};

type SourceFunnelRow = {
  source: string;
  total_leads: number;
  reached_contacted: number;
  reached_qualified: number;
  reached_quoted: number;
  won_leads: number;
  lost_leads: number;
  open_leads: number;
  closed_win_rate_pct: number | null;
  overall_win_rate_pct: number | null;
  won_revenue_ghs: number;
  pipeline_value_ghs: number;
  avg_won_deal_ghs: number;
  median_response_minutes: number | null;
};

type ResponseTimeRow = {
  track: string;
  contacted_count: number;
  within_15m: number;
  within_1h: number;
  within_24h: number;
  over_24h: number;
  median_minutes: number | null;
  avg_minutes: number | null;
  p90_minutes: number | null;
};

type WeeklyCohortRow = {
  cohort_week: string;
  leads_created: number;
  contacted_leads: number;
  qualified_leads: number;
  quoted_leads: number;
  won_leads: number;
  lost_leads: number;
  closed_win_rate_pct: number | null;
  won_revenue_ghs: number;
  avg_score: number | null;
  median_response_minutes: number | null;
};

type ScoreBucketRow = {
  bucket_order: number;
  score_bucket: string;
  total_leads: number;
  closed_leads: number;
  won_leads: number;
  lost_leads: number;
  closed_win_rate_pct: number | null;
  overall_win_rate_pct: number | null;
  avg_score: number | null;
  won_revenue_ghs: number;
};

type PromoRow = {
  promo_code: string;
  usage_events: number;
  linked_leads: number;
  won_leads: number;
  closed_win_rate_pct: number | null;
  won_revenue_ghs: number;
  recorded_quote_order_ghs: number;
};

type CampaignRow = {
  touch_model: "first_touch" | "last_touch";
  campaign: string;
  channel_source: string;
  total_leads: number;
  won_leads: number;
  closed_win_rate_pct: number | null;
  won_revenue_ghs: number;
};

function pct(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${Number(v).toFixed(1)}%`;
}

function barWidth(value: number, max: number): string {
  if (max <= 0 || value <= 0) return "0%";
  return `${Math.max(2, Math.min(100, Math.round((value / max) * 100)))}%`;
}

export default async function AnalyticsPage() {
  const admin = await requireStaff("admin");
  if (!admin) redirect("/my-leads");
  const sb = supabaseAdmin();

  // Execute all server-side SQL aggregate views in parallel (never fetches raw lead rows)
  const [
    overviewRes,
    trackRes,
    sourceRes,
    responseRes,
    cohortRes,
    scoreRes,
    promoRes,
    campaignRes,
  ] = await Promise.all([
    sb.from("analytics_overview").select("*").maybeSingle(),
    sb.from("analytics_funnel_by_track").select("*"),
    sb.from("analytics_funnel_by_source").select("*"),
    sb.from("analytics_response_time").select("*"),
    sb.from("analytics_weekly_cohorts").select("*"),
    sb.from("analytics_score_vs_win").select("*").order("bucket_order", { ascending: true }),
    sb.from("analytics_promo_attribution").select("*"),
    sb.from("analytics_campaign_attribution").select("*"),
  ]);

  const overview: OverviewRow = (overviewRes.data as OverviewRow | null) || {
    total_leads: 0,
    won_leads: 0,
    lost_leads: 0,
    open_leads: 0,
    closed_leads: 0,
    closed_win_rate_pct: null,
    overall_win_rate_pct: null,
    won_revenue_ghs: 0,
    pipeline_value_ghs: 0,
    contacted_leads: 0,
    median_response_minutes: null,
    avg_response_minutes: null,
    p90_response_minutes: null,
    score_win_correlation: null,
  };

  const trackRows = (trackRes.data || []) as TrackFunnelRow[];
  const sourceRows = (sourceRes.data || []) as SourceFunnelRow[];
  const responseRows = (responseRes.data || []) as ResponseTimeRow[];
  const cohortRows = (cohortRes.data || []) as WeeklyCohortRow[];
  const scoreRows = (scoreRes.data || []) as ScoreBucketRow[];
  const promoRows = (promoRes.data || []) as PromoRow[];
  const campaignRows = (campaignRes.data || []) as CampaignRow[];

  const maxTrackTotal = Math.max(1, ...trackRows.map((r) => Number(r.total_leads || 0)));
  const maxSourceRevenue = Math.max(1, ...sourceRows.map((r) => Number(r.won_revenue_ghs || 0)));
  const maxCohortCreated = Math.max(1, ...cohortRows.map((r) => Number(r.leads_created || 0)));
  const maxPromoLeads = Math.max(1, ...promoRows.map((r) => Number(r.linked_leads || 0)));

  const totalWithin15 = responseRows.reduce((s, r) => s + Number(r.within_15m || 0), 0);
  const totalWithin1h = responseRows.reduce((s, r) => s + Number(r.within_1h || 0), 0);
  const totalWithin24h = responseRows.reduce((s, r) => s + Number(r.within_24h || 0), 0);
  const totalOver24h = responseRows.reduce((s, r) => s + Number(r.over_24h || 0), 0);
  const totalContactedForSla = Math.max(1, totalWithin15 + totalWithin1h + totalWithin24h + totalOver24h);

  const firstTouchCampaigns = campaignRows.filter((c) => c.touch_model === "first_touch");
  const lastTouchCampaigns = campaignRows.filter((c) => c.touch_model === "last_touch");

  const correlationNote = describeScoreCorrelation(overview.score_win_correlation, overview.closed_leads);

  return (
    <>
      <h1>Attribution &amp; Funnel Analytics</h1>
      <p className="muted">
        Computed via server-side PostgreSQL aggregate views. Every visual chart includes an accessible data table directly underneath.
      </p>

      {/* KPI Strip */}
      <div className="grid g4" style={{ marginTop: 14, marginBottom: 16 }}>
        <div className="card">
          <div className="small muted">Total Leads</div>
          <div style={{ fontSize: 28, fontWeight: 800, marginTop: 4 }}>{overview.total_leads.toLocaleString()}</div>
          <div className="small muted">{overview.open_leads.toLocaleString()} open · {overview.closed_leads.toLocaleString()} closed</div>
        </div>
        <div className="card">
          <div className="small muted">Closed Win Rate</div>
          <div style={{ fontSize: 28, fontWeight: 800, marginTop: 4 }}>{pct(overview.closed_win_rate_pct)}</div>
          <div className="small muted">{overview.won_leads.toLocaleString()} won · {overview.lost_leads.toLocaleString()} lost</div>
        </div>
        <div className="card">
          <div className="small muted">Won Revenue</div>
          <div style={{ fontSize: 28, fontWeight: 800, marginTop: 4 }}>{ghs(overview.won_revenue_ghs)}</div>
          <div className="small muted">Open pipeline: {ghs(overview.pipeline_value_ghs)}</div>
        </div>
        <div className="card">
          <div className="small muted">Median Response Time</div>
          <div style={{ fontSize: 28, fontWeight: 800, marginTop: 4 }}>{formatResponseMinutes(overview.median_response_minutes)}</div>
          <div className="small muted">
            Avg {formatResponseMinutes(overview.avg_response_minutes)} · P90 {formatResponseMinutes(overview.p90_response_minutes)}
          </div>
        </div>
      </div>

      {/* 1. Funnel Conversion by Track */}
      <section className="card" style={{ marginBottom: 16 }} aria-labelledby="h-track-funnel">
        <h2 id="h-track-funnel">Funnel Conversion by Track</h2>
        <div
          role="img"
          aria-label="Horizontal bar chart showing total leads and won leads across each business track"
          style={{ display: "grid", gap: 10, margin: "12px 0 18px" }}
        >
          {trackRows.map((r) => (
            <div key={r.track} style={{ display: "grid", gap: 4 }}>
              <div className="row" style={{ justifyContent: "space-between", fontSize: 12.5 }}>
                <span style={{ fontWeight: 600 }}>{trackLabel(r.track)}</span>
                <span className="mono muted">
                  {r.total_leads} leads · {r.won_leads} won ({pct(r.closed_win_rate_pct)} closed win rate)
                </span>
              </div>
              <div style={{ height: 14, background: "#f4f4f5", borderRadius: 6, overflow: "hidden", position: "relative" }}>
                <div style={{ width: barWidth(r.total_leads, maxTrackTotal), height: "100%", background: "#d4d4d8" }} />
                <div
                  style={{
                    position: "absolute",
                    inset: 0,
                    width: barWidth(r.reached_quoted, maxTrackTotal),
                    height: "100%",
                    background: "#71717a",
                  }}
                />
                <div
                  style={{
                    position: "absolute",
                    inset: 0,
                    width: barWidth(r.won_leads, maxTrackTotal),
                    height: "100%",
                    background: "#000000",
                  }}
                />
              </div>
            </div>
          ))}
          <div className="row small muted" style={{ gap: 14 }}>
            <span>■ Black: Won</span>
            <span style={{ color: "#71717a" }}>■ Dark Grey: Quoted+</span>
            <span style={{ color: "#a1a1aa" }}>■ Light Grey: Total Leads</span>
          </div>
        </div>

        <PaginatedTable
          caption="Accessible data table: Funnel conversion stages, closed win rate, and revenue by track"
          colSpan={10}
          emptyMessage="No lead data yet."
          head={
            <tr>
              <th scope="col">Track</th>
              <th scope="col">Total</th>
              <th scope="col">Contacted+</th>
              <th scope="col">Qualified+</th>
              <th scope="col">Quoted+</th>
              <th scope="col">Won</th>
              <th scope="col">Lost</th>
              <th scope="col">Closed Win %</th>
              <th scope="col">Won Revenue</th>
              <th scope="col">Avg Score</th>
            </tr>
          }
          rows={trackRows.map((r) => (
            <tr key={r.track}>
              <td style={{ fontWeight: 600 }}>{shortTrackLabel(r.track)}</td>
              <td className="mono">{r.total_leads}</td>
              <td className="mono">{r.reached_contacted}</td>
              <td className="mono">{r.reached_qualified}</td>
              <td className="mono">{r.reached_quoted}</td>
              <td className="mono">{r.won_leads}</td>
              <td className="mono">{r.lost_leads}</td>
              <td className="mono">{pct(r.closed_win_rate_pct)}</td>
              <td className="mono">{ghs(r.won_revenue_ghs)}</td>
              <td className="mono">{r.avg_score ?? "—"}</td>
            </tr>
          ))}
        />
      </section>

      {/* 2. Win Rate & Revenue by Source */}
      <section className="card" style={{ marginBottom: 16 }} aria-labelledby="h-source-funnel">
        <h2 id="h-source-funnel">Funnel Conversion, Win Rate &amp; Revenue by Source</h2>
        <div
          role="img"
          aria-label="Horizontal bar chart comparing won revenue in GHS by lead acquisition source"
          style={{ display: "grid", gap: 10, margin: "12px 0 18px" }}
        >
          {sourceRows.map((r) => (
            <div key={r.source} style={{ display: "grid", gap: 4 }}>
              <div className="row" style={{ justifyContent: "space-between", fontSize: 12.5 }}>
                <span className="mono" style={{ fontWeight: 600 }}>{sanitizeSingleLine(r.source, 60)}</span>
                <span className="mono muted">
                  {ghs(r.won_revenue_ghs)} · {pct(r.closed_win_rate_pct)} win ({r.won_leads}/{r.won_leads + r.lost_leads} closed)
                </span>
              </div>
              <div style={{ height: 12, background: "#f4f4f5", borderRadius: 6, overflow: "hidden" }}>
                <div style={{ width: barWidth(r.won_revenue_ghs, maxSourceRevenue), height: "100%", background: "#000000" }} />
              </div>
            </div>
          ))}
        </div>

        <PaginatedTable
          caption="Accessible data table: Funnel volume, win rate, won revenue, pipeline value, and median response time by source"
          colSpan={10}
          emptyMessage="No source data yet."
          head={
            <tr>
              <th scope="col">Source</th>
              <th scope="col">Leads</th>
              <th scope="col">Contacted+</th>
              <th scope="col">Quoted+</th>
              <th scope="col">Won</th>
              <th scope="col">Lost</th>
              <th scope="col">Closed Win %</th>
              <th scope="col">Won Revenue</th>
              <th scope="col">Pipeline Value</th>
              <th scope="col">Median Response</th>
            </tr>
          }
          rows={sourceRows.map((r) => (
            <tr key={r.source}>
              <td className="mono" style={{ fontWeight: 600 }}>{sanitizeSingleLine(r.source, 60)}</td>
              <td className="mono">{r.total_leads}</td>
              <td className="mono">{r.reached_contacted}</td>
              <td className="mono">{r.reached_quoted}</td>
              <td className="mono">{r.won_leads}</td>
              <td className="mono">{r.lost_leads}</td>
              <td className="mono">{pct(r.closed_win_rate_pct)}</td>
              <td className="mono">{ghs(r.won_revenue_ghs)}</td>
              <td className="mono">{ghs(r.pipeline_value_ghs)}</td>
              <td className="mono">{formatResponseMinutes(r.median_response_minutes)}</td>
            </tr>
          ))}
        />
      </section>

      <div className="grid" style={{ gap: 16, marginBottom: 16 }}>
        {/* 3. Response Time Distribution */}
        <section className="card" aria-labelledby="h-response-time">
          <h2 id="h-response-time">Response Time (Created → First Contact)</h2>
          <p className="small muted">
            Contacted leads: {overview.contacted_leads.toLocaleString()} · Median {formatResponseMinutes(overview.median_response_minutes)} · P90 {formatResponseMinutes(overview.p90_response_minutes)}
          </p>
          <div
            role="img"
            aria-label="Bar chart of first-contact response time SLA distribution across under 15 minutes, 15 to 60 minutes, 1 to 24 hours, and over 24 hours"
            style={{ display: "grid", gap: 8, margin: "12px 0 16px" }}
          >
            {[
              { label: "≤ 15 min", count: totalWithin15, shade: "#000000" },
              { label: "15m – 1h", count: totalWithin1h, shade: "#3f3f46" },
              { label: "1h – 24h", count: totalWithin24h, shade: "#71717a" },
              { label: "> 24h", count: totalOver24h, shade: "#a1a1aa" },
            ].map((band) => (
              <div key={band.label} style={{ display: "grid", gap: 3 }}>
                <div className="row" style={{ justifyContent: "space-between", fontSize: 12 }}>
                  <span style={{ fontWeight: 600 }}>{band.label}</span>
                  <span className="mono muted">
                    {band.count} ({((band.count / totalContactedForSla) * 100).toFixed(1)}%)
                  </span>
                </div>
                <div style={{ height: 11, background: "#f4f4f5", borderRadius: 6, overflow: "hidden" }}>
                  <div style={{ width: barWidth(band.count, totalContactedForSla), height: "100%", background: band.shade }} />
                </div>
              </div>
            ))}
          </div>

          <PaginatedTable
            caption="Accessible data table: First-contact response time percentiles and SLA counts by track"
            colSpan={8}
            emptyMessage="No contacted leads yet."
            head={
              <tr>
                <th scope="col">Track</th>
                <th scope="col">Contacted</th>
                <th scope="col">≤15m</th>
                <th scope="col">≤1h</th>
                <th scope="col">≤24h</th>
                <th scope="col">&gt;24h</th>
                <th scope="col">Median</th>
                <th scope="col">P90</th>
              </tr>
            }
            rows={responseRows.map((r) => (
              <tr key={r.track}>
                <td style={{ fontWeight: 600 }}>{shortTrackLabel(r.track)}</td>
                <td className="mono">{r.contacted_count}</td>
                <td className="mono">{r.within_15m}</td>
                <td className="mono">{r.within_1h}</td>
                <td className="mono">{r.within_24h}</td>
                <td className="mono">{r.over_24h}</td>
                <td className="mono">{formatResponseMinutes(r.median_minutes)}</td>
                <td className="mono">{formatResponseMinutes(r.p90_minutes)}</td>
              </tr>
            ))}
          />
        </section>

        {/* 4. AI Score vs Actual Win Correlation */}
        <section className="card" aria-labelledby="h-ai-calibration">
          <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
            <h2 id="h-ai-calibration" style={{ margin: 0 }}>AI Score vs Actual Win Rate</h2>
            <span className="pill hot">
              r = {overview.score_win_correlation !== null ? overview.score_win_correlation.toFixed(2) : "—"}
            </span>
          </div>
          <p className="small muted" style={{ marginTop: 6 }}>{correlationNote}</p>

          <div
            role="img"
            aria-label="Vertical bar chart showing actual closed win rate percentage across AI score buckets from 0-19 to 80-100"
            style={{
              display: "grid",
              gridTemplateColumns: `repeat(${Math.max(1, scoreRows.length)}, 1fr)`,
              gap: 10,
              alignItems: "end",
              height: 150,
              padding: "12px 6px 4px",
              borderBottom: "1px solid var(--border)",
              marginBottom: 14,
            }}
          >
            {scoreRows.map((b) => {
              const rate = Number(b.closed_win_rate_pct || 0);
              return (
                <div key={b.score_bucket} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6, height: "100%", justifyContent: "flex-end" }}>
                  <span className="small mono" style={{ fontWeight: 700 }}>{pct(b.closed_win_rate_pct)}</span>
                  <div
                    style={{
                      width: "100%",
                      maxWidth: 44,
                      height: `${Math.max(4, Math.min(100, Math.round(rate)))}%`,
                      background: "#000000",
                      borderRadius: "6px 6px 0 0",
                    }}
                    title={`Score ${b.score_bucket}: ${pct(b.closed_win_rate_pct)} win rate (${b.won_leads}/${b.closed_leads} closed)`}
                  />
                  <span className="small mono muted">{b.score_bucket}</span>
                </div>
              );
            })}
          </div>

          <PaginatedTable
            caption="Accessible data table: AI score buckets vs actual closed win rate and won revenue"
            colSpan={7}
            emptyMessage="No scored leads yet."
            head={
              <tr>
                <th scope="col">Score Bucket</th>
                <th scope="col">Leads</th>
                <th scope="col">Closed</th>
                <th scope="col">Won</th>
                <th scope="col">Lost</th>
                <th scope="col">Win %</th>
                <th scope="col">Revenue</th>
              </tr>
            }
            rows={scoreRows.map((b) => (
              <tr key={b.score_bucket}>
                <td className="mono" style={{ fontWeight: 600 }}>{b.score_bucket}</td>
                <td className="mono">{b.total_leads}</td>
                <td className="mono">{b.closed_leads}</td>
                <td className="mono">{b.won_leads}</td>
                <td className="mono">{b.lost_leads}</td>
                <td className="mono">{pct(b.closed_win_rate_pct)}</td>
                <td className="mono">{ghs(b.won_revenue_ghs)}</td>
              </tr>
            ))}
          />
        </section>
      </div>

      {/* 5. Weekly Lead Cohorts */}
      <section className="card" style={{ marginBottom: 16 }} aria-labelledby="h-cohorts">
        <h2 id="h-cohorts">Weekly Lead Cohorts (Last 16 Weeks)</h2>
        <div
          role="img"
          aria-label="Weekly cohort bar chart showing leads created and won per week over the last 16 weeks"
          style={{ display: "grid", gap: 6, margin: "12px 0 18px" }}
        >
          {cohortRows.map((c) => (
            <div key={c.cohort_week} style={{ display: "grid", gridTemplateColumns: "92px 1fr 120px", gap: 10, alignItems: "center", fontSize: 12 }}>
              <span className="mono muted">{c.cohort_week}</span>
              <div style={{ height: 12, background: "#f4f4f5", borderRadius: 6, overflow: "hidden", position: "relative" }}>
                <div style={{ width: barWidth(c.leads_created, maxCohortCreated), height: "100%", background: "#d4d4d8" }} />
                <div style={{ position: "absolute", inset: 0, width: barWidth(c.won_leads, maxCohortCreated), height: "100%", background: "#000000" }} />
              </div>
              <span className="mono muted" style={{ textAlign: "right" }}>
                {c.leads_created} / {c.won_leads} won
              </span>
            </div>
          ))}
        </div>

        <PaginatedTable
          caption="Accessible data table: Weekly lead cohorts with funnel progression, win rate, revenue, and median response time"
          colSpan={10}
          emptyMessage="No weekly cohorts yet."
          head={
            <tr>
              <th scope="col">Cohort Week</th>
              <th scope="col">Created</th>
              <th scope="col">Contacted+</th>
              <th scope="col">Qualified+</th>
              <th scope="col">Quoted+</th>
              <th scope="col">Won</th>
              <th scope="col">Closed Win %</th>
              <th scope="col">Won Revenue</th>
              <th scope="col">Avg Score</th>
              <th scope="col">Median Resp.</th>
            </tr>
          }
          rows={cohortRows.map((c) => (
            <tr key={c.cohort_week}>
              <td className="mono" style={{ fontWeight: 600 }}>{c.cohort_week}</td>
              <td className="mono">{c.leads_created}</td>
              <td className="mono">{c.contacted_leads}</td>
              <td className="mono">{c.qualified_leads}</td>
              <td className="mono">{c.quoted_leads}</td>
              <td className="mono">{c.won_leads}</td>
              <td className="mono">{pct(c.closed_win_rate_pct)}</td>
              <td className="mono">{ghs(c.won_revenue_ghs)}</td>
              <td className="mono">{c.avg_score ?? "—"}</td>
              <td className="mono">{formatResponseMinutes(c.median_response_minutes)}</td>
            </tr>
          ))}
        />
      </section>

      {/* 6. Promo Code & Campaign Attribution */}
      <div className="grid" style={{ gap: 16 }}>
        <section className="card" aria-labelledby="h-promo">
          <h2 id="h-promo">Promo Code Attribution</h2>
          <div
            role="img"
            aria-label="Bar chart of leads linked to verified promo codes WELCOME10, PURE10, and EXPO15"
            style={{ display: "grid", gap: 8, margin: "12px 0 16px" }}
          >
            {promoRows.map((p) => (
              <div key={p.promo_code} style={{ display: "grid", gap: 3 }}>
                <div className="row" style={{ justifyContent: "space-between", fontSize: 12.5 }}>
                  <span className="mono" style={{ fontWeight: 700 }}>{p.promo_code}</span>
                  <span className="mono muted">{p.linked_leads} leads · {ghs(p.won_revenue_ghs)} won</span>
                </div>
                <div style={{ height: 11, background: "#f4f4f5", borderRadius: 6, overflow: "hidden" }}>
                  <div style={{ width: barWidth(p.linked_leads, maxPromoLeads), height: "100%", background: "#000000" }} />
                </div>
              </div>
            ))}
          </div>
          <PaginatedTable
            caption="Accessible data table: Verified promo code usage, linked leads, win rate, and attributed revenue"
            colSpan={6}
            emptyMessage="No promo code usage recorded yet."
            head={
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Leads</th>
                <th scope="col">Uses</th>
                <th scope="col">Won</th>
                <th scope="col">Win %</th>
                <th scope="col">Revenue</th>
              </tr>
            }
            rows={promoRows.map((p) => (
              <tr key={p.promo_code}>
                <td className="mono" style={{ fontWeight: 700 }}>{p.promo_code}</td>
                <td className="mono">{p.linked_leads}</td>
                <td className="mono">{p.usage_events}</td>
                <td className="mono">{p.won_leads}</td>
                <td className="mono">{pct(p.closed_win_rate_pct)}</td>
                <td className="mono">{ghs(p.won_revenue_ghs)}</td>
              </tr>
            ))}
          />
        </section>

        <section className="card" aria-labelledby="h-campaigns">
          <h2 id="h-campaigns">First-Touch vs Last-Touch Campaigns</h2>
          <div style={{ marginBottom: 14 }}>
            <PaginatedTable
              caption="First-touch UTM campaigns (where leads originated)"
              colSpan={5}
              emptyMessage="No campaign data yet."
              head={
                <tr>
                  <th scope="col">First-Touch Campaign</th>
                  <th scope="col">Source</th>
                  <th scope="col">Leads</th>
                  <th scope="col">Won</th>
                  <th scope="col">Revenue</th>
                </tr>
              }
              rows={firstTouchCampaigns.map((c, i) => (
                <tr key={`ft-${i}`}>
                  <td className="mono small">{sanitizeSingleLine(c.campaign, 80)}</td>
                  <td className="mono small muted">{sanitizeSingleLine(c.channel_source, 40)}</td>
                  <td className="mono">{c.total_leads}</td>
                  <td className="mono">{c.won_leads}</td>
                  <td className="mono">{ghs(c.won_revenue_ghs)}</td>
                </tr>
              ))}
            />
          </div>

          <PaginatedTable
            caption="Last-touch UTM campaigns (most recent touch before conversion)"
            colSpan={5}
            emptyMessage="No campaign data yet."
            head={
              <tr>
                <th scope="col">Last-Touch Campaign</th>
                <th scope="col">Source</th>
                <th scope="col">Leads</th>
                <th scope="col">Won</th>
                <th scope="col">Revenue</th>
              </tr>
            }
            rows={lastTouchCampaigns.map((c, i) => (
              <tr key={`lt-${i}`}>
                <td className="mono small">{sanitizeSingleLine(c.campaign, 80)}</td>
                <td className="mono small muted">{sanitizeSingleLine(c.channel_source, 40)}</td>
                <td className="mono">{c.total_leads}</td>
                <td className="mono">{c.won_leads}</td>
                <td className="mono">{ghs(c.won_revenue_ghs)}</td>
              </tr>
            ))}
          />
        </section>
      </div>
    </>
  );
}
