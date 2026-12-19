import Link from "next/link";
import { redirect } from "next/navigation";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { requireStaff } from "@/lib/supabase/server";
import { trackLabel, when } from "@/lib/format";
import { sanitizeSingleLine, sanitizeText } from "@/lib/sanitize";
import { isWhatsAppDryRun, isWhatsAppEnabled, isWithinWhatsApp24hWindow } from "@/lib/whatsapp";
import MarkReadButton from "@/components/MarkReadButton";
import EmptyState from "@/components/EmptyState";

export default async function InboxPage() {
  const staff = await requireStaff();
  if (!staff) redirect("/login");
  const enabled = isWhatsAppEnabled();
  const dryRun = isWhatsAppDryRun();
  const sb = supabaseAdmin();

  let unreadQuery = sb
    .from("leads")
    .select(
      "id,name,company,phone,track,stage,temperature,score,opted_out,assigned_to,unread_inbound_count,last_inbound_at,ai_suggested_reply,ai_suggested_reply_at"
    )
    .gt("unread_inbound_count", 0)
    .order("last_inbound_at", { ascending: false })
    .limit(100);
  if (staff.role === "agent") {
    const safeEmail = staff.email.replace(/[,()]/g, "");
    unreadQuery = unreadQuery.or(`assigned_to.is.null,assigned_to.ilike.${safeEmail}`);
  }
  const { data: unreadLeads } = await unreadQuery;

  const leads = unreadLeads || [];
  const leadIds = leads.map((l) => String(l.id));

  const latestByLead = new Map<string, { body: string; channel: string; ts: string }>();
  if (leadIds.length > 0) {
    const { data: msgs } = await sb
      .from("messages")
      .select("lead_id,channel,body,sent_at,created_at")
      .in("lead_id", leadIds)
      .eq("direction", "inbound")
      .order("created_at", { ascending: false })
      .limit(300);

    for (const m of msgs || []) {
      const lid = String(m.lead_id);
      if (!latestByLead.has(lid)) {
        latestByLead.set(lid, {
          body: sanitizeText(m.body, 400),
          channel: sanitizeSingleLine(m.channel, 20),
          ts: String(m.sent_at || m.created_at),
        });
      }
    }
  }

  const totalUnread = leads.reduce((sum, l) => sum + Number(l.unread_inbound_count || 0), 0);

  return (
    <>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <h1>Inbox</h1>
          <p className="muted">
            Leads with unread inbound messages ({leads.length} conversation{leads.length === 1 ? "" : "s"} · {totalUnread} unread).
          </p>
        </div>
        <div className="row">
          <span className={`pill ${enabled ? "hot" : "cold"}`}>
            {enabled ? (dryRun ? "WhatsApp Enabled (Dry Run)" : "WhatsApp Enabled") : "WhatsApp Disabled"}
          </span>
        </div>
      </div>

      {!enabled && (
        <div className="card" style={{ marginBottom: 14 }}>
          <div className="small">
            <b>WhatsApp Business Cloud API is currently disabled.</b> Set{" "}
            <code className="mono">WHATSAPP_ENABLED=true</code> along with{" "}
            <code className="mono">WHATSAPP_VERIFY_TOKEN</code>, <code className="mono">WHATSAPP_APP_SECRET</code>,{" "}
            <code className="mono">WHATSAPP_ACCESS_TOKEN</code>, and{" "}
            <code className="mono">WHATSAPP_PHONE_NUMBER_ID</code> to receive webhooks at{" "}
            <code className="mono">/api/webhooks/whatsapp</code> and send replies directly from lead pages.
          </div>
        </div>
      )}

      {leads.length === 0 ? (
        <div className="card">
          <EmptyState
            title="All caught up"
            description="No leads have unread inbound messages right now. New inbound WhatsApp messages appear here automatically with AI re-scoring and a suggested reply draft."
            actionLabel="Browse all leads"
            actionHref="/leads"
          />
        </div>
      ) : (
        <div className="grid">
          {leads.map((l) => {
            const lid = String(l.id);
            const name = sanitizeSingleLine(l.name, 160) || sanitizeSingleLine(l.phone, 40) || "Unnamed lead";
            const company = sanitizeSingleLine(l.company, 160);
            const phone = sanitizeSingleLine(l.phone, 40);
            const latest = latestByLead.get(lid);
            const suggested = sanitizeText(l.ai_suggested_reply, 400);
            const inWindow = isWithinWhatsApp24hWindow(l.last_inbound_at);
            const unreadCount = Number(l.unread_inbound_count || 0);

            return (
              <div className="card" key={lid}>
                <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
                  <div>
                    <div className="row" style={{ gap: 8 }}>
                      <Link href={`/leads/${lid}`} style={{ fontWeight: 700, fontSize: 16 }}>
                        {name}
                      </Link>
                      <span className="pill hot">{unreadCount} unread</span>
                      <span className={`pill ${l.temperature}`}>{l.temperature} · {l.score}</span>
                      <span className={`pill ${inWindow ? "warm" : "cold"}`}>
                        {inWindow ? "24h window open" : "Template required"}
                      </span>
                      {l.opted_out && <span className="pill lost">OPTED OUT</span>}
                    </div>
                    <div className="small muted" style={{ marginTop: 4 }}>
                      {company ? `${company} · ` : ""}
                      {trackLabel(l.track)} · {phone || "No phone"} · Last inbound {when(l.last_inbound_at)}
                    </div>
                  </div>
                  <div className="row">
                    <Link href={`/leads/${lid}`} className="btn">Open &amp; reply</Link>
                    <MarkReadButton leadId={lid} />
                  </div>
                </div>

                {latest && (
                  <div
                    style={{
                      marginTop: 12,
                      padding: "10px 12px",
                      border: "1px solid var(--border)",
                      borderRadius: 10,
                      background: "var(--surface-subtle, #f4f4f5)",
                    }}
                  >
                    <div className="small muted" style={{ marginBottom: 4 }}>
                      Latest inbound ({latest.channel.toUpperCase()} · {when(latest.ts)})
                    </div>
                    <div className="small" style={{ whiteSpace: "pre-wrap" }}>{latest.body}</div>
                  </div>
                )}

                {suggested && !l.opted_out && (
                  <div
                    style={{
                      marginTop: 10,
                      padding: "10px 12px",
                      border: "1px dashed var(--border)",
                      borderRadius: 10,
                    }}
                  >
                    <div className="small muted" style={{ marginBottom: 4 }}>
                      ✦ AI-suggested reply {l.ai_suggested_reply_at ? `· ${when(l.ai_suggested_reply_at)}` : ""}
                    </div>
                    <div className="small" style={{ whiteSpace: "pre-wrap" }}>{suggested}</div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
