import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDraft, approveDraft } from "../approvals/service";
import { setClaudeTestOverrides } from "../ai/claude";
import { runOutreachDrafterBot } from "../bots/outreach-drafter";
import {
  dispatchApprovedDraft,
  getMessagingAdapter,
  linkedinAdapter,
  telegramAdapter,
} from "../messaging/adapter";
import {
  computeEffectiveDailyCap,
  computeMailboxHealth,
  isMainCompanyDomain,
  isWithinSendWindow,
  nextAllowedSendTime,
  recordMailboxEvent,
  scoreMessageSpam,
  selectNextMailbox,
  validateOutreachSenderEmail,
} from "../outreach/deliverability";
import {
  classifyReplyDeterministic,
  correctReplyClassification,
  processInboundReply,
} from "../outreach/replies";
import { getOutreachReport } from "../outreach/reporting";
import { enrollLeadInTrackSequence, processDueSequences } from "../../lib/sequences";

type Row = Record<string, unknown>;

function createPhase2MockDb() {
  const tables: Record<string, Row[]> = {
    leads: [],
    contacts: [],
    companies: [],
    pipeline_stages: [
      { id: "st-new", slug: "new", name: "New", sort_order: 10 },
      { id: "st-replied", slug: "replied", name: "Replied", sort_order: 30 },
    ],
    lead_scores: [],
    lead_activities: [],
    lead_tasks: [],
    notifications: [],
    audit_log: [],
    domain_events: [],
    messages: [],
    sequences: [],
    sequence_steps: [],
    sequence_enrollments: [],
    message_templates: [],
    suppression_list: [],
    consent_records: [],
    knowledge_base: [
      {
        id: "kb-never",
        entry_key: "never_say_rules",
        type: "never_say",
        title: "Never Say",
        body: "NEVER make medical or disease-cure claims (no curing diabetes, cancer, HIV, ulcers).\nNEVER invent discounts outside WELCOME10, PURE10, EXPO15.",
        version: 1,
        approved: true,
      },
    ],
    prompt_templates: [],
    ai_settings: [{ id: "default", global_monthly_spend_cap_usd: 50 }],
    bots: [
      {
        id: "bot-outreach-1",
        slug: "outreach_drafter",
        name: "Outreach Drafter",
        model_tier: "sonnet",
        model: "claude-sonnet-5-5",
        system_prompt_ref: "outreach_drafter",
        spend_cap_usd: 15,
        status: "active",
      },
    ],
    bot_runs: [],
    drafts: [],
    outreach_mailboxes: [],
    admin_users: [{ email: "admin@thehoneypalaceafrica.com", role: "admin", active: true }],
  };

  function matchLike(actual: unknown, pattern: string): boolean {
    const hay = String(actual ?? "").toLowerCase();
    const needle = pattern.replace(/^%|%$/g, "").toLowerCase();
    return hay === needle || hay.includes(needle);
  }

  function makeBuilder(table: string) {
    let op: "select" | "insert" | "upsert" | "update" = "select";
    let payload: Row | Row[] | null = null;
    const predicates: Array<(r: Row) => boolean> = [];
    const orders: Array<{ col: string; ascending: boolean; nullsFirst?: boolean }> = [];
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
          const idx = rows.findIndex((r) => (item.id && r.id === item.id) || (item.email && r.email === item.email));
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
            if (av == null && bv == null) continue;
            if (av == null) return ord.nullsFirst ? -1 : 1;
            if (bv == null) return ord.nullsFirst ? 1 : -1;
            const cmp =
              typeof av === "number" && typeof bv === "number"
                ? av - bv
                : String(av).localeCompare(String(bv));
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
      neq(col: string, val: unknown) { predicates.push((r) => r[col] !== val); return builder; },
      ilike(col: string, pat: string) { predicates.push((r) => matchLike(r[col], pat)); return builder; },
      is(col: string, val: unknown) { predicates.push((r) => (val === null ? r[col] == null : r[col] === val)); return builder; },
      in(col: string, vals: unknown[]) { predicates.push((r) => vals.includes(r[col])); return builder; },
      gt(col: string, val: unknown) { predicates.push((r) => String(r[col] ?? "") > String(val)); return builder; },
      gte(col: string, val: unknown) { predicates.push((r) => String(r[col] ?? "") >= String(val)); return builder; },
      lte(col: string, val: unknown) { predicates.push((r) => String(r[col] ?? "") <= String(val)); return builder; },
      not(col: string, operator: string, val: unknown) {
        if (operator === "is" && val === null) predicates.push((r) => r[col] != null);
        else if (operator === "in" && typeof val === "string") {
          const list = val.replace(/^\(|\)$/g, "").split(",").map((s) => s.trim());
          predicates.push((r) => !list.includes(String(r[col] ?? "")));
        }
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean; nullsFirst?: boolean }) {
        orders.push({ col, ascending: opts?.ascending !== false, nullsFirst: opts?.nullsFirst });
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
    client: {
      from(t: string) { return makeBuilder(t); },
    } as unknown as SupabaseClient,
  };
}

