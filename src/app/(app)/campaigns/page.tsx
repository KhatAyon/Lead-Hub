import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { sanitizeSingleLine } from "@/lib/sanitize";
import CampaignsClient, { type CampaignRow, type SegmentRow } from "@/components/CampaignsClient";

export default async function CampaignsPage() {
  const staff = await requireStaff();
  if (!staff) redirect("/login");

  const sb = supabaseAdmin();
  const [campsRes, segsRes] = await Promise.all([
    sb.from("campaigns").select("*").order("created_at", { ascending: false }).limit(50),
    sb.from("segments").select("*").order("created_at", { ascending: true }).limit(50),
  ]);

  const segments: SegmentRow[] = (segsRes.data || []).map((s) => ({
    id: String(s.id),
    slug: sanitizeSingleLine(s.slug, 80),
    name: sanitizeSingleLine(s.name, 140),
    description: s.description ? sanitizeSingleLine(s.description, 300) : null,
    rules: (s.rules && typeof s.rules === "object" ? s.rules : {}) as Record<string, unknown>,
  }));

  const campaigns: CampaignRow[] = (campsRes.data || []).map((c) => ({
    id: String(c.id),
    created_at: String(c.created_at),
    name: sanitizeSingleLine(c.name, 160),
    type: sanitizeSingleLine(c.type, 40),
    status: sanitizeSingleLine(c.status, 40),
    subject: sanitizeSingleLine(c.subject, 200),
    trigger_event: c.trigger_event ? sanitizeSingleLine(c.trigger_event, 60) : null,
    ab_enabled: Boolean(c.ab_enabled),
    ab_metric: sanitizeSingleLine(c.ab_metric || "open_rate", 30),
    ab_min_sample_size: Number(c.ab_min_sample_size || 20),
    ab_winner: c.ab_winner ? sanitizeSingleLine(c.ab_winner, 5) : null,
    approval_draft_id: c.approval_draft_id ? String(c.approval_draft_id) : null,
    metrics: (c.metrics && typeof c.metrics === "object" ? c.metrics : {}) as Record<string, number>,
  }));

  return <CampaignsClient initialCampaigns={campaigns} initialSegments={segments} canWrite={staff.role !== "viewer"} />;
}
