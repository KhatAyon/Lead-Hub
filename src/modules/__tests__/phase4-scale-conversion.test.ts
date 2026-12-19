import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runAnalystBot } from "../bots/analyst";
import {
  formatReportCsv,
  formatReportExcelHtml,
  formatReportPrintableHtml,
} from "../reports/service";
import {
  bookMeeting,
  createPaystackPaymentLink,
  handlePaystackChargeSuccess,
  prepareProposalForSigning,
  processMeetingReminders,
  signProposalByToken,
  verifyPaystackWebhookSignature,
} from "../conversion/service";
import {
  authenticateApiKey,
  createApiKey,
  listApiKeys,
  revokeApiKey,
  upsertWorkspace,
} from "../platform/service";
import {
  buildMultilingualPromptDirective,
  getLocalizedSnippets,
} from "../i18n/multilingual";

type Row = Record<string, unknown>;

function createPhase4MockDb() {
  const tables: Record<string, Row[]> = {
    leads: [],
    pipeline_stages: [
      { id: "st-new", slug: "new", name: "New" },
      { id: "st-meeting", slug: "meeting", name: "Meeting" },
    ],
    lead_activities: [],
    lead_tasks: [],
    notifications: [],
    audit_log: [],
    domain_events: [],
    messages: [],
    sequences: [],
    sequence_steps: [],
    sequence_enrollments: [],
    suppression_list: [],
    quotes: [],
    bots: [
      {
        id: "bot-analyst-1",
        slug: "analyst",
        name: "Analyst",
        model_tier: "sonnet",
        model: "claude-sonnet-5-5",
        system_prompt_ref: "weekly_analyst",
        spend_cap_usd: 10,
        status: "active",
      },
    ],
    bot_runs: [],
    ai_settings: [{ id: "default", global_monthly_spend_cap_usd: 50 }],
    prompt_templates: [],
    content_items: [],
    social_inbox_items: [],
    visitor_events: [],
    campaigns: [],
    workspaces: [],
    booking_links: [
      {
        id: "bl-1",
        slug: "wholesale-call",
        title: "30-Min Raw Honey Wholesale Call",
        host_email: "sales@thehoneypalaceafrica.com",
        duration_minutes: 30,
        calendar_provider: "google",
        active: true,
      },
    ],
    meetings: [],
    reports: [],
    api_keys: [],
    admin_users: [{ email: "admin@thehoneypalaceafrica.com", role: "admin", active: true }],
  };

  function makeBuilder(table: string) {
    let op: "select" | "insert" | "upsert" | "update" = "select";
    let payload: Row | Row[] | null = null;
    const predicates: Array<(r: Row) => boolean> = [];
    const orders: Array<{ col: string; ascending: boolean }> = [];
    let limitN: number | null = null;

    const execute = async () => {
      const rows = (tables[table] ||= []);
      const matches = (r: Row) => predicates.every((fn) => fn(r));

      if (op === "insert") {
        const items = Array.isArray(payload) ? payload : [payload!];
        const inserted: Row[] = [];
        for (const item of items) {
          const rec: Row = {
            id: (item.id as string) || `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, "0")}`,
            created_at: (item.created_at as string) || new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...item,
          };
          rows.push(rec);
          inserted.push({ ...rec });
        }
        return { data: Array.isArray(payload) ? inserted : inserted[0], error: null };
      }

      if (op === "upsert") {
        const items = Array.isArray(payload) ? payload : [payload!];
        const out: Row[] = [];
        for (const item of items) {
          const idx = rows.findIndex(
            (r) =>
              (item.id && r.id === item.id) ||
              (item.slug && r.slug === item.slug)
          );
          if (idx >= 0) {
            rows[idx] = { ...rows[idx], ...item, updated_at: new Date().toISOString() };
            out.push({ ...rows[idx] });
          } else {
            const rec: Row = {
              id: (item.id as string) || `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, "0")}`,
              created_at: new Date().toISOString(),
              ...item,
            };
            rows.push(rec);
            out.push({ ...rec });
          }
        }
        return { data: Array.isArray(payload) ? out : out[0], error: null };
      }

      if (op === "update") {
        const matched = rows.filter(matches);
        for (const r of matched) {
          Object.assign(r, payload, { updated_at: new Date().toISOString() });
        }
        return { data: matched.length ? { ...matched[0] } : null, error: null };
      }

      let matched = rows.filter(matches).map((r) => ({ ...r }));
      if (orders.length > 0) {
        matched.sort((a, b) => {
          for (const ord of orders) {
            const av = a[ord.col];
            const bv = b[ord.col];
            const cmp =
              typeof av === "number" && typeof bv === "number"
                ? av - bv
                : String(av ?? "").localeCompare(String(bv ?? ""));
            if (cmp !== 0) return ord.ascending ? cmp : -cmp;
          }
          return 0;
        });
      }
      if (limitN !== null) matched = matched.slice(0, limitN);
      return { data: matched, error: null };
    };

    const builder = {
      select() { return builder; },
      insert(data: Row | Row[]) { op = "insert"; payload = data; return builder; },
      upsert(data: Row | Row[]) { op = "upsert"; payload = data; return builder; },
      update(data: Row) { op = "update"; payload = data; return builder; },
      eq(col: string, val: unknown) { predicates.push((r) => r[col] === val); return builder; },
      in(col: string, vals: unknown[]) { predicates.push((r) => vals.includes(r[col])); return builder; },
      gte(col: string, val: unknown) { predicates.push((r) => String(r[col] ?? "") >= String(val)); return builder; },
      order(col: string, opts?: { ascending?: boolean }) {
        orders.push({ col, ascending: opts?.ascending !== false });
        return builder;
      },
      limit(n: number) { limitN = n; return builder; },
      async maybeSingle() {
        const res = await execute();
        return { data: Array.isArray(res.data) ? res.data[0] || null : res.data, error: res.error };
      },
      async single() {
        const res = await execute();
        return { data: Array.isArray(res.data) ? res.data[0] || null : res.data, error: res.error };
      },
      then(resolve: (v: unknown) => void, reject: (e: unknown) => void) {
        return execute().then(resolve, reject);
      },
    };
    return builder;
  }

  return {
    tables,
    client: { from(t: string) { return makeBuilder(t); } } as unknown as SupabaseClient,
  };
}