describe("Phase 2 Outreach Engine — Deliverability, Warm-up & Domain Guardrails", () => {
  afterEach(() => {
    delete process.env.OUTREACH_DRY_RUN;
    delete process.env.OUTREACH_DAILY_CAP_EMAIL;
    setClaudeTestOverrides(null);
  });

  it("blocks main company apex domain while allowing dedicated outreach subdomain", () => {
    expect(isMainCompanyDomain("hello@thehoneypalaceafrica.com")).toBe(true);
    expect(isMainCompanyDomain("sales@outreach.thehoneypalaceafrica.com")).toBe(false);

    const bad = validateOutreachSenderEmail("purchases@thehoneypalaceafrica.com");
    expect(bad.ok).toBe(false);

    const good = validateOutreachSenderEmail("desk1@outreach.thehoneypalaceafrica.com");
    expect(good.ok).toBe(true);
    if (good.ok) expect(good.domain).toBe("outreach.thehoneypalaceafrica.com");
  });

  it("computes warm-up daily caps, rotates mailboxes, enforces daily cap, and auto-pauses unhealthy mailboxes", async () => {
    const db = createPhase2MockDb();
    const now = new Date("2026-06-01T10:00:00Z");

    expect(
      computeEffectiveDailyCap(
        {
          status: "warming",
          warmup_enabled: true,
          warmup_started_at: "2026-05-29T00:00:00Z", // day 4
          warmup_day: 1,
          warmup_daily_start: 10,
          warmup_daily_increment: 5,
          daily_cap: 50,
        },
        now
      )
    ).toBe(25);

    db.tables.outreach_mailboxes.push(
      {
        id: "mb-1",
        email: "desk1@outreach.thehoneypalaceafrica.com",
        display_name: "Desk 1",
        domain: "outreach.thehoneypalaceafrica.com",
        provider: "resend",
        status: "warming",
        warmup_enabled: true,
        warmup_started_at: now.toISOString(),
        warmup_day: 1,
        warmup_daily_start: 2,
        warmup_daily_increment: 2,
        daily_cap: 20,
        sent_today: 2, // reached today's warmup cap of 2
        sent_today_date: "2026-06-01",
        total_sent: 12,
        total_bounced: 0,
        total_complained: 0,
        last_used_at: "2026-06-01T08:00:00Z",
      },
      {
        id: "mb-2",
        email: "desk2@outreach.thehoneypalaceafrica.com",
        display_name: "Desk 2",
        domain: "outreach.thehoneypalaceafrica.com",
        provider: "resend",
        status: "active",
        warmup_enabled: false,
        warmup_started_at: now.toISOString(),
        warmup_day: 10,
        warmup_daily_start: 10,
        warmup_daily_increment: 5,
        daily_cap: 30,
        sent_today: 1,
        sent_today_date: "2026-06-01",
        total_sent: 10,
        total_bounced: 0,
        total_complained: 0,
        last_used_at: "2026-06-01T07:00:00Z",
      }
    );

    const sel = await selectNextMailbox({ now, sb: db.client });
    expect(sel.ok).toBe(true);
    if (sel.ok) expect(sel.mailbox.id).toBe("mb-2");

    // Simulate excessive bounce pushing mb-2 > 8% bounce rate -> auto-pauses
    await recordMailboxEvent("mb-2", "bounce", db.client);
    const updatedMb2 = db.tables.outreach_mailboxes.find((m) => m.id === "mb-2")!;
    expect(updatedMb2.status).toBe("paused");
    expect(computeMailboxHealth(updatedMb2 as never).shouldAutoPause).toBe(true);
  });

  it("checks recipient send windows (07:00-20:00) and spam heuristics cleanly", () => {
    const nightAccra = new Date("2026-06-01T22:30:00Z"); // 22:30 UTC == 22:30 Africa/Accra
    expect(isWithinSendWindow(nightAccra, { timezone: "Africa/Accra" })).toBe(false);
    const shifted = nextAllowedSendTime(nightAccra, { timezone: "Africa/Accra" });
    expect(isWithinSendWindow(shifted, { timezone: "Africa/Accra" })).toBe(true);

    const spammy = scoreMessageSpam("ACT NOW!!", "100% FREE GUARANTEED RETURNS CLICK HERE IMMEDIATELY!!!");
    expect(spammy.score).toBeGreaterThanOrEqual(50);
    expect(spammy.level).toBe("high");
    expect(spammy.warnings.length).toBeGreaterThan(2);

    const clean = scoreMessageSpam("Raw Honey Rate Card", "Hello Chef Ama, our 25L raw honey is GHS 1,500.");
    expect(clean.level).toBe("low");
  });
});

