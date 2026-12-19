"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import {
  evaluateCampaignAbAction,
  executeCampaignAction,
  upsertCampaignAction,
} from "@/app/actions";
import { when } from "@/lib/format";
import type { EmailBlock } from "@/modules/campaigns/service";
import { TablePager, useTablePagination } from "./PaginatedTable";

export type SegmentRow = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  rules: Record<string, unknown>;
};

export type CampaignRow = {
  id: string;
  created_at: string;
  name: string;
  type: string;
  status: string;
  subject: string;
  trigger_event: string | null;
  ab_enabled: boolean;
  ab_metric: string;
  ab_min_sample_size: number;
  ab_winner: string | null;
  approval_draft_id: string | null;
  metrics: Record<string, number>;
};

const DEFAULT_BLOCKS: EmailBlock[] = [
  { id: "b1", type: "header", kicker: "The Home Of Quality Honey", title: "The Honey Palace Africa" },
  { id: "b2", type: "hero", heading: "Pure Raw Ghanaian Harvest Newsletter", subheading: "Ghana FDA, GSA & Halal certified honey delivered across Accra & nationwide." },
  { id: "b3", type: "offer_card", title: "1L Raw Honey Bestseller", priceLabel: "GHS 80", promoCode: "PURE10" },
  { id: "b4", type: "cta", label: "Order via WhatsApp (+233 50 260 6270)", url: "https://wa.me/233502606270" },
];

