import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "../../lib/supabase/admin";
import { recordAudit } from "../../lib/audit";
import { logger } from "../../lib/logger";
import { sanitizeEmailAddress, sanitizeSingleLine } from "../../lib/sanitize";
import { createNotification } from "../../lib/team";

export type OutreachMailboxStatus = "active" | "warming" | "paused" | "disabled";

export type OutreachMailboxRecord = {
  id: string;
  created_at?: string;
  updated_at?: string;
  email: string;
  display_name: string;
  domain: string;
  provider: "resend" | "smtp";
  status: OutreachMailboxStatus;
  warmup_enabled: boolean;
  warmup_started_at: string;
  warmup_day: number;
  warmup_daily_start: number;
  warmup_daily_increment: number;
  daily_cap: number;
  sent_today: number;
  sent_today_date: string;
  total_sent: number;
  total_bounced: number;
  total_complained: number;
  bounce_rate_pct: number;
  complaint_rate_pct: number;
  last_used_at: string | null;
};

export type MailboxHealthResult = {
  status: "healthy" | "warning" | "critical";
  bounceRatePct: number;
  complaintRatePct: number;
  shouldAutoPause: boolean;
  reason?: string;
};

const DEFAULT_PRIMARY_DOMAINS = ["thehoneypalaceafrica.com", "www.thehoneypalaceafrica.com"];
const ACCRA_DEFAULT_TZ = "Africa/Accra";
const DAY_MS = 86_400_000;

