import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "../../lib/supabase/admin";
import { sanitizeSingleLine, sanitizeText } from "../../lib/sanitize";

export type ReconciledReportMetrics = {
  periodStart: string;
  periodEnd: string;
  funnel: {
    leads: number;
    contacted: number;
    replied: number;
    meetings: number;
    proposals: number;
    wonDeals: number;
    revenueGhs: number;
  };
  campaigns: {
    outboundSent: number;
    delivered: number;
    failedOrBounced: number;
    inboundReplies: number;
    unsubscribed: number;
    replyRatePct: number;
    bounceRatePct: number;
  };
  costs: {
    aiSpendUsd: number;
    totalTokens: number;
    cplUsd: number;
    cacUsd: number;
  };
  channels: Array<{
    source: string;
    leads: number;
    wonDeals: number;
    revenueGhs: number;
  }>;
  social: {
    publishedPosts: number;
    socialInboxItems: number;
  };
  web: {
    pageViews: number;
    formSubmissions: number;
    leadMagnetsDelivered: number;
  };
};

export type SavedReportRecord = {
  id: string;
  created_at: string;
  type: "weekly" | "monthly" | "custom";
  period_start: string;
  period_end: string;
  title: string;
  summary: string;
  data: ReconciledReportMetrics;
  generated_by: string;
  delivered_at: string | null;
  delivery_channels: string[];
};

function inWindow(iso: unknown, startMs: number, endMs: number): boolean {
  if (!iso) return false;
  const ts = new Date(String(iso)).getTime();
  return Number.isFinite(ts) && ts >= startMs && ts <= endMs;
}

/**
 * Computes exact funnel, campaign, channel ROI, AI-spend CPL/CAC, social, and web
 * metrics directly from raw database tables over `[periodStart, periodEnd]`.
 */