export default function CampaignsClient({
  initialCampaigns,
  initialSegments,
  canWrite,
}: {
  initialCampaigns: CampaignRow[];
  initialSegments: SegmentRow[];
  canWrite: boolean;
}) {
  const [campaigns, setCampaigns] = useState<CampaignRow[]>(initialCampaigns);
  const [name, setName] = useState("Monthly Raw Honey Dispatch");
  const [type, setType] = useState<"newsletter" | "drip" | "behaviour_trigger" | "ab_test">("newsletter");
  const [segmentId, setSegmentId] = useState(initialSegments[0]?.id || "");
  const [subject, setSubject] = useState("Pure Raw Ghanaian Honey — Direct from Amrahia, Accra");
  const [blocks, setBlocks] = useState<EmailBlock[]>(DEFAULT_BLOCKS);
  const [abEnabled, setAbEnabled] = useState(false);
  const [variantBSubject, setVariantBSubject] = useState("Claim 10% Off Your 1L Pure Raw Honey (Code PURE10)");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();
  const pager = useTablePagination(campaigns, 10);

  const addBlock = (bType: EmailBlock["type"]) => {
    const id = `b_${Date.now()}`;
    if (bType === "text") {
      setBlocks((prev) => [...prev, { id, type: "text", body: "100% pure, unheated Ghanaian raw honey — no added sugar." }]);
    } else if (bType === "offer_card") {
      setBlocks((prev) => [...prev, { id, type: "offer_card", title: "25L Bulk Jerrycan", priceLabel: "GHS 1,500 (Promo GHS 1,380)" }]);
    } else if (bType === "divider") {
      setBlocks((prev) => [...prev, { id, type: "divider" }]);
    }
  };

  const handleSaveCampaign = (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setMsg("");
    start(async () => {
      const res = await upsertCampaignAction({
        name,
        type,
        audienceSegmentId: segmentId || null,
        subject,
        blocks,
        abEnabled,
        variantBSubject: abEnabled ? variantBSubject : null,
      });
      if (res.ok) {
        setMsg(`Saved campaign "${name}" and submitted draft to Approvals before sending.`);
      }
    });
  };

  const handleExecute = (id: string, dryRun: boolean) => {
    setErr("");
    setMsg("");
    start(async () => {
      const res = await executeCampaignAction(id, dryRun);
      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }
      if ("ok" in res && res.ok) {
        setCampaigns((prev) =>
          prev.map((c) => (c.id === id ? { ...c, status: "completed", metrics: { ...c.metrics, sent: res.sent } } : c))
        );
        setMsg(
          `Campaign finished: ${res.sent} sent, ${res.skippedConsent} skipped (no marketing consent), ${res.skippedSuppressed} skipped (suppressed).`
        );
      }
    });
  };

  const handleEvalAb = (id: string) => {
    setErr("");
    setMsg("");
    start(async () => {
      const res = await evaluateCampaignAbAction(id);
      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }
      if ("reason" in res) {
        setMsg(res.reason);
      }
    });
  };

  return (
    <>
      <div className="greeting-banner">
        <div>
          <h1>Email Marketing &amp; Audience Segments</h1>
          <p className="muted" style={{ margin: 0 }}>
            Block-based newsletter builder, consent-checked segments, behaviour triggers, and A/B winner testing. All campaigns require approval before send.
          </p>
        </div>
        <span className="live-badge">{initialSegments.length} Segments Active</span>
      </div>

      {err && <div className="alert" role="alert">{err}</div>}
      {msg && (
        <div className="card-white" role="status" style={{ marginBottom: 14, borderColor: "#000000", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
          <span className="small" style={{ fontWeight: 600 }}>{msg}</span>
          <Link href="/approvals" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }}>Approval Queue →</Link>
        </div>
      )}

      <div className="grid g2" style={{ marginBottom: 16 }}>
        <form className="card" onSubmit={handleSaveCampaign}>
          <h2>Block Email Builder</h2>
          <div className="grid g2">
            <div>
              <label htmlFor="camp-name">Campaign Name</label>
              <input id="camp-name" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div>
              <label htmlFor="camp-seg">Audience Segment</label>
              <select id="camp-seg" value={segmentId} onChange={(e) => setSegmentId(e.target.value)}>
                {initialSegments.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid g2" style={{ marginTop: 8 }}>
            <div>
              <label htmlFor="camp-type">Campaign Type</label>
              <select id="camp-type" value={type} onChange={(e) => setType(e.target.value as typeof type)}>
                <option value="newsletter">Newsletter / Broadcast</option>
                <option value="drip">Drip Nurture</option>
                <option value="behaviour_trigger">Behaviour Trigger</option>
                <option value="ab_test">A/B Subject Test</option>
              </select>
            </div>
            <div>
              <label htmlFor="camp-subj">Subject Line (Variant A)</label>
              <input id="camp-subj" value={subject} onChange={(e) => setSubject(e.target.value)} />
            </div>
          </div>
          <label className="row small" style={{ gap: 8, marginTop: 10 }}>
            <input type="checkbox" checked={abEnabled} onChange={(e) => setAbEnabled(e.target.checked)} />
            <span>Enable A/B Subject Split Test (Variant B)</span>
          </label>
          {abEnabled && (
            <div style={{ marginTop: 6 }}>
              <label htmlFor="camp-subj-b">Subject Line (Variant B)</label>
              <input id="camp-subj-b" value={variantBSubject} onChange={(e) => setVariantBSubject(e.target.value)} />
            </div>
          )}

          <div className="card-white" style={{ marginTop: 12, padding: 10 }}>
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
              <span className="small" style={{ fontWeight: 700 }}>Email Blocks ({blocks.length})</span>
              <div className="row" style={{ gap: 6 }}>
                <button type="button" className="btn ghost" style={{ padding: "3px 8px", fontSize: 12 }} onClick={() => addBlock("text")}>+ Text</button>
                <button type="button" className="btn ghost" style={{ padding: "3px 8px", fontSize: 12 }} onClick={() => addBlock("offer_card")}>+ Offer</button>
                <button type="button" className="btn ghost" style={{ padding: "3px 8px", fontSize: 12 }} onClick={() => addBlock("divider")}>+ Divider</button>
              </div>
            </div>
            {blocks.map((b, idx) => (
              <div key={b.id} className="small" style={{ padding: "6px 0", borderTop: idx ? "1px solid #e4e4e7" : "none", display: "flex", justifyContent: "space-between", gap: 8 }}>
                <span>
                  <strong className="mono">{b.type}</strong>:{" "}
                  {"title" in b ? b.title : "heading" in b ? b.heading : "body" in b ? b.body.slice(0, 60) : "label" in b ? b.label : "—"}
                </span>
                <button type="button" className="btn ghost" style={{ padding: "2px 8px", fontSize: 11 }} onClick={() => setBlocks((prev) => prev.filter((x) => x.id !== b.id))}>Remove</button>
              </div>
            ))}
          </div>

          <p style={{ marginBottom: 0 }}>
            {canWrite && (
              <button type="submit" className="btn" disabled={pending}>
                Save Campaign &amp; Submit for Approval
              </button>
            )}
          </p>
        </form>

        <div className="card">
          <h2>Dynamic Audience Segments ({initialSegments.length})</h2>
          <div className="grid" style={{ gap: 8 }}>
            {initialSegments.map((s) => (
              <div key={s.id} className="card-white">
                <div style={{ fontWeight: 700 }}>{s.name}</div>
                <div className="small muted">{s.description || s.slug}</div>
                <div className="small mono muted" style={{ marginTop: 4 }}>{JSON.stringify(s.rules)}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="card">
        <h2>Campaigns ({campaigns.length})</h2>
        <div className="tablewrap">
          <table>
            <thead>
              <tr><th>Campaign</th><th>Type</th><th>Status</th><th>Sent / Winner</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {pager.pageItems.map((c) => (
                <tr key={c.id}>
                  <td style={{ fontWeight: 700 }} title={`${c.subject} · ${when(c.created_at)}`}>
                    {c.name}
                  </td>
                  <td className="mono small">{c.type}{c.trigger_event ? ` (${c.trigger_event})` : ""}</td>
                  <td><span className={`pill ${c.status === "completed" ? "won" : c.status === "approved" ? "hot" : "warm"}`}>{c.status}</span></td>
                  <td className="mono small">
                    Sent: {Number(c.metrics?.sent || 0)}
                    {c.ab_winner ? ` · ${c.ab_winner}` : ""}
                  </td>
                  <td className="cell-actions">
                    {canWrite && (
                      <div className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                        <button type="button" className="btn" style={{ padding: "4px 10px", fontSize: 12 }} disabled={pending} onClick={() => handleExecute(c.id, false)}>Send Approved</button>
                        <button type="button" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }} disabled={pending} onClick={() => handleExecute(c.id, true)}>Dry Run</button>
                        {c.ab_enabled && (
                          <button type="button" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }} disabled={pending} onClick={() => handleEvalAb(c.id)}>Pick Winner</button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {campaigns.length === 0 && (
                <tr><td colSpan={5} className="small muted">No email campaigns created yet.</td></tr>
              )}
            </tbody>
          </table>
          <TablePager
            page={pager.page}
            totalPages={pager.totalPages}
            totalItems={campaigns.length}
            startIndex={pager.startIndex}
            endIndex={pager.endIndex}
            onPageChange={pager.setPage}
          />
        </div>
      </div>
    </>
  );
}