export function getPrimaryCompanyDomains(): string[] {
  const configured = (process.env.PRIMARY_COMPANY_DOMAIN || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return Array.from(new Set([...DEFAULT_PRIMARY_DOMAINS, ...configured]));
}

export function extractDomainFromEmailOrHost(emailOrDomain: string): string {
  const raw = (emailOrDomain || "").trim().toLowerCase();
  if (!raw) return "";
  if (raw.includes("@")) {
    return raw.split("@").pop()?.trim() || "";
  }
  return raw.replace(/^https?:\/\//, "").split("/")[0]?.trim() || "";
}

/**
 * Returns true when an address/domain matches the main apex company domain
 * (`thehoneypalaceafrica.com`). Dedicated outreach subdomains such as
 * `outreach.thehoneypalaceafrica.com` return `false`.
 */
export function isMainCompanyDomain(emailOrDomain: string): boolean {
  const host = extractDomainFromEmailOrHost(emailOrDomain);
  if (!host) return false;
  return getPrimaryCompanyDomains().includes(host);
}

/** Validates an outreach mailbox sender address and blocks main apex domains. */
export function validateOutreachSenderEmail(email: string): {
  ok: true;
  email: string;
  domain: string;
} | {
  ok: false;
  error: string;
} {
  const clean = sanitizeEmailAddress(email);
  if (!clean) {
    return { ok: false, error: "Invalid sender email address." };
  }
  const domain = extractDomainFromEmailOrHost(clean);
  if (!domain) {
    return { ok: false, error: "Missing sender email domain." };
  }
  if (isMainCompanyDomain(clean)) {
    return {
      ok: false,
      error: `Blocked: never send outreach from main company domain (${domain}). Use a dedicated sending subdomain or domain (e.g. sales@outreach.thehoneypalaceafrica.com).`,
    };
  }
  return { ok: true, email: clean, domain };
}

/** Formats YYYY-MM-DD in Africa/Accra (or supplied IANA timezone). */
export function formatDateInTimezone(date: Date, timezone = ACCRA_DEFAULT_TZ): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/** Calculates effective daily cap accounting for gradual warm-up ramp. */
export function computeEffectiveDailyCap(
  mailbox: Pick<
    OutreachMailboxRecord,
    "status" | "warmup_enabled" | "warmup_started_at" | "warmup_day" | "warmup_daily_start" | "warmup_daily_increment" | "daily_cap"
  >,
  now: Date = new Date()
): number {
  const hardCap = Math.max(1, Number(mailbox.daily_cap || 50));
  if (!mailbox.warmup_enabled || mailbox.status !== "warming") {
    return hardCap;
  }

  let dayNum = Math.max(1, Number(mailbox.warmup_day || 1));
  if (mailbox.warmup_started_at) {
    const startMs = new Date(mailbox.warmup_started_at).getTime();
    if (Number.isFinite(startMs) && now.getTime() >= startMs) {
      const elapsedDays = Math.floor((now.getTime() - startMs) / DAY_MS) + 1;
      dayNum = Math.max(dayNum, elapsedDays);
    }
  }

  const start = Math.max(1, Number(mailbox.warmup_daily_start || 10));
  const inc = Math.max(0, Number(mailbox.warmup_daily_increment || 5));
  return Math.min(hardCap, start + (dayNum - 1) * inc);
}

/** Evaluates bounce & complaint rates and flags mailboxes that should auto-pause. */
export function computeMailboxHealth(
  mailbox: Pick<OutreachMailboxRecord, "total_sent" | "total_bounced" | "total_complained">
): MailboxHealthResult {
  const totalSent = Math.max(0, Number(mailbox.total_sent || 0));
  const bounced = Math.max(0, Number(mailbox.total_bounced || 0));
  const complained = Math.max(0, Number(mailbox.total_complained || 0));

  const bounceRatePct = totalSent > 0 ? Math.round((bounced / totalSent) * 10000) / 100 : 0;
  const complaintRatePct = totalSent > 0 ? Math.round((complained / totalSent) * 10000) / 100 : 0;

  if (totalSent >= 10 && complaintRatePct > 0.5) {
    return {
      status: "critical",
      bounceRatePct,
      complaintRatePct,
      shouldAutoPause: true,
      reason: `Spam complaint rate ${complaintRatePct}% exceeds 0.5% threshold (${complained}/${totalSent}).`,
    };
  }
  if (totalSent >= 10 && bounceRatePct > 8) {
    return {
      status: "critical",
      bounceRatePct,
      complaintRatePct,
      shouldAutoPause: true,
      reason: `Hard bounce rate ${bounceRatePct}% exceeds 8% threshold (${bounced}/${totalSent}).`,
    };
  }
  if (totalSent >= 10 && (bounceRatePct > 4 || complaintRatePct > 0.2)) {
    return {
      status: "warning",
      bounceRatePct,
      complaintRatePct,
      shouldAutoPause: false,
      reason: `Elevated bounce (${bounceRatePct}%) or complaint (${complaintRatePct}%) rate.`,
    };
  }

  return {
    status: "healthy",
    bounceRatePct,
    complaintRatePct,
    shouldAutoPause: false,
  };
}

export type SelectedMailboxResult =
  | {
      ok: true;
      mailbox: OutreachMailboxRecord;
      effectiveCap: number;
      sentToday: number;
      virtual: boolean;
    }
  | {
      ok: false;
      code: "main_domain_blocked" | "daily_cap_reached" | "no_healthy_mailbox";
      error: string;
    };

/**
 * Selects the next healthy dedicated-domain outreach mailbox via round-robin (`last_used_at` oldest first),
 * respecting daily warm-up/hard caps and blocking main apex domains.
 */
export async function selectNextMailbox(opts: {
  preferredMailboxId?: string | null;
  now?: Date;
  sb?: SupabaseClient;
} = {}): Promise<SelectedMailboxResult> {
  const now = opts.now || new Date();
  const todayAccra = formatDateInTimezone(now, ACCRA_DEFAULT_TZ);
  const sb = opts.sb || supabaseAdmin();

  let rows: OutreachMailboxRecord[] = [];
  try {
    const { data, error } = await sb
      .from("outreach_mailboxes")
      .select("*")
      .in("status", ["active", "warming"])
      .order("last_used_at", { ascending: true, nullsFirst: true });
    if (!error && Array.isArray(data)) {
      rows = data as OutreachMailboxRecord[];
    }
  } catch {
    rows = [];
  }

  if (rows.length === 0) {
    const envFrom = (process.env.OUTREACH_EMAIL_FROM || "").trim();
    if (!envFrom) {
      return {
        ok: false,
        code: "no_healthy_mailbox",
        error: "No active outreach mailbox configured and OUTREACH_EMAIL_FROM is unset.",
      };
    }
    const validation = validateOutreachSenderEmail(envFrom);
    if (!validation.ok) {
      return { ok: false, code: "main_domain_blocked", error: validation.error };
    }
    const virtualMailbox: OutreachMailboxRecord = {
      id: "env-outreach-mailbox",
      email: validation.email,
      display_name: "The Honey Palace Africa Outreach",
      domain: validation.domain,
      provider: "resend",
      status: "active",
      warmup_enabled: false,
      warmup_started_at: now.toISOString(),
      warmup_day: 1,
      warmup_daily_start: 10,
      warmup_daily_increment: 5,
      daily_cap: getChannelDailyCap("email"),
      sent_today: 0,
      sent_today_date: todayAccra,
      total_sent: 0,
      total_bounced: 0,
      total_complained: 0,
      bounce_rate_pct: 0,
      complaint_rate_pct: 0,
      last_used_at: null,
    };
    return {
      ok: true,
      mailbox: virtualMailbox,
      effectiveCap: virtualMailbox.daily_cap,
      sentToday: 0,
      virtual: true,
    };
  }

  // Prioritize preferredMailboxId first if specified, otherwise least recently used
  const ordered = [...rows].sort((a, b) => {
    if (opts.preferredMailboxId) {
      if (a.id === opts.preferredMailboxId && b.id !== opts.preferredMailboxId) return -1;
      if (b.id === opts.preferredMailboxId && a.id !== opts.preferredMailboxId) return 1;
    }
    const aTs = a.last_used_at ? new Date(a.last_used_at).getTime() : 0;
    const bTs = b.last_used_at ? new Date(b.last_used_at).getTime() : 0;
    return aTs - bTs;
  });

  let sawCapReached = false;
  let sawMainDomainBlocked = false;

  for (const mb of ordered) {
    if (isMainCompanyDomain(mb.email) || isMainCompanyDomain(mb.domain)) {
      sawMainDomainBlocked = true;
      continue;
    }

    const health = computeMailboxHealth(mb);
    if (health.shouldAutoPause) {
      try {
        await sb
          .from("outreach_mailboxes")
          .update({
            status: "paused",
            bounce_rate_pct: health.bounceRatePct,
            complaint_rate_pct: health.complaintRatePct,
          })
          .eq("id", mb.id);
      } catch {
        // non-fatal mock/DB update
      }
      continue;
    }

    const sentToday = mb.sent_today_date === todayAccra ? Number(mb.sent_today || 0) : 0;
    const effectiveCap = computeEffectiveDailyCap(mb, now);
    if (sentToday >= effectiveCap) {
      sawCapReached = true;
      continue;
    }

    return {
      ok: true,
      mailbox: mb,
      effectiveCap,
      sentToday,
      virtual: false,
    };
  }

  if (sawCapReached) {
    return {
      ok: false,
      code: "daily_cap_reached",
      error: "All active/warming outreach mailboxes have reached their daily send cap.",
    };
  }
  if (sawMainDomainBlocked) {
    return {
      ok: false,
      code: "main_domain_blocked",
      error: "Configured outreach mailbox uses the protected main apex domain.",
    };
  }
  return {
    ok: false,
    code: "no_healthy_mailbox",
    error: "No healthy outreach mailbox available.",
  };
}

/** Increments daily & lifetime counters for an outreach mailbox after dispatch. */
export async function recordMailboxSend(
  mailboxId: string | null | undefined,
  now: Date = new Date(),
  sbOverride?: SupabaseClient
): Promise<void> {
  if (!mailboxId || mailboxId === "env-outreach-mailbox") return;
  const sb = sbOverride || supabaseAdmin();
  const todayAccra = formatDateInTimezone(now, ACCRA_DEFAULT_TZ);

  const { data: mb } = await sb.from("outreach_mailboxes").select("*").eq("id", mailboxId).maybeSingle();
  if (!mb) return;

  const currentSentToday = mb.sent_today_date === todayAccra ? Number(mb.sent_today || 0) : 0;
  const nextSentToday = currentSentToday + 1;
  const nextTotal = Number(mb.total_sent || 0) + 1;

  await sb
    .from("outreach_mailboxes")
    .update({
      sent_today: nextSentToday,
      sent_today_date: todayAccra,
      total_sent: nextTotal,
      last_used_at: now.toISOString(),
    })
    .eq("id", mailboxId);
}

/** Records bounce/complaint telemetry on a mailbox and auto-pauses if health thresholds fail. */
export async function recordMailboxEvent(
  mailboxId: string | null | undefined,
  kind: "bounce" | "complaint",
  sbOverride?: SupabaseClient
): Promise<{ paused: boolean; health?: MailboxHealthResult }> {
  if (!mailboxId || mailboxId === "env-outreach-mailbox") return { paused: false };
  const sb = sbOverride || supabaseAdmin();
  const { data: mb } = await sb.from("outreach_mailboxes").select("*").eq("id", mailboxId).maybeSingle();
  if (!mb) return { paused: false };

  const totalSent = Math.max(1, Number(mb.total_sent || 1));
  const totalBounced = Number(mb.total_bounced || 0) + (kind === "bounce" ? 1 : 0);
  const totalComplained = Number(mb.total_complained || 0) + (kind === "complaint" ? 1 : 0);

  const health = computeMailboxHealth({
    total_sent: totalSent,
    total_bounced: totalBounced,
    total_complained: totalComplained,
  });

  const patch: Record<string, unknown> = {
    total_bounced: totalBounced,
    total_complained: totalComplained,
    bounce_rate_pct: health.bounceRatePct,
    complaint_rate_pct: health.complaintRatePct,
  };
  if (health.shouldAutoPause && mb.status !== "paused") {
    patch.status = "paused";
  }

  await sb.from("outreach_mailboxes").update(patch).eq("id", mailboxId);

  if (health.shouldAutoPause && mb.status !== "paused") {
    await recordAudit(
      {
        actorEmail: "system:deliverability",
        actorType: "system",
        action: "mailbox_paused",
        entityType: "outreach_mailbox",
        entityId: mailboxId,
        summary: `Auto-paused mailbox ${mb.email}: ${health.reason}`,
        afterState: {
          status: "paused",
          bounce_rate_pct: health.bounceRatePct,
          complaint_rate_pct: health.complaintRatePct,
        },
      },
      sb
    );
    try {
      const { data: admins } = await sb
        .from("admin_users")
        .select("email")
        .eq("role", "admin")
        .eq("active", true)
        .limit(5);
      for (const a of admins || []) {
        await createNotification(
          {
            recipientEmail: String(a.email),
            kind: "sla_overdue",
            title: `Mailbox auto-paused: ${mb.email}`,
            body: health.reason || "Deliverability threshold exceeded.",
          },
          sb
        ).catch(() => {});
      }
    } catch {
      // non-fatal
    }
    logger.warn("outreach.mailbox_auto_paused", {
      mailbox_id: mailboxId,
      bounce_rate_pct: health.bounceRatePct,
      complaint_rate_pct: health.complaintRatePct,
    });
  }

  return { paused: health.shouldAutoPause, health };
}

// ---------------------------------------------------------------- Send Windows (Recipient Timezone)

/** Returns 0-23 local hour in the target IANA timezone (defaults to Africa/Accra). */
export function getHourInTimezone(date: Date, timezone = ACCRA_DEFAULT_TZ): number {
  const tz = sanitizeSingleLine(timezone, 64) || ACCRA_DEFAULT_TZ;
  try {
    const formatted = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hour: "2-digit",
      hour12: false,
    }).format(date);
    const n = Number(formatted);
    return Number.isFinite(n) ? n % 24 : date.getUTCHours();
  } catch {
    return date.getUTCHours();
  }
}