export async function compilePeriodMetrics(opts: {
  periodStart: Date;
  periodEnd: Date;
  sb?: SupabaseClient;
}): Promise<ReconciledReportMetrics> {
  const sb = opts.sb || supabaseAdmin();
  const startIso = opts.periodStart.toISOString();
  const endIso = opts.periodEnd.toISOString();
  const startMs = opts.periodStart.getTime();
  const endMs = opts.periodEnd.getTime();

  const [leadsRes, msgsRes, meetingsRes, quotesRes, botRunsRes, contentRes, socialRes, visitsRes] = await Promise.all([
    sb.from("leads").select("id,created_at,stage,source,est_value_ghs,opted_out").limit(5000),
    sb.from("messages").select("id,created_at,direction,status,reply_classification").limit(5000),
    sb.from("meetings").select("id,created_at,starts_at,status").limit(2000),
    sb.from("quotes").select("id,created_at,total_pesewas,paystack_status").limit(2000),
    sb.from("bot_runs").select("id,started_at,tokens_in,tokens_out,cost_usd").limit(2000),
    sb.from("content_items").select("id,published_at,status").limit(2000),
    sb.from("social_inbox_items").select("id,received_at").limit(2000),
    sb.from("visitor_events").select("id,created_at,event_type").limit(5000),
  ]);

  const periodLeads = (leadsRes.data || []).filter((l) => inWindow(l.created_at, startMs, endMs));
  const periodMsgs = (msgsRes.data || []).filter((m) => inWindow(m.created_at, startMs, endMs));
  const periodMeetings = (meetingsRes.data || []).filter((m) => inWindow(m.created_at || m.starts_at, startMs, endMs));
  const periodQuotes = (quotesRes.data || []).filter((q) => inWindow(q.created_at, startMs, endMs));
  const periodRuns = (botRunsRes.data || []).filter((r) => inWindow(r.started_at, startMs, endMs));
  const periodPublished = (contentRes.data || []).filter(
    (c) => c.status === "published" && inWindow(c.published_at, startMs, endMs)
  );
  const periodSocial = (socialRes.data || []).filter((s) => inWindow(s.received_at, startMs, endMs));
  const periodVisits = (visitsRes.data || []).filter((v) => inWindow(v.created_at, startMs, endMs));

  const contactedStages = new Set(["contacted", "replied", "qualified", "meeting", "proposal", "quoted", "won"]);
  const repliedStages = new Set(["replied", "meeting", "proposal", "quoted", "won"]);
  const proposalStages = new Set(["proposal", "quoted", "won"]);

  const wonLeads = periodLeads.filter((l) => l.stage === "won");
  const paidQuotesRevenueGhs =
    periodQuotes
      .filter((q) => q.paystack_status === "paid")
      .reduce((s, q) => s + Number(q.total_pesewas || 0), 0) / 100;
  const leadsWonRevenueGhs = wonLeads.reduce((s, l) => s + Number(l.est_value_ghs || 0), 0);
  const revenueGhs = Math.round(Math.max(leadsWonRevenueGhs, paidQuotesRevenueGhs) * 100) / 100;

  let outboundSent = 0;
  let delivered = 0;
  let failedOrBounced = 0;
  let inboundReplies = 0;
  let unsubscribed = 0;

  for (const m of periodMsgs) {
    if (m.direction === "inbound") {
      inboundReplies++;
      if (m.reply_classification === "unsubscribe") unsubscribed++;
    } else {
      const st = String(m.status || "");
      if (st === "delivered") {
        outboundSent++;
        delivered++;
      } else if (st === "sent" || st === "dry_run") {
        outboundSent++;
      } else if (st === "failed" || st === "rejected") {
        failedOrBounced++;
      }
    }
  }
  unsubscribed += periodLeads.filter((l) => l.opted_out === true).length;

  const attempted = outboundSent + failedOrBounced;
  const aiSpendUsd =
    Math.round(periodRuns.reduce((s, r) => s + Number(r.cost_usd || 0), 0) * 10000) / 10000;
  const totalTokens = periodRuns.reduce(
    (s, r) => s + Number(r.tokens_in || 0) + Number(r.tokens_out || 0),
    0
  );

  const bySource = new Map<string, { source: string; leads: number; wonDeals: number; revenueGhs: number }>();
  for (const l of periodLeads) {
    const src = String(l.source || "unknown");
    const entry = bySource.get(src) || { source: src, leads: 0, wonDeals: 0, revenueGhs: 0 };
    entry.leads++;
    if (l.stage === "won") {
      entry.wonDeals++;
      entry.revenueGhs += Number(l.est_value_ghs || 0);
    }
    bySource.set(src, entry);
  }

  return {
    periodStart: startIso,
    periodEnd: endIso,
    funnel: {
      leads: periodLeads.length,
      contacted: periodLeads.filter((l) => contactedStages.has(String(l.stage))).length,
      replied: periodLeads.filter((l) => repliedStages.has(String(l.stage))).length,
      meetings: Math.max(
        periodMeetings.length,
        periodLeads.filter((l) => l.stage === "meeting").length
      ),
      proposals: Math.max(
        periodQuotes.length,
        periodLeads.filter((l) => proposalStages.has(String(l.stage))).length
      ),
      wonDeals: wonLeads.length,
      revenueGhs,
    },
    campaigns: {
      outboundSent,
      delivered,
      failedOrBounced,
      inboundReplies,
      unsubscribed,
      replyRatePct: outboundSent > 0 ? Math.round((inboundReplies / outboundSent) * 1000) / 10 : 0,
      bounceRatePct: attempted > 0 ? Math.round((failedOrBounced / attempted) * 1000) / 10 : 0,
    },
    costs: {
      aiSpendUsd,
      totalTokens,
      cplUsd: periodLeads.length > 0 ? Math.round((aiSpendUsd / periodLeads.length) * 10000) / 10000 : 0,
      cacUsd: wonLeads.length > 0 ? Math.round((aiSpendUsd / wonLeads.length) * 10000) / 10000 : 0,
    },
    channels: Array.from(bySource.values()).sort((a, b) => b.leads - a.leads),
    social: {
      publishedPosts: periodPublished.length,
      socialInboxItems: periodSocial.length,
    },
    web: {
      pageViews: periodVisits.filter((v) => v.event_type === "page_view").length,
      formSubmissions: periodVisits.filter((v) => v.event_type === "form_submitted").length,
      leadMagnetsDelivered: periodVisits.filter((v) => v.event_type === "lead_magnet_delivered").length,
    },
  };
}

