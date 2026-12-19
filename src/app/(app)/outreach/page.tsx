import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { sanitizeSingleLine, sanitizeText } from "@/lib/sanitize";
import { getOutreachReport } from "@/modules/outreach/reporting";
import { isOutreachDryRun } from "@/modules/messaging/adapter";
import OutreachEngineClient, { type InboundReplyRow } from "@/components/OutreachEngineClient";

export default async function OutreachPage() {
  const staff = await requireStaff();
  if (!staff) redirect("/login");

  const sb = supabaseAdmin();
  const [report, inboundRes, leadsRes] = await Promise.all([
    getOutreachReport({ days: 30, sb }),
    sb
      .from("messages")
      .select("id,lead_id,channel,body,sent_at,created_at,reply_classification,reply_confidence,reply_corrected_by,reply_corrected_at")
      .eq("direction", "inbound")
      .order("created_at", { ascending: false })
      .limit(50),
    sb.from("leads").select("id,name,company,phone,email,track").limit(200),
  ]);

  const leadMap = new Map<string, string>();
  for (const l of leadsRes.data || []) {
    const label = [sanitizeSingleLine(l.name, 80), sanitizeSingleLine(l.company, 80)].filter(Boolean).join(" · ");
    leadMap.set(String(l.id), label || sanitizeSingleLine(l.phone, 40) || "Unnamed lead");
  }

  const inboundReplies: InboundReplyRow[] = (inboundRes.data || []).map((m) => ({
    id: String(m.id),
    lead_id: m.lead_id ? String(m.lead_id) : null,
    lead_label: m.lead_id ? leadMap.get(String(m.lead_id)) || "Lead" : "Unknown",
    channel: sanitizeSingleLine(m.channel, 30),
    body: sanitizeText(m.body, 500),
    received_at: String(m.sent_at || m.created_at),
    classification: (m.reply_classification ? sanitizeSingleLine(m.reply_classification, 40) : "other") as InboundReplyRow["classification"],
    confidence: typeof m.reply_confidence === "number" ? m.reply_confidence : null,
    corrected_by: m.reply_corrected_by ? sanitizeSingleLine(m.reply_corrected_by, 140) : null,
  }));

  return (
    <OutreachEngineClient
      initialReport={report}
      initialReplies={inboundReplies}
      isAdmin={staff.role === "admin"}
      canWrite={staff.role !== "viewer"}
      dryRunEnv={isOutreachDryRun()}
    />
  );
}