export function isWithinSendWindow(
  date: Date,
  opts: { timezone?: string | null; startHour?: number; endHour?: number } = {}
): boolean {
  const start = Number.isFinite(opts.startHour) ? Number(opts.startHour) : 7;
  const end = Number.isFinite(opts.endHour) ? Number(opts.endHour) : 20;
  const hour = getHourInTimezone(date, opts.timezone || ACCRA_DEFAULT_TZ);
  if (start <= end) {
    return hour >= start && hour < end;
  }
  return hour >= start || hour < end;
}

/** Finds the next timestamp at `>= startHour` inside the recipient's send window. */
export function nextAllowedSendTime(
  date: Date,
  opts: { timezone?: string | null; startHour?: number; endHour?: number } = {}
): Date {
  if (isWithinSendWindow(date, opts)) return new Date(date.getTime());
  const start = Number.isFinite(opts.startHour) ? Number(opts.startHour) : 7;
  const tz = opts.timezone || ACCRA_DEFAULT_TZ;
  // Step hour-by-hour up to 36h until inside recipient window, then snap to minute 0
  for (let h = 1; h <= 36; h++) {
    const candidate = new Date(date.getTime() + h * 3_600_000);
    if (getHourInTimezone(candidate, tz) === start && isWithinSendWindow(candidate, opts)) {
      candidate.setUTCMinutes(0, 0, 0);
      return candidate;
    }
  }
  return new Date(date.getTime() + 12 * 3_600_000);
}

