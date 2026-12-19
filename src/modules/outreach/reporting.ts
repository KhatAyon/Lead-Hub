import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "../../lib/supabase/admin";
import { computeEffectiveDailyCap, computeMailboxHealth, type OutreachMailboxRecord } from "./deliverability";
import { REPLY_CLASSIFICATIONS, type ReplyClassification } from "./replies";

export type OutreachChannelMetric = {
  channel: string;
  sent: number;
  delivered: number;
  dryRun: number;
  failed: number;
  replies: number;
};

export type OutreachReport = {
  periodDays: number;
  sinceIso: string;
  totals: {
    sent: number;
    delivered: number;
    dryRun: number;
    failed: number;
    bouncedOrRejected: number;
    inboundReplies: number;
    deliveryRatePct: number;
    bounceRatePct: number;
    replyRatePct: number;
  };
  byChannel: OutreachChannelMetric[];
  replyClassifications: Record<ReplyClassification, number>;
  approvals: {
    pending: number;
    approved: number;
    edited: number;
    rejected: number;
    scheduled: number;
    sent: number;
  };
  sequences: {
    active: number;
    paused: number;
    stopped: number;
    completed: number;
  };
  mailboxes: Array<
    OutreachMailboxRecord & {
      effectiveCap: number;
      healthStatus: "healthy" | "warning" | "critical";
    }
  >;
};

/**
 * Reconciles Phase 2 outreach reporting metrics directly from raw `messages`,
 * `drafts`, `sequence_enrollments`, and `outreach_mailboxes` tables.
 */
export async function getOutreachReport(opts: {
  days?: number;
  sb?: SupabaseClient;
} = {}): Promise<OutreachReport> {
  const days = Math.max(1, Math.min(365, opts.days || 30));
  const since = new Date(Date.now() - days * 86_400_000);
  const sinceIso = since.toISOString();
  const sb = opts.sb || supabaseAdmin();

  const [msgsRes, draftsRes, enrollRes, mbRes] = await Promise.all([
    sb
      .from("messages")
      .select("id,channel,direction,status,reply_classification,created_at")
      .gte("created_at", sinceIso)
      .limit(5000),
    sb.from("drafts").select("id,status").gte("created_at", sinceIso).limit(2000),
    sb.from("sequence_enrollments").select("id,status").limit(2000),
    sb.from("outreach_mailboxes").select("*").order("created_at", { ascending: true }),
  ]);

  const messages = Array.isArray(msgsRes.data) ? msgsRes.data : [];
  const drafts = Array.isArray(draftsRes.data) ? draftsRes.data : [];
  const enrollments = Array.isArray(enrollRes.data) ? enrollRes.data : [];
  const rawMailboxes = Array.isArray(mbRes.data) ? (mbRes.data as OutreachMailboxRecord[]) : [];

  const totals = {
    sent: 0,
    delivered: 0,
    dryRun: 0,
    failed: 0,
    bouncedOrRejected: 0,
    inboundReplies: 0,
    deliveryRatePct: 0,
    bounceRatePct: 0,
    replyRatePct: 0,
  };

  const channelMap = new Map<string, OutreachChannelMetric>();
  const ensureChan = (ch: string): OutreachChannelMetric => {
    const key = (ch || "other").toLowerCase();
    let row = channelMap.get(key);
    if (!row) {
      row = { channel: key, sent: 0, delivered: 0, dryRun: 0, failed: 0, replies: 0 };
      channelMap.set(key, row);
    }
    return row;
  };

  const replyClassifications: Record<ReplyClassification, number> = {
    interested: 0,
    not_now: 0,
    wrong_person: 0,
    unsubscribe: 0,
    out_of_office: 0,
    other: 0,
  };

  for (const m of messages) {
    const dir = String(m.direction || "outbound");
    const ch = String(m.channel || "email").toLowerCase();
    const status = String(m.status || "");
    const c = ensureChan(ch);

    if (dir === "inbound") {
      totals.inboundReplies++;
      c.replies++;
      const cls = String(m.reply_classification || "other") as ReplyClassification;
      if ((REPLY_CLASSIFICATIONS as readonly string[]).includes(cls)) {
        replyClassifications[cls]++;
      } else {
        replyClassifications.other++;
      }
      continue;
    }

    if (status === "delivered") {
      totals.sent++;
      totals.delivered++;
      c.sent++;
      c.delivered++;
    } else if (status === "sent") {
      totals.sent++;
      c.sent++;
    } else if (status === "dry_run") {
      totals.sent++;
      totals.dryRun++;
      c.sent++;
      c.dryRun++;
    } else if (status === "rejected" || status === "failed") {
      totals.failed++;
      totals.bouncedOrRejected++;
      c.failed++;
    }
  }

  const attempted = totals.sent + totals.failed;
  totals.deliveryRatePct =
    totals.sent > 0 ? Math.round(((totals.delivered + totals.dryRun) / totals.sent) * 1000) / 10 : 0;
  totals.bounceRatePct =
    attempted > 0 ? Math.round((totals.bouncedOrRejected / attempted) * 1000) / 10 : 0;
  totals.replyRatePct =
    totals.sent > 0 ? Math.round((totals.inboundReplies / totals.sent) * 1000) / 10 : 0;

  const approvals = {
    pending: 0,
    approved: 0,
    edited: 0,
    rejected: 0,
    scheduled: 0,
    sent: 0,
  };
  for (const d of drafts) {
    const s = String(d.status || "");
    if (s in approvals) {
      approvals[s as keyof typeof approvals]++;
    }
  }

  const sequences = { active: 0, paused: 0, stopped: 0, completed: 0 };
  for (const e of enrollments) {
    const s = String(e.status || "");
    if (s in sequences) {
      sequences[s as keyof typeof sequences]++;
    }
  }

  const mailboxes = rawMailboxes.map((mb) => ({
    ...mb,
    effectiveCap: computeEffectiveDailyCap(mb),
    healthStatus: computeMailboxHealth(mb).status,
  }));

  return {
    periodDays: days,
    sinceIso,
    totals,
    byChannel: Array.from(channelMap.values()).sort((a, b) => b.sent - a.sent),
    replyClassifications,
    approvals,
    sequences,
    mailboxes,
  };
}
