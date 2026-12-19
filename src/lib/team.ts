import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "./supabase/admin";
import { ADMIN_ONLY_ROUTES, isAdminOnlyRoute, type StaffRole, type StaffUser } from "./supabase/roles";
import { sanitizeEmailAddress, sanitizeSingleLine, sanitizeText } from "./sanitize";
import { logger } from "./logger";

export { ADMIN_ONLY_ROUTES, isAdminOnlyRoute };

export const HOT_SLA_MS = 60 * 60 * 1000; // 1 hour
export const DEFAULT_SLA_MS = 24 * 60 * 60 * 1000; // 24 hours

/** Admins can access every lead; agents can access only their own and unassigned leads. */
export function canAccessLead(
  user: Pick<StaffUser, "role" | "email"> | null | undefined,
  lead: { assigned_to?: string | null } | null | undefined
): boolean {
  if (!user || !lead) return false;
  if (user.role === "admin") return true;
  const assignee = (lead.assigned_to || "").trim().toLowerCase();
  if (!assignee) return true; // unassigned leads are visible to agents
  return assignee === user.email.trim().toLowerCase();
}

/** Agents cannot export or delete leads; only admins can. */
export function canExportOrDelete(user: Pick<StaffUser, "role"> | null | undefined): boolean {
  return user?.role === "admin";
}

// ---------------------------------------------------------------- SLA rules
export type SlaState = {
  status: "met" | "ok" | "at_risk" | "overdue" | "closed";
  overdue: boolean;
  slaHours: 1 | 24;
  dueAt: string;
  overdueMinutes: number;
  remainingMinutes: number;
  label: string;
};

export function computeSlaDueAt(createdAt: string | Date, temperature?: string | null): string {
  const base = createdAt instanceof Date ? createdAt.getTime() : new Date(createdAt).getTime();
  const safeBase = Number.isFinite(base) ? base : Date.now();
  const windowMs = temperature === "hot" ? HOT_SLA_MS : DEFAULT_SLA_MS;
  return new Date(safeBase + windowMs).toISOString();
}

export function getLeadSlaStatus(
  lead: {
    created_at?: string | null;
    temperature?: string | null;
    stage?: string | null;
    first_contacted_at?: string | null;
    last_contacted_at?: string | null;
    sla_due_at?: string | null;
    opted_out?: boolean | null;
  },
  now: Date = new Date()
): SlaState {
  const slaHours: 1 | 24 = lead.temperature === "hot" ? 1 : 24;
  const dueAt =
    lead.sla_due_at && Number.isFinite(new Date(lead.sla_due_at).getTime())
      ? new Date(lead.sla_due_at).toISOString()
      : computeSlaDueAt(lead.created_at || now, lead.temperature);

  if (lead.stage === "won" || lead.stage === "lost" || lead.opted_out) {
    return {
      status: "closed",
      overdue: false,
      slaHours,
      dueAt,
      overdueMinutes: 0,
      remainingMinutes: 0,
      label: "Closed",
    };
  }

  if (lead.first_contacted_at || lead.last_contacted_at) {
    return {
      status: "met",
      overdue: false,
      slaHours,
      dueAt,
      overdueMinutes: 0,
      remainingMinutes: 0,
      label: "Contacted",
    };
  }

  const diffMs = new Date(dueAt).getTime() - now.getTime();
  if (diffMs < 0) {
    const overdueMinutes = Math.max(1, Math.round(Math.abs(diffMs) / 60_000));
    const human =
      overdueMinutes >= 60
        ? `${Math.floor(overdueMinutes / 60)}h ${overdueMinutes % 60}m`
        : `${overdueMinutes}m`;
    return {
      status: "overdue",
      overdue: true,
      slaHours,
      dueAt,
      overdueMinutes,
      remainingMinutes: 0,
      label: `SLA overdue (${human})`,
    };
  }

  const remainingMinutes = Math.max(1, Math.round(diffMs / 60_000));
  const windowMs = slaHours * 60 * 60 * 1000;
  const atRisk = diffMs <= windowMs * 0.25;
  const human =
    remainingMinutes >= 60
      ? `${Math.floor(remainingMinutes / 60)}h ${remainingMinutes % 60}m left`
      : `${remainingMinutes}m left`;

  return {
    status: atRisk ? "at_risk" : "ok",
    overdue: false,
    slaHours,
    dueAt,
    overdueMinutes: 0,
    remainingMinutes,
    label: `SLA ${human}`,
  };
}

// ---------------------------------------------------------------- Staff directory & @mentions
export type StaffMember = {
  email: string;
  role: StaffRole;
  display_name: string | null;
  tracks: string[];
};