describe("Phase 4 Analyst Bot, Reconciled Weekly Report & Exports", () => {
  it("reconciles funnel, AI spend CPL/CAC, social/web metrics against raw tables and exports CSV/XLS/PDF (Section 5.12 AC)", async () => {
    const db = createPhase4MockDb();
    const now = new Date("2026-07-10T10:00:00Z");
    const periodStart = new Date("2026-07-03T00:00:00Z");

    db.tables.leads.push(
      { id: "l-1", created_at: "2026-07-05T10:00:00Z", stage: "won", source: "website_form", est_value_ghs: 1500, opted_out: false },
      { id: "l-2", created_at: "2026-07-06T10:00:00Z", stage: "meeting", source: "bot", est_value_ghs: 800, opted_out: false },
      { id: "l-3", created_at: "2026-07-07T10:00:00Z", stage: "contacted", source: "website_form", est_value_ghs: 45, opted_out: false }
    );
    db.tables.messages.push(
      { id: "m-1", created_at: "2026-07-05T11:00:00Z", direction: "outbound", status: "delivered" },
      { id: "m-2", created_at: "2026-07-06T12:00:00Z", direction: "inbound", status: "delivered", reply_classification: "interested" }
    );
    db.tables.bot_runs.push({
      id: "br-prev",
      bot_id: "bot-analyst-1",
      started_at: "2026-07-06T08:00:00Z",
      tokens_in: 500,
      tokens_out: 250,
      cost_usd: 0.3,
    });
    db.tables.content_items.push({ id: "c-1", status: "published", published_at: "2026-07-06T09:00:00Z" });
    db.tables.visitor_events.push(
      { id: "v-1", created_at: "2026-07-05T09:00:00Z", event_type: "page_view" },
      { id: "v-2", created_at: "2026-07-05T09:05:00Z", event_type: "lead_magnet_delivered" }
    );

    const res = await runAnalystBot({
      type: "weekly",
      periodStart,
      periodEnd: now,
      sb: db.client,
    });

    expect(res.ok).toBe(true);
    expect(res.report).toBeDefined();
    expect(res.report!.delivered_at).toBeTruthy();

    const data = res.report!.data;
    expect(data.funnel.leads).toBe(3);
    expect(data.funnel.wonDeals).toBe(1);
    expect(data.funnel.revenueGhs).toBe(1500);
    expect(data.funnel.meetings).toBe(1);
    expect(data.campaigns.outboundSent).toBe(1);
    expect(data.campaigns.inboundReplies).toBe(1);
    expect(data.costs.aiSpendUsd).toBe(0.3);
    expect(data.costs.cplUsd).toBe(0.1);
    expect(data.costs.cacUsd).toBe(0.3);
    expect(data.social.publishedPosts).toBe(1);
    expect(data.web.leadMagnetsDelivered).toBe(1);

    const csv = formatReportCsv(res.report!);
    const xls = formatReportExcelHtml(res.report!);
    const pdfHtml = formatReportPrintableHtml(res.report!);
    expect(csv).toContain("Revenue (GHS)");
    expect(xls).toContain("1500");
    expect(pdfHtml).toContain("Print / Save PDF");
  });
});