// ---------------------------------------------------------------- Channel Daily Caps

export function getChannelDailyCap(channel: string): number {
  const key = `OUTREACH_DAILY_CAP_${channel.toUpperCase().replace(/[^A-Z0-9_]/g, "")}`;
  const raw = Number(process.env[key] || "");
  if (Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  return 100;
}

export async function checkChannelDailyCap(opts: {
  channel: string;
  now?: Date;
  sb?: SupabaseClient;
}): Promise<{ allowed: boolean; used: number; cap: number }> {
  const cap = getChannelDailyCap(opts.channel);
  const now = opts.now || new Date();
  const todayIso = `${formatDateInTimezone(now, ACCRA_DEFAULT_TZ)}T00:00:00.000Z`;
  const sb = opts.sb || supabaseAdmin();

  try {
    const { data, error } = await sb
      .from("messages")
      .select("id")
      .eq("channel", opts.channel)
      .eq("direction", "outbound")
      .in("status", ["queued", "dry_run", "sent", "delivered"])
      .gte("sent_at", todayIso)
      .limit(cap + 5);

    if (error || !Array.isArray(data)) {
      return { allowed: true, used: 0, cap };
    }
    const used = data.length;
    return { allowed: used < cap, used, cap };
  } catch {
    return { allowed: true, used: 0, cap };
  }
}

// ---------------------------------------------------------------- Spam-Score Check

const SPAM_PHRASES: Array<{ pattern: RegExp; weight: number; label: string }> = [
  { pattern: /\b100%\s*free\b/i, weight: 18, label: 'Spam phrase: "100% free"' },
  { pattern: /\bact\s+now\b/i, weight: 15, label: 'High-pressure phrase: "act now"' },
  { pattern: /\bguaranteed\s+(income|profit|returns?)\b/i, weight: 25, label: 'Unverified promise: "guaranteed returns/profit"' },
  { pattern: /\bwire\s+transfer\b/i, weight: 20, label: 'Spam trigger: "wire transfer"' },
  { pattern: /\bclick\s+here\s+(now|immediately)\b/i, weight: 15, label: 'Spam trigger: "click here immediately"' },
  { pattern: /\blimited\s+time\s+offer\b/i, weight: 12, label: 'Urgency phrase: "limited time offer"' },
  { pattern: /\bno\s+obligation\b/i, weight: 10, label: 'Promotional cliche: "no obligation"' },
  { pattern: /\burgen[ct]e?\b|\burgent\s+action\b/i, weight: 15, label: "Urgent bait phrasing" },
  { pattern: /\brisk[-\s]?free\b/i, weight: 12, label: 'Spam phrase: "risk-free"' },
];

/**
 * Deterministic pre-flight spam heuristic (0-100, lower is cleaner)
 * run on outreach drafts before reaching human approvers.
 */
export function scoreMessageSpam(
  subject: string | null | undefined,
  body: string
): { score: number; level: "low" | "medium" | "high"; warnings: string[] } {
  const warnings: string[] = [];
  let score = 0;
  const combined = `${subject || ""}\n${body || ""}`;

  for (const rule of SPAM_PHRASES) {
    if (rule.pattern.test(combined)) {
      score += rule.weight;
      warnings.push(rule.label);
    }
  }

  // Excessive exclamation marks
  if (/!{2,}/.test(combined) || (combined.match(/!/g) || []).length >= 4) {
    score += 12;
    warnings.push("Excessive exclamation marks");
  }

  // ALL CAPS shouting (words >= 4 chars excluding acronyms like FDA, GSA, CSR, B2B, B2C, SMS, GHS, USD)
  const allowedUpper = new Set(["FDA", "GSA", "CSR", "B2B", "B2C", "SMS", "GHS", "USD", "HORECA", "STOP", "UNSUBSCRIBE", "HALAL"]);
  const words = combined.match(/\b[A-Z]{4,}\b/g) || [];
  const shouting = words.filter((w) => !allowedUpper.has(w));
  if (shouting.length >= 2) {
    score += 15;
    warnings.push(`Excessive ALL-CAPS words (${shouting.slice(0, 3).join(", ")})`);
  }

  // Too many links
  const urls = combined.match(/https?:\/\/\S+/gi) || [];
  if (urls.length > 3) {
    score += 15;
    warnings.push(`Too many URLs (${urls.length}); keep outreach under 3 links`);
  }

  const clamped = Math.min(100, Math.max(0, score));
  const level = clamped >= 50 ? "high" : clamped >= 25 ? "medium" : "low";
  return { score: clamped, level, warnings };
}