export async function listActiveStaff(clientOverride?: SupabaseClient): Promise<StaffMember[]> {
  const sb = clientOverride || supabaseAdmin();
  try {
    const { data } = await sb
      .from("admin_users")
      .select("email,role,display_name,tracks,active")
      .eq("active", true)
      .order("email", { ascending: true });

    if (Array.isArray(data) && data.length > 0) {
      return data
        .map((r) => ({
          email: String(r.email || "").trim().toLowerCase(),
          role: (r.role === "admin" ? "admin" : "agent") as StaffRole,
          display_name: r.display_name ? sanitizeSingleLine(String(r.display_name), 120) : null,
          tracks: Array.isArray(r.tracks) ? r.tracks.map((t: unknown) => String(t)) : [],
        }))
        .filter((r) => Boolean(r.email));
    }
  } catch {
    // fallback to ADMIN_EMAILS below
  }

  const fallback = (process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return fallback.map((email) => ({
    email,
    role: "admin",
    display_name: null,
    tracks: [],
  }));
}

/** Extracts @mention tokens (handles or emails) from a note body. */
export function extractMentionTokens(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/(?:^|\s)@([a-zA-Z0-9._+-]+(?:@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})?)/g);
  if (!matches) return [];
  return Array.from(
    new Set(
      matches
        .map((m) => m.trim().slice(1).toLowerCase())
        .filter(Boolean)
    )
  );
}