function csvCell(v: unknown): string {
  const s = String(v ?? "");
  return `"${s.replace(/"/g, '""')}"`;
}

export function formatReportCsv(report: SavedReportRecord): string {
  const m = report.data;
  const lines: string[] = [
    ["Report Title", report.title].map(csvCell).join(","),
    ["Period", `${m.periodStart} to ${m.periodEnd}`].map(csvCell).join(","),
    "",
    ["Section", "Metric", "Value"].map(csvCell).join(","),
    ["Funnel", "New Leads", m.funnel.leads].map(csvCell).join(","),
    ["Funnel", "Contacted", m.funnel.contacted].map(csvCell).join(","),
    ["Funnel", "Replied", m.funnel.replied].map(csvCell).join(","),
    ["Funnel", "Meetings Booked", m.funnel.meetings].map(csvCell).join(","),
    ["Funnel", "Proposals / Quotes", m.funnel.proposals].map(csvCell).join(","),
    ["Funnel", "Won Deals", m.funnel.wonDeals].map(csvCell).join(","),
    ["Funnel", "Revenue (GHS)", m.funnel.revenueGhs].map(csvCell).join(","),
    ["Campaigns", "Outbound Sent", m.campaigns.outboundSent].map(csvCell).join(","),
    ["Campaigns", "Inbound Replies", m.campaigns.inboundReplies].map(csvCell).join(","),
    ["Campaigns", "Reply Rate (%)", m.campaigns.replyRatePct].map(csvCell).join(","),
    ["Costs", "AI Spend (USD)", m.costs.aiSpendUsd].map(csvCell).join(","),
    ["Costs", "Cost Per Lead (USD)", m.costs.cplUsd].map(csvCell).join(","),
    ["Costs", "Cost Per Customer (USD)", m.costs.cacUsd].map(csvCell).join(","),
    ["Social", "Published Posts", m.social.publishedPosts].map(csvCell).join(","),
    ["Web", "Page Views", m.web.pageViews].map(csvCell).join(","),
    ["Web", "Lead Magnets Delivered", m.web.leadMagnetsDelivered].map(csvCell).join(","),
  ];

  if (m.channels.length > 0) {
    lines.push("", ["Channel Source", "Leads", "Won Deals", "Revenue (GHS)"].map(csvCell).join(","));
    for (const c of m.channels) {
      lines.push([c.source, c.leads, c.wonDeals, c.revenueGhs].map(csvCell).join(","));
    }
  }
  return lines.join("\n");
}

function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function formatReportExcelHtml(report: SavedReportRecord): string {
  const m = report.data;
  return `<!doctype html><html><head><meta charset="utf-8" /></head><body>
<h2>${esc(report.title)}</h2>
<p>${esc(m.periodStart)} to ${esc(m.periodEnd)}</p>
<table border="1" cellspacing="0" cellpadding="6">
<tr><th>Metric</th><th>Value</th></tr>
<tr><td>New Leads</td><td>${m.funnel.leads}</td></tr>
<tr><td>Contacted</td><td>${m.funnel.contacted}</td></tr>
<tr><td>Replied</td><td>${m.funnel.replied}</td></tr>
<tr><td>Meetings</td><td>${m.funnel.meetings}</td></tr>
<tr><td>Proposals</td><td>${m.funnel.proposals}</td></tr>
<tr><td>Won Deals</td><td>${m.funnel.wonDeals}</td></tr>
<tr><td>Revenue (GHS)</td><td>${m.funnel.revenueGhs}</td></tr>
<tr><td>AI Spend (USD)</td><td>${m.costs.aiSpendUsd}</td></tr>
<tr><td>CPL (USD)</td><td>${m.costs.cplUsd}</td></tr>
<tr><td>CAC (USD)</td><td>${m.costs.cacUsd}</td></tr>
</table>
</body></html>`;
}