describe("Phase 2 Code-Level Approval Gate & Multi-Channel Adapters", () => {
  it("refuses unapproved or rejected drafts at code level, defers outside send window, and dispatches once approved", async () => {
    process.env.OUTREACH_DRY_RUN = "true";
    const db = createPhase2MockDb();
    db.tables.leads.push({
      id: "11111111-1111-4111-8111-111111111111",
      name: "Chef Yaw Mensah",
      company: "Osu Grill House",
      email: "chef@osugrill.example.gh",
      phone: "233244000111",
      stage: "new",
      opted_out: false,
      marketing_consent: true,
      consent_status: "granted",
      timezone: "Africa/Accra",
    });
    db.tables.outreach_mailboxes.push({
      id: "mb-outreach-1",
      email: "sales@outreach.thehoneypalaceafrica.com",
      display_name: "Honey Palace Outreach",
      domain: "outreach.thehoneypalaceafrica.com",
      status: "active",
      warmup_enabled: false,
      daily_cap: 50,
      sent_today: 0,
      sent_today_date: "2026-06-01",
      total_sent: 0,
      total_bounced: 0,
      total_complained: 0,
    });

    const draft = await createDraft({
      entityType: "outreach",
      leadId: "11111111-1111-4111-8111-111111111111",
      channel: "email",
      recipientAddress: "chef@osugrill.example.gh",
      subject: "Raw Honey Wholesale Rate Card",
      body: "Hello Chef Yaw, 25L pure raw honey is GHS 1,500 (promo GHS 1,380). Unsubscribe link included.",
      createdBy: "outreach_drafter",
      notifyExternal: false,
      sb: db.client,
    });

    // 1. Must block before approval
    const blockedBefore = await dispatchApprovedDraft({
      draftId: draft.id,
      now: new Date("2026-06-01T11:00:00Z"),
      sb: db.client,
    });
    expect(blockedBefore.ok).toBe(false);
    if (!blockedBefore.ok) expect(blockedBefore.code).toBe("approval_required");
    expect(db.tables.messages).toHaveLength(0);

    // 2. Approve draft with human reviewer
    const app = await approveDraft({
      draftId: draft.id,
      reviewerEmail: "admin@thehoneypalaceafrica.com",
      sb: db.client,
    });
    expect(app.ok).toBe(true);

    // 3. Outside send window -> defers instead of sending at night
    const deferred = await dispatchApprovedDraft({
      draftId: draft.id,
      now: new Date("2026-06-01T22:00:00Z"),
      sb: db.client,
    });
    expect(deferred.ok).toBe(false);
    if (!deferred.ok) expect(deferred.deferred).toBe(true);
    expect(db.tables.messages).toHaveLength(0);

    // 4. Inside send window -> sends cleanly & logs approver on message
    const sent = await dispatchApprovedDraft({
      draftId: draft.id,
      dryRun: true,
      now: new Date("2026-06-01T11:00:00Z"),
      sb: db.client,
    });
    expect(sent.ok).toBe(true);
    expect(db.tables.messages).toHaveLength(1);
    expect(db.tables.messages[0].approved_by).toBe("admin@thehoneypalaceafrica.com");
    expect(db.tables.messages[0].draft_id).toBe(draft.id);
    expect(db.tables.messages[0].mailbox_id).toBe("mb-outreach-1");
    expect(db.tables.drafts[0].status).toBe("sent");
    expect(db.tables.audit_log.some((a) => a.action === "draft_sent")).toBe(true);
  });

  it("supports Telegram receive/send and LinkedIn export task creation", async () => {
    const db = createPhase2MockDb();
    const msgs = await telegramAdapter.receive({
      message: {
        message_id: 991,
        date: 1780300000,
        text: "Hello, interested in bulk 25L pricing",
        chat: { id: 88776655, first_name: "Kojo", last_name: "Bediako" },
      },
    });
    expect(msgs).toHaveLength(1);
    expect(msgs[0].telegramChatId).toBe("88776655");

    db.tables.leads.push({
      id: "22222222-2222-4222-8222-222222222222",
      name: "Kojo Bediako",
      stage: "new",
      opted_out: false,
      consent_status: "granted",
      marketing_consent: true,
    });

    const ln = await getMessagingAdapter("linkedin")!.send(
      {
        draftId: "d-ln-1",
        leadId: "22222222-2222-4222-8222-222222222222",
        channel: "linkedin",
        recipientAddress: "https://linkedin.com/in/kojo",
        subject: null,
        body: "Hello Kojo, pure raw Ghanaian honey rate card ready.",
        purpose: "transactional",
        reviewerId: "admin@thehoneypalaceafrica.com",
        reviewedAt: new Date().toISOString(),
      },
      { sb: db.client }
    );
    expect(ln.ok).toBe(true);
    expect(db.tables.lead_tasks).toHaveLength(1);
    expect(linkedinAdapter.verify_recipient("https://linkedin.com/in/kojo").valid).toBe(true);
  });
});

