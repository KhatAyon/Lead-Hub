import Link from "next/link";
import { redirect } from "next/navigation";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { requireStaff } from "@/lib/supabase/server";
import { when } from "@/lib/format";
import { AUDIT_ACTIONS } from "@/lib/audit";
import { sanitizeSingleLine } from "@/lib/sanitize";
import { PaginatedTable } from "@/components/PaginatedTable";

type SP = { action?: string; actor?: string; q?: string };

const ALLOWED_ACTIONS = new Set<string>(AUDIT_ACTIONS);

export default async function AuditPage({ searchParams }: { searchParams: Promise<SP> }) {
  const admin = await requireStaff("admin");
  if (!admin) redirect("/my-leads");
  const sp = await searchParams;
  const sb = supabaseAdmin();

  let query = sb
    .from("audit_log")
    .select("id,created_at,request_id,actor_email,actor_role,action,entity_type,entity_id,summary,meta")
    .order("created_at", { ascending: false })
    .limit(200);

  if (sp.action && ALLOWED_ACTIONS.has(sp.action)) {
    query = query.eq("action", sp.action);
  }
  if (sp.actor) {
    const actor = sanitizeSingleLine(sp.actor, 120).replace(/[%,()*\\]/g, " ").trim();
    if (actor) query = query.ilike("actor_email", `%${actor}%`);
  }
  if (sp.q) {
    const q = sanitizeSingleLine(sp.q, 120).replace(/[%,()*\\]/g, " ").trim();
    if (q) query = query.or(`summary.ilike.%${q}%,entity_id.ilike.%${q}%,request_id.ilike.%${q}%`);
  }

  const { data } = await query;
  const events = data || [];

  return (
    <>
      <h1>Audit Log</h1>
      <p className="muted">Last 200 staff actions recorded across the platform (stage changes, deletions, exports, imports, rescores, and consent updates).</p>

      <form className="filters" method="get">
        <select name="action" defaultValue={sp.action || ""}>
          <option value="">All actions</option>
          {AUDIT_ACTIONS.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
        <input name="actor" placeholder="Filter by staff email" defaultValue={sp.actor} />
        <input name="q" placeholder="Search summary, entity ID, request ID" defaultValue={sp.q} />
        <button className="btn">Filter</button>
        <Link className="btn ghost" href="/audit">Reset</Link>
      </form>

      <div className="card">
        <PaginatedTable
          colSpan={6}
          emptyMessage="No audit events match your filter."
          head={
            <tr>
              <th>Time (GMT)</th>
              <th>Action</th>
              <th>Actor</th>
              <th>Entity</th>
              <th>Summary</th>
              <th>Request ID</th>
            </tr>
          }
          rows={events.map((ev) => {
            const action = sanitizeSingleLine(ev.action, 40);
            const actorEmail = sanitizeSingleLine(ev.actor_email, 160);
            const actorRole = sanitizeSingleLine(ev.actor_role, 32);
            const entityType = sanitizeSingleLine(ev.entity_type, 40);
            const entityId = sanitizeSingleLine(ev.entity_id, 80);
            const summary = sanitizeSingleLine(ev.summary, 300);
            const reqId = sanitizeSingleLine(ev.request_id, 64);
            const isDestructive = action === "delete_lead" || action === "set_opt_out";
            const linkableLead = entityType === "lead" && entityId && action !== "delete_lead";

            return (
              <tr key={ev.id}>
                <td className="small mono">{when(ev.created_at)}</td>
                <td>
                  <span className={`pill ${isDestructive ? "hot" : "warm"}`}>{action}</span>
                </td>
                <td className="small" style={{ fontWeight: 600 }} title={actorRole ? `${actorEmail} (${actorRole})` : actorEmail}>
                  {actorEmail}
                </td>
                <td className="small mono">
                  {linkableLead ? (
                    <Link href={`/leads/${entityId}`}>{entityId.slice(0, 8)}…</Link>
                  ) : entityId ? (
                    `${entityType}:${entityId.slice(0, 8)}…`
                  ) : (
                    entityType || "—"
                  )}
                </td>
                <td className="small" title={summary}>{summary}</td>
                <td className="small mono muted" title={reqId}>
                  {reqId ? `${reqId.slice(0, 8)}…` : "—"}
                </td>
              </tr>
            );
          })}
        />
      </div>
      <p className="small muted">Showing up to 200 most recent audit events.</p>
    </>
  );
}