/** Matches @mentions in a note body against active staff (full email, email local-part, or display name). */
export function resolveMentionedStaff(text: string, staffList: StaffMember[]): StaffMember[] {
  const tokens = extractMentionTokens(text);
  if (tokens.length === 0 || staffList.length === 0) return [];

  const matched = new Map<string, StaffMember>();
  for (const token of tokens) {
    for (const member of staffList) {
      const email = member.email.toLowerCase();
      const local = email.split("@")[0] || "";
      const displaySlug = (member.display_name || "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ".");
      const displayFirst = (member.display_name || "").trim().toLowerCase().split(/\s+/)[0] || "";

      if (
        token === email ||
        token === local ||
        (displaySlug && token === displaySlug) ||
        (displayFirst && displayFirst.length >= 2 && token === displayFirst)
      ) {
        matched.set(email, member);
      }
    }
  }
  return Array.from(matched.values());
}

// ---------------------------------------------------------------- Round-robin assignment by track
export async function assignLeadRoundRobin(
  leadId: string,
  track: string,
  opts: { sb?: SupabaseClient; now?: Date; leadName?: string | null } = {}
): Promise<{ assignedTo: string | null }> {
  const sb = opts.sb || supabaseAdmin();
  const nowIso = (opts.now || new Date()).toISOString();
  const cleanTrack = sanitizeSingleLine(track, 40) || "unknown";

  const staffList = await listActiveStaff(sb);
  if (staffList.length === 0) return { assignedTo: null };

  // Prefer staff dedicated to this track; fall back to generalist staff (tracks = []); then all active staff
  const trackDedicated = staffList.filter((m) => m.tracks.includes(cleanTrack));
  const generalists = staffList.filter((m) => m.tracks.length === 0);
  const pool =
    trackDedicated.length > 0
      ? trackDedicated
      : generalists.length > 0
        ? generalists
        : staffList;

  const sortedPool = [...pool].sort((a, b) => (a.email < b.email ? -1 : a.email > b.email ? 1 : 0));

  let lastEmail: string | null = null;
  try {
    const { data: stateRow } = await sb
      .from("round_robin_state")
      .select("last_assigned_email")
      .eq("track", cleanTrack)
      .maybeSingle();
    if (stateRow?.last_assigned_email) {
      lastEmail = String(stateRow.last_assigned_email).trim().toLowerCase();
    }
  } catch {
    // ignore in minimal mocks
  }

  const lastIdx = lastEmail ? sortedPool.findIndex((m) => m.email === lastEmail) : -1;
  const nextMember = sortedPool[(lastIdx + 1) % sortedPool.length];
  const assignedTo = nextMember.email;

  await sb
    .from("leads")
    .update({ assigned_to: assignedTo, assigned_at: nowIso })
    .eq("id", leadId);

  try {
    await sb.from("round_robin_state").upsert(
      { track: cleanTrack, last_assigned_email: assignedTo, updated_at: nowIso },
      { onConflict: "track" }
    );
  } catch {
    // non-fatal
  }

  await sb.from("lead_activities").insert({
    lead_id: leadId,
    kind: "lead_assigned",
    body: `Auto-assigned to ${assignedTo} (round-robin: ${cleanTrack}).`,
    meta: { assigned_to: assignedTo, track: cleanTrack, method: "round_robin" },
  });

  await createNotification(
    {
      recipientEmail: assignedTo,
      kind: "lead_assigned",
      title: `New ${cleanTrack} lead assigned`,
      body: `${sanitizeSingleLine(opts.leadName, 120) || "A new lead"} was assigned to you via round-robin.`,
      leadId,
      meta: { track: cleanTrack, method: "round_robin" },
    },
    sb
  );

  logger.info("team.round_robin_assigned", { lead_id: leadId, track: cleanTrack });
  return { assignedTo };
}

// ---------------------------------------------------------------- Notifications & hot-lead alerts
export type NotificationKind = "hot_lead" | "lead_assigned" | "mention" | "sla_overdue" | "task_due";

export async function createNotification(
  params: {
    recipientEmail: string;
    kind: NotificationKind;
    title: string;
    body: string;
    leadId?: string | null;
    meta?: Record<string, unknown>;
  },
  clientOverride?: SupabaseClient
): Promise<boolean> {
  const recipient = sanitizeEmailAddress(params.recipientEmail);
  if (!recipient) return false;
  const sb = clientOverride || supabaseAdmin();
  try {
    const { error } = await sb.from("notifications").insert({
      recipient_email: recipient,
      kind: params.kind,
      title: sanitizeSingleLine(params.title, 180),
      body: sanitizeText(params.body, 1000),
      lead_id: params.leadId || null,
      meta: params.meta || {},
    });
    return !error;
  } catch {
    return false;
  }
}

/**
 * Creates in-app notifications for a new hot lead (assignee + active admins)
 * and optionally triggers an email or WhatsApp alert to the sales line when configured.
 */
export async function notifyHotLead(
  lead: {
    id: string;
    name?: string | null;
    company?: string | null;
    track?: string | null;
    score?: number | null;
    assigned_to?: string | null;
    ai_next_action?: string | null;
  },
  opts: { sb?: SupabaseClient; fetchImpl?: typeof fetch } = {}
): Promise<{ inAppCount: number; emailAlertSent: boolean; whatsappAlertSent: boolean }> {
  const sb = opts.sb || supabaseAdmin();
  const staffList = await listActiveStaff(sb);
  const recipients = new Set<string>();
  if (lead.assigned_to) {
    const norm = sanitizeEmailAddress(lead.assigned_to);
    if (norm) recipients.add(norm);
  }
  for (const m of staffList) {
    if (m.role === "admin") recipients.add(m.email);
  }

  const label = sanitizeSingleLine(lead.name || lead.company || "New hot lead", 120);
  const track = sanitizeSingleLine(lead.track || "unknown", 40);
  const score = Number(lead.score || 0);
  const nextAction = sanitizeSingleLine(lead.ai_next_action, 220);

  let inAppCount = 0;
  for (const recipientEmail of recipients) {
    const ok = await createNotification(
      {
        recipientEmail,
        kind: "hot_lead",
        title: `Hot lead (${score}): ${label}`,
        body: `SLA: contact within 1 hour. Track: ${track}.${nextAction ? ` Next: ${nextAction}` : ""}`,
        leadId: lead.id,
        meta: { score, track, sla_hours: 1 },
      },
      sb
    );
    if (ok) inAppCount++;
  }

  let emailAlertSent = false;
  let whatsappAlertSent = false;
  const doFetch = opts.fetchImpl || fetch;

  // Optional Resend email alert to sales line (non-blocking, no PII beyond lead name/company/score)
  const alertEmail = sanitizeEmailAddress(process.env.HOT_LEAD_ALERT_EMAIL);
  const resendKey = process.env.RESEND_API_KEY?.trim();
  if (alertEmail && resendKey) {
    try {
      const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/+$/, "");
      const link = appUrl ? `${appUrl}/leads/${lead.id}` : `/leads/${lead.id}`;
      const res = await doFetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: process.env.EMAIL_FROM?.trim() || "hello@thehoneypalaceafrica.com",
          to: [alertEmail],
          subject: `[HOT LEAD · Score ${score}] ${label} — 1h SLA`,
          text: `New hot lead (${track}, score ${score}): ${label}\nAssigned to: ${lead.assigned_to || "Unassigned"}\nSLA: Contact within 1 hour.\nNext action: ${nextAction || "Review lead in dashboard"}\nOpen lead: ${link}`,
        }),
        signal: AbortSignal.timeout(8_000),
      });
      emailAlertSent = res.ok;
    } catch {
      emailAlertSent = false;
    }
  }

  // Optional WhatsApp Cloud API alert to internal sales line
  const waAlertEnabled = (process.env.HOT_LEAD_ALERT_WHATSAPP_ENABLED || "").trim().toLowerCase() === "true";
  const salesWa = (process.env.HOT_LEAD_ALERT_WHATSAPP || process.env.NEXT_PUBLIC_SALES_WHATSAPP || "").replace(/\D/g, "");
  const waToken = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const waPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  if (waAlertEnabled && salesWa.length >= 10 && waToken && waPhoneId) {
    try {
      const res = await doFetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(waPhoneId)}/messages`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${waToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: salesWa,
          type: "text",
          text: {
            body: `HOT LEAD (score ${score}, ${track}): ${label}. SLA: 1 hour. Assigned: ${lead.assigned_to || "Unassigned"}.`,
          },
        }),
        signal: AbortSignal.timeout(8_000),
      });
      whatsappAlertSent = res.ok;
    } catch {
      whatsappAlertSent = false;
    }
  }

  logger.info("team.hot_lead_notified", {
    lead_id: lead.id,
    in_app_count: inAppCount,
    email_alert: emailAlertSent,
    whatsapp_alert: whatsappAlertSent,
  });

  return { inAppCount, emailAlertSent, whatsappAlertSent };
}
