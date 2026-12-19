import Link from "next/link";
import { redirect } from "next/navigation";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { requireStaff } from "@/lib/supabase/server";
import { ghs, shortTrackLabel, when } from "@/lib/format";
import { sanitizeSingleLine } from "@/lib/sanitize";
import { getLeadSlaStatus } from "@/lib/team";
import ClaimLeadButton from "@/components/ClaimLeadButton";
import EmptyState from "@/components/EmptyState";
import { PaginatedTable } from "@/components/PaginatedTable";

export default async function MyLeadsPage() {
  const staff = await requireStaff();
  if (!staff) redirect("/login");

  const sb = supabaseAdmin();
  const [mineRes, unassignedRes, tasksRes] = await Promise.all([
    sb
      .from("leads")
      .select("id,name,company,phone,track,stage,temperature,score,est_value_ghs,created_at,first_contacted_at,last_contacted_at,sla_due_at,next_followup_at,opted_out")
      .ilike("assigned_to", staff.email)
      .order("score", { ascending: false })
      .limit(200),
    sb
      .from("leads")
      .select("id,name,company,phone,track,stage,temperature,score,est_value_ghs,created_at,first_contacted_at,last_contacted_at,sla_due_at,opted_out")
      .is("assigned_to", null)
      .not("stage", "in", "(won,lost)")
      .order("score", { ascending: false })
      .limit(50),
    sb
      .from("lead_tasks")
      .select("id,lead_id,title,due_at,completed_at")
      .ilike("assigned_to", staff.email)
      .is("completed_at", null)
      .order("due_at", { ascending: true })
      .limit(30),
  ]);

  const now = new Date();
  const myLeads = (mineRes.data || [])
    .map((l) => ({ lead: l, sla: getLeadSlaStatus(l, now) }))
    .sort((a, b) => {
      if (a.sla.overdue !== b.sla.overdue) return a.sla.overdue ? -1 : 1;
      return Number(b.lead.score || 0) - Number(a.lead.score || 0);
    });

  const overdueCount = myLeads.filter((x) => x.sla.overdue).length;
  const hotOpenCount = myLeads.filter(
    (x) => x.lead.temperature === "hot" && x.lead.stage !== "won" && x.lead.stage !== "lost" && !x.lead.opted_out
  ).length;
  const unassigned = (unassignedRes.data || []).map((l) => ({ lead: l, sla: getLeadSlaStatus(l, now) }));
  const openTasks = tasksRes.data || [];

  return (
    <>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <h1>My Leads</h1>
          <p className="muted">
            Assigned to {staff.email} · {myLeads.length} lead{myLeads.length === 1 ? "" : "s"} ({hotOpenCount} hot open · {overdueCount} SLA overdue).
          </p>
        </div>
        <div className="row">
          {overdueCount > 0 && <span className="pill hot">{overdueCount} SLA OVERDUE</span>}
          <Link href="/notifications" className="btn ghost">Notifications</Link>
        </div>
      </div>

      <div className="card" style={{ marginTop: 12, marginBottom: 16 }}>
        <h2>Assigned to Me (SLA: Hot ≤ 1h · Others ≤ 24h)</h2>
        {myLeads.length === 0 ? (
          <EmptyState
            title="No leads assigned to you yet"
            description="Claim an unassigned lead below or browse All Leads to pick up open enquiries."
            actionLabel="Browse all leads"
            actionHref="/leads"
          />
        ) : (
          <PaginatedTable
            colSpan={7}
            head={
              <tr>
                <th>Lead</th>
                <th>Track</th>
                <th>Stage</th>
                <th>Score</th>
                <th>SLA Status</th>
                <th style={{ textAlign: "right" }}>Est. Value</th>
                <th>Follow-up</th>
              </tr>
            }
            rows={myLeads.map(({ lead: l, sla }) => {
              const name = sanitizeSingleLine(l.name, 120) || sanitizeSingleLine(l.phone, 40) || "Unnamed";
              const company = sanitizeSingleLine(l.company, 120);
              return (
                <tr key={l.id} style={sla.overdue ? { background: "#fafafa" } : undefined}>
                  <td title={company ? `${name} — ${company}` : name}>
                    <Link href={`/leads/${l.id}`} style={{ fontWeight: 700 }}>{name}</Link>
                  </td>
                  <td className="small">{shortTrackLabel(l.track)}</td>
                  <td><span className={`pill ${l.stage}`}>{l.stage}</span></td>
                  <td><span className={`pill ${l.temperature}`}>{l.score}</span></td>
                  <td>
                    <span className={`pill ${sla.overdue ? "hot" : sla.status === "at_risk" ? "warm" : "cold"}`}>
                      {sla.label}
                    </span>
                  </td>
                  <td className="small mono cell-num">{ghs(l.est_value_ghs)}</td>
                  <td className="small">{when(l.next_followup_at)}</td>
                </tr>
              );
            })}
          />
        )}
      </div>

      <div className="grid g2">
        <div className="card">
          <h2>My Open Tasks ({openTasks.length})</h2>
          {openTasks.length === 0 ? (
            <p className="small muted">No open tasks assigned to you.</p>
          ) : (
            <div className="grid" style={{ gap: 8 }}>
              {openTasks.map((t) => {
                const isDuePast = t.due_at && new Date(t.due_at).getTime() < now.getTime();
                return (
                  <div
                    key={t.id}
                    style={{
                      padding: "10px 12px",
                      border: "1px solid var(--border)",
                      borderRadius: 10,
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <div>
                      <div className="small" style={{ fontWeight: 600 }}>{sanitizeSingleLine(t.title, 200)}</div>
                      <div className="small muted">
                        Due: {t.due_at ? when(t.due_at) : "No due date"}{" "}
                        {isDuePast && <span className="pill hot" style={{ marginLeft: 4 }}>OVERDUE</span>}
                      </div>
                    </div>
                    <Link href={`/leads/${t.lead_id}`} className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }}>
                      Open lead
                    </Link>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="card">
          <h2>Unassigned Leads ({unassigned.length})</h2>
          <PaginatedTable
            colSpan={4}
            emptyMessage="All active leads are currently assigned."
            head={
              <tr>
                <th>Lead</th>
                <th>Score</th>
                <th>SLA</th>
                <th>Action</th>
              </tr>
            }
            rows={unassigned.map(({ lead: l, sla }) => {
              const name = sanitizeSingleLine(l.name, 100) || sanitizeSingleLine(l.phone, 40) || "Unnamed";
              return (
                <tr key={l.id}>
                  <td title={`${name} — ${shortTrackLabel(l.track)}`}>
                    <Link href={`/leads/${l.id}`} style={{ fontWeight: 600 }}>{name}</Link>
                  </td>
                  <td><span className={`pill ${l.temperature}`}>{l.score}</span></td>
                  <td>
                    <span className={`pill ${sla.overdue ? "hot" : "cold"}`}>{sla.label}</span>
                  </td>
                  <td className="cell-actions">
                    <ClaimLeadButton leadId={String(l.id)} userEmail={staff.email} />
                  </td>
                </tr>
              );
            })}
          />
        </div>
      </div>
    </>
  );
}
