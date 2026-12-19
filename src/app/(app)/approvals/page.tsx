import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { sanitizeSingleLine, sanitizeText } from "@/lib/sanitize";
import ApprovalQueueClient, { type ApprovalDraftRow } from "@/components/ApprovalQueueClient";

export default async function ApprovalsPage() {
  const staff = await requireStaff();
  if (!staff) redirect("/login");

  const sb = supabaseAdmin();
  const [draftsRes, leadsRes] = await Promise.all([
    sb.from("drafts").select("*").order("created_at", { ascending: false }).limit(120),
    sb.from("leads").select("id,name,company,phone,email,track").limit(200),
  ]);

  const leadMap = new Map<string, { name: string; company: string | null; track: string }>();
  for (const l of leadsRes.data || []) {
    leadMap.set(String(l.id), {
      name: sanitizeSingleLine(l.name, 120) || sanitizeSingleLine(l.company, 120) || "Unnamed lead",
      company: l.company ? sanitizeSingleLine(l.company, 120) : null,
      track: sanitizeSingleLine(l.track, 40) || "unknown",
    });
  }

  const drafts: ApprovalDraftRow[] = (draftsRes.data || []).map((d) => {
    const lid = d.lead_id ? String(d.lead_id) : null;
    const leadInfo = lid ? leadMap.get(lid) : undefined;
    return {
      id: String(d.id),
      created_at: String(d.created_at),
      entity_type: sanitizeSingleLine(d.entity_type, 30),
      lead_id: lid,
      lead_label: leadInfo ? `${leadInfo.name}${leadInfo.company ? ` (${leadInfo.company})` : ""}` : null,
      channel: sanitizeSingleLine(d.channel, 30),
      recipient_address: d.recipient_address ? sanitizeSingleLine(d.recipient_address, 200) : null,
      subject: d.subject ? sanitizeSingleLine(d.subject, 200) : null,
      original_body: sanitizeText(d.original_body, 4000),
      edited_body: d.edited_body ? sanitizeText(d.edited_body, 4000) : null,
      edit_diff: d.edit_diff ? sanitizeText(d.edit_diff, 2000) : null,
      status: sanitizeSingleLine(d.status, 30),
      created_by: sanitizeSingleLine(d.created_by, 120),
      never_say_flags: Array.isArray(d.never_say_flags)
        ? d.never_say_flags.map((f: unknown) => sanitizeSingleLine(String(f), 200)).filter(Boolean)
        : [],
      spam_score: typeof d.spam_score === "number" ? d.spam_score : 0,
      spam_warnings: Array.isArray(d.spam_warnings)
        ? d.spam_warnings.map((w: unknown) => sanitizeSingleLine(String(w), 160)).filter(Boolean)
        : [],
      send_error: d.send_error ? sanitizeSingleLine(d.send_error, 300) : null,
      sent_at: d.sent_at ? String(d.sent_at) : null,
      reviewer_id: d.reviewer_id ? sanitizeSingleLine(d.reviewer_id, 200) : null,
      reviewed_at: d.reviewed_at ? String(d.reviewed_at) : null,
      rejection_reason: d.rejection_reason ? sanitizeSingleLine(d.rejection_reason, 300) : null,
    };
  });

  return <ApprovalQueueClient initialDrafts={drafts} canReview={staff.role !== "viewer"} />;
}