export function formatReportPrintableHtml(report: SavedReportRecord): string {
  const m = report.data;
  const channelRows = m.channels
    .map(
      (c) =>
        `<tr><td>${esc(c.source)}</td><td>${c.leads}</td><td>${c.wonDeals}</td><td>GHS ${c.revenueGhs.toLocaleString("en-GH")}</td></tr>`
    )
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>${esc(report.title)}</title>
<style>
  body { font-family: 'Poppins', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #09090b; padding: 32px; max-width: 820px; margin: 0 auto; }
  h1 { margin: 0 0 6px; font-size: 24px; }
  .muted { color: #52525b; font-size: 13px; }
  table { width: 100%; border-collapse: collapse; margin-top: 16px; }
  th, td { border: 1px solid #d4d4d8; padding: 8px 10px; text-align: left; font-size: 13px; }
  th { background: #f4f4f5; }
  @media print { .no-print { display: none; } }
</style></head><body>
<div class="no-print" style="margin-bottom:14px;"><button onclick="window.print()">Print / Save PDF</button></div>
<div class="muted">THE HONEY PALACE AFRICA LTD · MARKETING PERFORMANCE REPORT</div>
<h1>${esc(report.title)}</h1>
<div class="muted">${esc(m.periodStart.slice(0, 10))} to ${esc(m.periodEnd.slice(0, 10))}</div>
<p style="margin-top:16px;line-height:1.6;">${esc(sanitizeText(report.summary, 3000))}</p>
<table>
  <thead><tr><th>Funnel &amp; ROI Metric</th><th>Value</th></tr></thead>
  <tbody>
    <tr><td>New Leads</td><td>${m.funnel.leads}</td></tr>
    <tr><td>Contacted → Replied → Meetings → Proposals</td><td>${m.funnel.contacted} → ${m.funnel.replied} → ${m.funnel.meetings} → ${m.funnel.proposals}</td></tr>
    <tr><td>Won Deals &amp; Revenue</td><td>${m.funnel.wonDeals} won · GHS ${m.funnel.revenueGhs.toLocaleString("en-GH")}</td></tr>
    <tr><td>Outbound Sent / Replies</td><td>${m.campaigns.outboundSent} sent · ${m.campaigns.inboundReplies} replies (${m.campaigns.replyRatePct}%)</td></tr>
    <tr><td>AI Spend / CPL / CAC</td><td>$${m.costs.aiSpendUsd.toFixed(4)} · CPL $${m.costs.cplUsd.toFixed(4)} · CAC $${m.costs.cacUsd.toFixed(4)}</td></tr>
    <tr><td>Social Posts / Web Page Views</td><td>${m.social.publishedPosts} posts · ${m.web.pageViews} views · ${m.web.leadMagnetsDelivered} lead magnets</td></tr>
  </tbody>
</table>
${
  m.channels.length
    ? `<table><thead><tr><th>Channel Source</th><th>Leads</th><th>Won</th><th>Revenue (GHS)</th></tr></thead><tbody>${channelRows}</tbody></table>`
    : ""
}
</body></html>`;
}

/** Automatically delivers finished report summary to configured Slack / Telegram channels. */
export async function deliverReportNotification(
  report: Pick<SavedReportRecord, "id" | "title" | "summary" | "data">,
  fetchImpl: typeof fetch = fetch
): Promise<string[]> {
  const delivered: string[] = ["in_app"];
  const m = report.data;
  const digest = `${sanitizeSingleLine(report.title, 120)}: ${m.funnel.leads} leads, ${m.funnel.meetings} meetings, ${m.funnel.wonDeals} won (GHS ${m.funnel.revenueGhs}), AI spend $${m.costs.aiSpendUsd.toFixed(2)}.`;

  const slackUrl = process.env.SLACK_APPROVAL_WEBHOOK_URL?.trim();
  if (slackUrl) {
    try {
      const r = await fetchImpl(slackUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: `*${digest}*\n${report.summary.slice(0, 350)}` }),
        signal: AbortSignal.timeout(4000),
      });
      if (r.ok) delivered.push("slack");
    } catch {
      // non-fatal
    }
  }

  const tgToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const tgChat = process.env.TELEGRAM_APPROVAL_CHAT_ID?.trim();
  if (tgToken && tgChat) {
    try {
      const r = await fetchImpl(`https://api.telegram.org/bot${tgToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: tgChat, text: `${digest}\n\n${report.summary.slice(0, 350)}` }),
        signal: AbortSignal.timeout(4000),
      });
      if (r.ok) delivered.push("telegram");
    } catch {
      // non-fatal
    }
  }

  return delivered;
}