describe("Phase 4 Meetings, Sequence Cancel, Reminders, E-Sign & Paystack Conversion", () => {
  afterEach(() => {
    delete process.env.OUTREACH_DRY_RUN;
    delete process.env.EMAIL_DRY_RUN;
    delete process.env.PAYSTACK_DRY_RUN;
  });

  it("moves lead to meeting, cancels remaining sequences, builds handoff note & calendar links, and sends reminders (Section 5.11 AC)", async () => {
    process.env.OUTREACH_DRY_RUN = "true";
    process.env.EMAIL_DRY_RUN = "true";
    const db = createPhase4MockDb();

    db.tables.leads.push({
      id: "11111111-1111-4111-8111-111111111111",
      name: "Chef Kojo",
      company: "Accra Heritage Hotel",
      email: "kojo@heritagehotel.example.gh",
      phone: "233244000888",
      track: "horeca",
      stage: "contacted",
      score: 91,
      temperature: "hot",
      est_value_ghs: 3000,
      opted_out: false,
      marketing_consent: true,
      consent_status: "granted",
    });
    db.tables.sequence_enrollments.push({
      id: "enr-1",
      lead_id: "11111111-1111-4111-8111-111111111111",
      status: "active",
      next_run_at: "2026-07-12T10:00:00Z",
    });

    const start = new Date("2026-07-11T10:00:00Z");
    const booked = await bookMeeting({
      bookingSlug: "wholesale-call",
      leadId: "11111111-1111-4111-8111-111111111111",
      startsAt: start,
      calendarProvider: "google",
      sb: db.client,
    });

    expect(booked.stage).toBe("meeting");
    expect(booked.haltedSequences).toBe(1);
    expect(booked.handoffNotes).toContain("Accra Heritage Hotel");
    expect(booked.calendarUrl).toContain("calendar.google.com");
    expect(booked.ics).toContain("BEGIN:VCALENDAR");
    expect(db.tables.leads[0].stage).toBe("meeting");
    expect(db.tables.sequence_enrollments[0].status).toBe("stopped");

    // 12 hours before call -> 24h reminder triggers
    const rem = await processMeetingReminders({
      now: new Date("2026-07-10T22:00:00Z"),
      dryRun: true,
      sb: db.client,
    });
    expect(rem.sent24h).toBe(1);
  });

  it("handles e-signature and Paystack/MoMo payment link confirmation to move lead to won", async () => {
    process.env.PAYSTACK_DRY_RUN = "true";
    const db = createPhase4MockDb();

    db.tables.leads.push({
      id: "22222222-2222-4222-8222-222222222222",
      name: "Abigail Osei",
      email: "abigail@bakery.example.gh",
      stage: "quoted",
      opted_out: false,
    });
    db.tables.quotes.push({
      id: "q-1",
      lead_id: "22222222-2222-4222-8222-222222222222",
      quote_number: "HP-PF-20260710-AA11",
      total_pesewas: 150000,
      esign_status: "pending",
      paystack_status: "unpaid",
    });

    const esign = await prepareProposalForSigning({
      quoteId: "q-1",
      actorEmail: "admin@thehoneypalaceafrica.com",
      sb: db.client,
    });
    expect(esign.ok).toBe(true);
    if (!esign.ok) return;

    const pay = await createPaystackPaymentLink({
      quoteId: "q-1",
      paymentMethod: "mobile_money",
      momoNetwork: "MTN",
      dryRun: true,
      sb: db.client,
    });
    expect(pay.ok).toBe(true);
    if (!pay.ok) return;

    const signed = await signProposalByToken({
      token: esign.esignToken,
      signerName: "Abigail Osei",
      signerEmail: "abigail@bakery.example.gh",
      sb: db.client,
    });
    expect(signed.ok).toBe(true);
    expect(db.tables.quotes[0].esign_status).toBe("signed");

    const webhookBody = JSON.stringify({ event: "charge.success", data: { reference: pay.reference } });
    const sig = createHmac("sha512", "test-paystack-secret").update(webhookBody).digest("hex");
    expect(verifyPaystackWebhookSignature(webhookBody, sig, "test-paystack-secret")).toBe(true);

    const paid = await handlePaystackChargeSuccess({
      reference: pay.reference,
      amountPesewas: 150000,
      channel: "mobile_money",
      sb: db.client,
    });
    expect(paid.ok).toBe(true);
    expect(db.tables.quotes[0].paystack_status).toBe("paid");
    expect(db.tables.leads[0].stage).toBe("won");
  });
});