describe("Phase 2 Sequences Approval Gate, Reply Classification & Reporting", () => {
  it("pauses sequences behind human approval, executes on approval, halts on reply, suppresses on unsubscribe correction, and reconciles report", async () => {
    process.env.OUTREACH_DRY_RUN = "true";
    const db = createPhase2MockDb();
    db.tables.outreach_mailboxes.push({
      id: "mb-seq-1",
      email: "sales@outreach.thehoneypalaceafrica.com",
      display_name: "Honey Palace Outreach",
      domain: "outreach.thehoneypalaceafrica.com",
      status: "active",
      warmup_enabled: false,
      daily_cap: 50,
      sent_today: 0,
      sent_today_date: "2026-06-01",
      total_sent: 0,
      total_bounced: 0,
      total_complained: 0,
    });

    db.tables.sequences.push({
      id: "seq-horeca-1",
      slug: "horeca_nurture",
      name: "Track 2: HoReCa Nurture",
      track: "horeca",
      active: true,
      require_approval: true,
    });
    db.tables.sequence_steps.push(
      {
        id: "step-0",
        sequence_id: "seq-horeca-1",
        step_order: 0,
        day_offset: 0,
        channel: "email",
        purpose: "transactional",
        subject: "HoReCa Bulk Rate Card",
        template_body: "Hello {{name}}, 25L raw honey is GHS 1,500.",
      },
      {
        id: "step-1",
        sequence_id: "seq-horeca-1",
        step_order: 1,
        day_offset: 3,
        channel: "sms",
        purpose: "transactional",
        template_body: "Checking in on your sample kit.",
      }
    );

    db.tables.leads.push({
      id: "33333333-3333-4333-8333-333333333333",
      name: "Abena Serwaa",
      company: "Cantonments Bakehouse",
      email: "abena@bakehouse.example.gh",
      phone: "233244000333",
      track: "horeca",
      stage: "new",
      score: 85,
      opted_out: false,
      marketing_consent: true,
      consent_status: "granted",
      timezone: "Africa/Accra",
    });

    const t0 = new Date("2026-06-01T10:00:00Z");
    const enrolled = await enrollLeadInTrackSequence("33333333-3333-4333-8333-333333333333", "horeca", {
      now: t0,
      sb: db.client,
    });
    expect(enrolled.enrolled).toBe(true);

    // Run 1: require_approval = true -> creates pending draft ONLY, zero outbound messages
    const run1 = await processDueSequences({ now: t0, dryRun: true, sb: db.client });
    expect(run1.draftsCreated).toBe(1);
    expect(run1.sent).toBe(0);
    expect(db.tables.messages).toHaveLength(0);
    expect(db.tables.drafts).toHaveLength(1);

    // Run 2 while still pending -> does not duplicate draft
    const run2 = await processDueSequences({ now: t0, dryRun: true, sb: db.client });
    expect(run2.awaitingApproval).toBe(1);
    expect(db.tables.drafts).toHaveLength(1);

    // Human approves the step draft
    await approveDraft({
      draftId: String(db.tables.drafts[0].id),
      reviewerEmail: "admin@thehoneypalaceafrica.com",
      sb: db.client,
    });

    // Run 3 -> dispatches approved step & advances enrollment to step 1
    const run3 = await processDueSequences({ now: t0, dryRun: true, sb: db.client });
    expect(run3.sent).toBe(1);
    expect(db.tables.messages).toHaveLength(1);
    expect(db.tables.sequence_enrollments[0].step).toBe(1);

    // Simulate inbound reply ("Yes please, send bulk pricing & quote") -> halts sequence, moves stage='replied', queues suggested reply
    expect(classifyReplyDeterministic("Yes please, send bulk pricing & quote").classification).toBe("interested");
    const inboundRes = await processInboundReply({
      leadId: "33333333-3333-4333-8333-333333333333",
      channel: "email",
      senderAddress: "abena@bakehouse.example.gh",
      body: "Yes please, send us your bulk pricing and 25L quote!",
      sb: db.client,
    });
    expect(inboundRes.classification).toBe("interested");
    expect(inboundRes.haltedSequences).toBe(1);
    expect(inboundRes.suggestedDraftId).toBeTruthy();
    expect(db.tables.leads[0].stage).toBe("replied");
    expect(db.tables.sequence_enrollments[0].status).toBe("stopped");

    // Correct reply classification to unsubscribe -> adds to suppression_list immediately
    const corr = await correctReplyClassification({
      messageId: inboundRes.messageId!,
      classification: "unsubscribe",
      actorEmail: "admin@thehoneypalaceafrica.com",
      sb: db.client,
    });
    expect(corr.ok).toBe(true);
    expect(db.tables.leads[0].opted_out).toBe(true);
    expect(db.tables.suppression_list.length).toBeGreaterThan(0);

    // Reconcile Outreach Report numbers
    const report = await getOutreachReport({ days: 30, sb: db.client });
    expect(report.totals.sent).toBe(1);
    expect(report.totals.inboundReplies).toBe(1);
    expect(report.replyClassifications.unsubscribe).toBe(1);
  });

  it("Outreach Drafter creates personalized pending drafts (respecting pause & spend caps) without sending", async () => {
    const db = createPhase2MockDb();
    db.tables.leads.push({
      id: "44444444-4444-4444-8444-444444444444",
      name: "Nana Kwame",
      company: "Tema Smoothie Bar",
      email: "nana@temasmoothie.example.gh",
      phone: "233244000444",
      track: "horeca",
      stage: "new",
      score: 90,
      opted_out: false,
      marketing_consent: true,
      consent_status: "granted",
    });

    const res = await runOutreachDrafterBot({
      goal: "Pitch 25L raw honey jerrycans",
      maxLeads: 3,
      sb: db.client,
    });
    expect(res.ok).toBe(true);
    expect(res.status).toBe("succeeded");
    expect(res.draftsCreated).toBe(1);
    expect(db.tables.messages).toHaveLength(0);
    expect(db.tables.drafts[0].status).toBe("pending");

    // Pause bot -> skipped cleanly
    db.tables.bots[0].status = "paused";
    const pausedRes = await runOutreachDrafterBot({ sb: db.client });
    expect(pausedRes.status).toBe("paused_skipped");

    // Active bot with exhausted cap -> cap_blocked
    db.tables.bots[0].status = "active";
    db.tables.bots[0].spend_cap_usd = 5;
    db.tables.bot_runs.push({
      bot_id: "bot-outreach-1",
      started_at: new Date().toISOString(),
      cost_usd: 5.5,
    });
    const capRes = await runOutreachDrafterBot({ sb: db.client });
    expect(capRes.ok).toBe(false);
    expect(capRes.status).toBe("cap_blocked");
  });
});
