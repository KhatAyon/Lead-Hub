import Link from "next/link";
import { redirect } from "next/navigation";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { requireStaff } from "@/lib/supabase/server";
import { when } from "@/lib/format";
import { sanitizeSingleLine, sanitizeText } from "@/lib/sanitize";
import { MarkAllReadButton, MarkNotificationReadButton } from "@/components/NotificationActions";
import EmptyState from "@/components/EmptyState";

const KIND_LABELS: Record<string, string> = {
  hot_lead: "HOT LEAD",
  lead_assigned: "ASSIGNED",
  mention: "@MENTION",
  sla_overdue: "SLA OVERDUE",
  task_due: "TASK DUE",
};

export default async function NotificationsPage() {
  const staff = await requireStaff();
  if (!staff) redirect("/login");

  const sb = supabaseAdmin();
  const { data } = await sb
    .from("notifications")
    .select("id,created_at,kind,title,body,lead_id,read_at")
    .ilike("recipient_email", staff.email)
    .order("created_at", { ascending: false })
    .limit(100);

  const items = data || [];
  const unreadCount = items.filter((n) => !n.read_at).length;

  return (
    <>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <h1>Notifications</h1>
          <p className="muted">
            Hot-lead alerts, round-robin assignments, and @mentions ({unreadCount} unread).
          </p>
        </div>
        <MarkAllReadButton disabled={unreadCount === 0} />
      </div>

      {items.length === 0 ? (
        <div className="card">
          <EmptyState
            title="No notifications yet"
            description="You will see alerts here whenever a new hot lead arrives (1h SLA), a lead is assigned to you, or a teammate @mentions you in a note."
            actionLabel="Go to My Leads"
            actionHref="/my-leads"
          />
        </div>
      ) : (
        <div className="grid">
          {items.map((n) => {
            const isUnread = !n.read_at;
            const kind = sanitizeSingleLine(n.kind, 30);
            const title = sanitizeSingleLine(n.title, 200);
            const body = sanitizeText(n.body, 800);
            const isUrgent = kind === "hot_lead" || kind === "sla_overdue";

            return (
              <div
                key={n.id}
                className="card"
                style={{
                  borderLeft: isUnread ? "4px solid #000000" : undefined,
                  opacity: isUnread ? 1 : 0.72,
                }}
              >
                <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
                  <div>
                    <div className="row" style={{ gap: 8 }}>
                      <span className={`pill ${isUrgent ? "hot" : isUnread ? "warm" : "cold"}`}>
                        {KIND_LABELS[kind] || kind}
                      </span>
                      {isUnread && <span className="pill">Unread</span>}
                      <span className="small muted">{when(n.created_at)}</span>
                    </div>
                    <div style={{ fontWeight: 700, marginTop: 6 }}>{title}</div>
                    <div className="small muted" style={{ marginTop: 4, whiteSpace: "pre-wrap" }}>{body}</div>
                  </div>
                  <div className="row">
                    {n.lead_id && (
                      <Link href={`/leads/${n.lead_id}`} className="btn" style={{ padding: "5px 12px", fontSize: 12 }}>
                        Open lead
                      </Link>
                    )}
                    {isUnread && <MarkNotificationReadButton id={String(n.id)} />}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