describe("Phase 4 API Key Vault, White-Label Workspaces & Multilingual", () => {
  it("stores only SHA-256 hashed API keys, enforces scopes/revocation, and supports white-label locales", async () => {
    const db = createPhase4MockDb();

    const ws = await upsertWorkspace(
      {
        slug: "kumasi-hub",
        name: "Honey Palace Kumasi",
        brandName: "The Honey Palace Ashanti",
        defaultLocale: "tw",
      },
      "admin@thehoneypalaceafrica.com",
      db.client
    );
    expect(ws.default_locale).toBe("tw");

    expect(getLocalizedSnippets("tw").greeting).toContain("Akwaaba");
    expect(getLocalizedSnippets("pcm").greeting).toContain("Charlie");
    expect(getLocalizedSnippets("fr").greeting).toContain("Bonjour");
    expect(buildMultilingualPromptDirective("tw")).toContain("Twi");

    // Create scoped API key -> rawKey returned ONCE
    const { meta, rawKey } = await createApiKey({
      name: "ERP Consumer",
      scopes: ["leads:read", "reports:read"],
      actorEmail: "admin@thehoneypalaceafrica.com",
      sb: db.client,
    });
    expect(rawKey.startsWith("hp_live_")).toBe(true);
    expect(db.tables.api_keys[0].key_hash).not.toBe(rawKey);

    // listApiKeys never returns raw key or hash
    const listed = await listApiKeys(db.client);
    expect(listed).toHaveLength(1);
    expect((listed[0] as unknown as Record<string, unknown>).key_hash).toBeUndefined();

    // Valid scoped request passes; missing write scope returns 403
    const okReq = new Request("https://example.com/api/v1/leads", {
      headers: { Authorization: `Bearer ${rawKey}` },
    });
    const authOk = await authenticateApiKey(okReq, "leads:read", db.client);
    expect(authOk.ok).toBe(true);

    const authForbidden = await authenticateApiKey(okReq, "leads:write", db.client);
    expect(authForbidden.ok).toBe(false);
    if (!authForbidden.ok) expect(authForbidden.status).toBe(403);

    // Revoking immediately invalidates the key (401)
    await revokeApiKey(meta.id, "admin@thehoneypalaceafrica.com", db.client);
    const authRevoked = await authenticateApiKey(okReq, "leads:read", db.client);
    expect(authRevoked.ok).toBe(false);
    if (!authRevoked.ok) expect(authRevoked.status).toBe(401);
  });
});
