import Link from "next/link";
import { redirect } from "next/navigation";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { requireStaff } from "@/lib/supabase/server";
import { trackLabel, when } from "@/lib/format";
import { sanitizeSingleLine } from "@/lib/sanitize";
import {
  EnrollmentActions,
  ManualEnrollForm,
  SequenceToggleButton,
} from "@/components/SequenceControls";
import { PaginatedTable } from "@/components/PaginatedTable";

export default async function SequencesPage() {
  const staff = await requireStaff("admin");
  if (!staff) redirect("/my-leads");
  const sb = supabaseAdmin();

  const { data: seqs } = await sb
    .from("sequences")
    .select("id,slug,name,track,active,description")
    .order("track", { ascending: true });

  const { data: steps } = await sb
    .from("sequence_steps")
    .select("id,sequence_id,step_order,day_offset,channel,purpose,subject,ai_prompt,template_body")
    .order("step_order", { ascending: true });

  const { data: enrollments } = await sb
    .from("sequence_enrollments")
    .select("id,sequence_id,lead_id,step,enrolled_at,next_run_at,last_run_at,status,stopped_reason")
    .order("updated_at", { ascending: false })
    .limit(100);

  const { data: openLeads } = await sb
    .from("leads")
    .select("id,name,company,phone,email,track,stage,opted_out")
    .not("stage", "in", "(won,lost)")
    .eq("opted_out", false)
    .order("created_at", { ascending: false })
    .limit(200);

  const sequenceList = seqs || [];
  const stepList = steps || [];
  const enrollmentList = enrollments || [];

  const stepsBySeq = new Map<string, typeof stepList>();
  for (const st of stepList) {
    const arr = stepsBySeq.get(st.sequence_id) || [];
    arr.push(st);
    stepsBySeq.set(st.sequence_id, arr);
  }

  const seqById = new Map(sequenceList.map((s) => [s.id, s]));

  // Fetch names for enrolled leads (in case some enrolled leads are won/lost/opted_out)
  const enrolledLeadIds = Array.from(new Set(enrollmentList.map((e) => e.lead_id)));
  const leadMap = new Map<string, { name: string | null; company: string | null }>();
  for (const l of openLeads || []) leadMap.set(l.id, { name: l.name, company: l.company });
  if (enrolledLeadIds.length > 0) {
    const missingIds = enrolledLeadIds.filter((id) => !leadMap.has(id));
    if (missingIds.length > 0) {
      const { data: extraLeads } = await sb.from("leads").select("id,name,company").in("id", missingIds);
      for (const l of extraLeads || []) leadMap.set(l.id, { name: l.name, company: l.company });
    }
  }

  const enrollLeadOptions = (openLeads || []).map((l) => ({
    id: l.id,
    label: `${sanitizeSingleLine(l.name, 80) || sanitizeSingleLine(l.company, 80) || "Unnamed"} (${trackLabel(l.track)})`,
  }));
  const activeSeqOptions = sequenceList
    .filter((s) => s.active)
    .map((s) => ({ id: s.id, name: sanitizeSingleLine(s.name, 120) }));

  return (
    <>
      <div className="greeting-banner">
        <div>
          <h1>Nurture Sequences</h1>
          <p className="muted" style={{ margin: 0 }}>
            Automated track sequences processed via <code>/api/cron/sequences</code>. Quiet hours enforced 20:00–07:00 Africa/Accra; auto-halts on reply, won, lost, or opt-out.
          </p>
        </div>
        <span className="live-badge">✦ {sequenceList.filter((s) => s.active).length} Active</span>
      </div>

      {/* Manual Enrolment Card */}
      <div className="card" style={{ marginBottom: 16 }}>
        <h2>Enrol a Lead</h2>
        <ManualEnrollForm leads={enrollLeadOptions} sequences={activeSeqOptions} />
      </div>

      {/* Four Track Sequences */}
      <div className="grid g2" style={{ marginBottom: 16 }}>
        {sequenceList.map((seq) => {
          const seqSteps = stepsBySeq.get(seq.id) || [];
          const activeCount = enrollmentList.filter((e) => e.sequence_id === seq.id && e.status === "active").length;
          return (
            <div className="card" key={seq.id}>
              <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
                <div>
                  <h2 style={{ margin: 0 }}>{sanitizeSingleLine(seq.name, 140)}</h2>
                  <div className="small muted">{trackLabel(seq.track)} · {activeCount} active</div>
                </div>
                <SequenceToggleButton
                  sequenceId={seq.id}
                  active={Boolean(seq.active)}
                  canManage={staff?.role === "admin"}
                />
              </div>
              {seq.description && <p className="small muted" style={{ margin: "0 0 12px" }}>{sanitizeSingleLine(seq.description, 300)}</p>}
              <div className="card-white">
                <table className="kv-table">
                  <tbody>
                    {seqSteps.map((st) => (
                      <tr key={st.id}>
                        <td className="mono small" style={{ width: 64, fontWeight: 700 }}>Day {st.day_offset}</td>
                        <td className="small" style={{ width: 88 }}>
                          <span className="pill warm">{String(st.channel).toUpperCase()}</span>
                        </td>
                        <td className="small">
                          <div>{sanitizeSingleLine(st.subject || st.template_body, 110)}</div>
                          <div className="muted" style={{ fontSize: 11 }}>
                            {st.purpose} · {st.ai_prompt ? "AI personalised" : "Template"}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })}
      </div>

      {/* Active & Recent Enrollments */}
      <div className="card">
        <h2>Enrollments ({enrollmentList.length})</h2>
        <PaginatedTable
          colSpan={6}
          emptyMessage="No enrollments yet. New leads auto-enrol once AI classifies their track, or enrol manually above."
          head={
            <tr>
              <th>Lead</th>
              <th>Sequence</th>
              <th>Progress</th>
              <th>Next Run (GMT)</th>
              <th>Status</th>
              <th>Controls</th>
            </tr>
          }
          rows={enrollmentList.map((enr) => {
            const seq = seqById.get(enr.sequence_id);
            const totalSteps = (stepsBySeq.get(enr.sequence_id) || []).length;
            const leadInfo = leadMap.get(enr.lead_id);
            const leadName =
              sanitizeSingleLine(leadInfo?.name, 100) ||
              sanitizeSingleLine(leadInfo?.company, 100) ||
              enr.lead_id.slice(0, 8);
            const company = sanitizeSingleLine(leadInfo?.company, 100);
            const stoppedReason = sanitizeSingleLine(enr.stopped_reason, 120);
            return (
              <tr key={enr.id}>
                <td title={company ? `${leadName} — ${company}` : leadName}>
                  <Link href={`/leads/${enr.lead_id}`} style={{ fontWeight: 700 }}>{leadName}</Link>
                </td>
                <td className="small">{sanitizeSingleLine(seq?.name, 100) || "—"}</td>
                <td className="small mono">
                  Step {Math.min(enr.step, totalSteps)} / {totalSteps}
                </td>
                <td className="small mono">{when(enr.next_run_at)}</td>
                <td title={stoppedReason || undefined}>
                  <span className={`pill ${enr.status === "active" ? "hot" : enr.status === "completed" ? "won" : enr.status === "paused" ? "warm" : "lost"}`}>
                    {enr.status}
                  </span>
                </td>
                <td className="cell-actions">
                  <EnrollmentActions enrollmentId={enr.id} status={enr.status} />
                </td>
              </tr>
            );
          })}
        />
      </div>
    </>
  );
}
