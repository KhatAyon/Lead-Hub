import { redirect } from "next/navigation";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { requireStaff } from "@/lib/supabase/server";
import { sanitizeSingleLine } from "@/lib/sanitize";
import { getLeadSlaStatus } from "@/lib/team";
import { normalizeQualification } from "@/lib/lead-profile";
import { type KanbanCardItem } from "@/components/KanbanBoard";
import PipelineWorkspace, { type PipelineMeetingItem } from "@/components/PipelineWorkspace";

export default async function Pipeline() {
  const staff = await requireStaff();
  if (!staff) redirect("/login");

  const sb = supabaseAdmin();
  let query = sb
    .from("leads")
    .select(
      "id,name,company,phone,track,stage,temperature,score,est_value_ghs,ai_next_action,next_followup_at,qualification,assigned_to,created_at,first_contacted_at,last_contacted_at,sla_due_at,opted_out"
    )
    .order("score", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(500);

  if (staff.role === "agent") {
    const safeEmail = staff.email.replace(/[,()]/g, "");
    query = query.or(`assigned_to.is.null,assigned_to.ilike.${safeEmail}`);
  }

  const [{ data }, meetingsRes] = await Promise.all([
    query,
    sb
      .from("meetings")
      .select("id,lead_id,title,starts_at,status")
      .order("starts_at", { ascending: true })
      .limit(200),
  ]);

  const now = new Date();
  const todayIso = now.toISOString().slice(0, 10);
  const initialYear = now.getUTCFullYear();
  const initialMonth = now.getUTCMonth();

  const cards: KanbanCardItem[] = (data || []).map((l) => {
    const sla = getLeadSlaStatus(l, now);
    const displayName = sanitizeSingleLine(l.name, 120);
    const displayCompany = sanitizeSingleLine(l.company, 120);
    const qual = normalizeQualification(
      l.qualification,
      Number(l.score || 0),
      l.next_followup_at ? String(l.next_followup_at) : null
    );
    return {
      id: String(l.id),
      name: displayName || displayCompany || "Unnamed",
      company: displayCompany || null,
      phone: sanitizeSingleLine(l.phone, 40) || null,
      track: sanitizeSingleLine(l.track, 40) || "unknown",
      stage: sanitizeSingleLine(l.stage, 30) || "new",
      temperature: sanitizeSingleLine(l.temperature, 20) || "cold",
      score: Number(l.score || 0),
      est_value_ghs: Number(l.est_value_ghs || 0),
      ai_next_action: sanitizeSingleLine(l.ai_next_action, 300) || null,
      next_followup_at: l.next_followup_at ? String(l.next_followup_at) : null,
      due_date: qual.due_date || null,
      next_action_label: qual.next_action || null,
      assigned_to: l.assigned_to ? sanitizeSingleLine(l.assigned_to, 120) : null,
      sla_overdue: sla.overdue,
      sla_label: sla.label,
    };
  });

  const visibleLeadIds = new Set(cards.map((c) => c.id));
  const meetings: PipelineMeetingItem[] = (meetingsRes.data || [])
    .filter((m) => staff.role === "admin" || !m.lead_id || visibleLeadIds.has(String(m.lead_id)))
    .map((m) => ({
      id: String(m.id),
      lead_id: m.lead_id ? String(m.lead_id) : null,
      title: sanitizeSingleLine(m.title, 160),
      starts_at: String(m.starts_at),
      status: sanitizeSingleLine(m.status, 30),
    }));

  return (
    <PipelineWorkspace
      initialLeads={cards}
      meetings={meetings}
      todayIso={todayIso}
      initialYear={initialYear}
      initialMonth={initialMonth}
    />
  );
}
