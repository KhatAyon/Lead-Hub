import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { approveDraft } from "../approvals/service";
import { runContentWriterBot } from "../bots/content-writer";
import {
  generateGraphicCardSpec,
  ingestSocialInboxItem,
  publishApprovedContentItem,
  repurposeUpdateToPlatforms,
} from "../content/service";
import {
  evaluateCampaignAbWinner,
  executeApprovedCampaign,
  handleBehaviourTrigger,
  renderEmailBlocks,
  upsertCampaignWithApprovalDraft,
} from "../campaigns/service";
import {
  generateSeoKeywordSuggestions,
  recordVisitorEvent,
  submitLandingPageForm,
  upsertLandingPage,
} from "../landing/service";
import {
  executeWorkflow,
  retryDueWorkflowRuns,
  setWorkflowStatus,
  upsertWorkflow,
} from "../workflows/engine";
import { setGeminiTestOverrides } from "../../lib/gemini";

type Row = Record<string, unknown>;

function createPhase3MockDb() {
  const tables: Record<string, Row[]> = {
    leads: [],
    contacts: [],
    companies: [],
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
        id: "bot-content-1",
        slug: "content_writer",
        name: "Content Writer",
        model_tier: "sonnet",
        model: "claude-sonnet-5-5",
        system_prompt_ref: "content_writer",
        spend_cap_usd: 10,
        status: "active",
      },
    ],
    bot_runs: [],
    drafts: [],
    outreach_mailboxes: [
      {
        id: "mb-1",
        email: "news@outreach.thehoneypalaceafrica.com",
        display_name: "Honey Palace Newsletter",
        domain: "outreach.thehoneypalaceafrica.com",
        status: "active",
        warmup_enabled: false,
        daily_cap: 100,
        sent_today: 0,
        sent_today_date: new Date().toISOString().slice(0, 10),
        total_sent: 0,
        total_bounced: 0,
        total_complained: 0,
      },
    ],
    content_items: [],
    social_inbox_items: [],
    segments: [],
    campaigns: [],
    landing_pages: [],
    visitor_events: [],
    workflows: [],
    workflow_versions: [],
    workflow_runs: [],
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
              (item.slug && r.slug === item.slug) ||
              (item.email && r.email === item.email)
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
      neq(col: string, val: unknown) { predicates.push((r) => r[col] !== val); return builder; },
      ilike(col: string, pat: string) { predicates.push((r) => matchLike(r[col], pat)); return builder; },
      is(col: string, val: unknown) { predicates.push((r) => (val === null ? r[col] == null : r[col] === val)); return builder; },
      in(col: string, vals: unknown[]) { predicates.push((r) => vals.includes(r[col])); return builder; },
      lte(col: string, val: unknown) { predicates.push((r) => String(r[col] ?? "") <= String(val)); return builder; },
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

describe("Phase 3 Content Marketing, Repurposing, Publish Guard & Social Inbox", () => {
  afterEach(() => {
    delete process.env.SOCIAL_PUBLISH_DRY_RUN;
    delete process.env.OUTREACH_DRY_RUN;
    setGeminiTestOverrides(null);
  });

  it("blocks publishing unapproved posts at code level and unlocks after human approval (Section 5.4 AC)", async () => {
    process.env.SOCIAL_PUBLISH_DRY_RUN = "true";
    const db = createPhase3MockDb();

    const spec = generateGraphicCardSpec({
      title: "Pure Ghanaian Honey",
      highlight: "Ghana FDA, GSA & Halal Certified",
      platform: "instagram",
    });
    expect(spec.svgPreview).toContain("<svg");

    const rep = await repurposeUpdateToPlatforms({
      title: "New Accra Harvest Batch",
      updateText: "100% pure raw Ghanaian honey ready in 1L bottles (GHS 80) and 25L jerrycans (GHS 1,500).",
      platforms: ["linkedin", "x", "newsletter"],
      actorEmail: "admin@thehoneypalaceafrica.com",
      sb: db.client,
    });
    expect(rep.items).toHaveLength(3);
    expect(db.tables.drafts).toHaveLength(3);
    expect(db.tables.content_items.every((c) => c.status === "draft")).toBe(true);

    // Must refuse to publish unapproved post
    const unapprovedPub = await publishApprovedContentItem({
      contentItemId: rep.items[0].id,
      dryRun: true,
      sb: db.client,
    });
    expect(unapprovedPub.ok).toBe(false);
    if (!unapprovedPub.ok) expect(unapprovedPub.code).toBe("approval_required");

    // Human approves the draft -> syncs content item -> publish succeeds
    const app = await approveDraft({
      draftId: rep.draftIds[0],
      reviewerEmail: "admin@thehoneypalaceafrica.com",
      sb: db.client,
    });
    expect(app.ok).toBe(true);
    expect(db.tables.content_items[0].status).toBe("approved");

    const pub = await publishApprovedContentItem({
      contentItemId: rep.items[0].id,
      dryRun: true,
      sb: db.client,
    });
    expect(pub.ok).toBe(true);
    expect(db.tables.content_items[0].status).toBe("published");
    expect(db.tables.audit_log.some((a) => a.action === "content_published")).toBe(true);
  });

  it("handles Content Writer pause/cap rules and Social Inbox draft replies", async () => {
    const db = createPhase3MockDb();

    const botOk = await runContentWriterBot({
      updateText: "25L HoReCa wholesale honey available this week with code PURE10.",
      platforms: ["linkedin", "x"],
      sb: db.client,
    });
    expect(botOk.ok).toBe(true);
    expect(botOk.itemsCreated).toBe(2);

    db.tables.bots[0].status = "paused";
    const paused = await runContentWriterBot({ updateText: "Test", sb: db.client });
    expect(paused.status).toBe("paused_skipped");

    const inboxRes = await ingestSocialInboxItem({
      platform: "instagram",
      kind: "comment",
      authorHandle: "@osu_bakery",
      body: "Do you deliver 25L honey to Osu?",
      sb: db.client,
    });
    expect(inboxRes.draftId).toBeTruthy();
    expect(db.tables.social_inbox_items[0].status).toBe("draft_ready");
  });
});

describe("Phase 3 Email Campaigns, Consent Check & A/B Winner", () => {
  afterEach(() => {
    delete process.env.EMAIL_DRY_RUN;
    delete process.env.OUTREACH_DRY_RUN;
  });

  it("checks consent & suppression before every campaign send and picks A/B winner once sample size met (Section 5.5 AC)", async () => {
    process.env.EMAIL_DRY_RUN = "true";
    process.env.OUTREACH_DRY_RUN = "true";
    const db = createPhase3MockDb();

    db.tables.segments.push({
      id: "seg-horeca",
      slug: "horeca_buyers",
      name: "HoReCa",
      rules: { tracks: ["horeca"], requireMarketingConsent: true },
    });

    db.tables.leads.push(
      {
        id: "11111111-1111-4111-8111-111111111111",
        name: "Consented Chef",
        email: "consented@hotel.example.gh",
        track: "horeca",
        stage: "new",
        opted_out: false,
        marketing_consent: true,
        consent_status: "granted",
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        name: "No Consent Chef",
        email: "noconsent@hotel.example.gh",
        track: "horeca",
        stage: "new",
        opted_out: false,
        marketing_consent: false,
        consent_status: "unknown",
      },
      {
        id: "33333333-3333-4333-8333-333333333333",
        name: "Suppressed Chef",
        email: "suppressed@hotel.example.gh",
        track: "horeca",
        stage: "new",
        opted_out: false,
        marketing_consent: true,
        consent_status: "granted",
      }
    );
    db.tables.suppression_list.push({
      channel: "email",
      address: "suppressed@hotel.example.gh",
      reason: "unsubscribed",
    });

    const rendered = renderEmailBlocks({
      subject: "Hospitality Raw Honey Dispatch",
      blocks: [
        { id: "1", type: "header", title: "Honey Palace" },
        { id: "2", type: "offer_card", title: "25L Jerrycan", priceLabel: "GHS 1,500", promoCode: "PURE10" },
      ],
      unsubscribeUrl: "https://thehoneypalaceafrica.com/unsubscribe/abc",
    });
    expect(rendered.html).toContain("PURE10");
    expect(rendered.html).toContain("Unsubscribe");

    const { campaign, draftId } = await upsertCampaignWithApprovalDraft({
      name: "HoReCa Bulk Q3",
      type: "ab_test",
      audienceSegmentId: "seg-horeca",
      subject: "Subject A",
      blocks: [{ id: "1", type: "text", body: "Order 25L raw Ghanaian honey (GHS 1,500)." }],
      abEnabled: true,
      abMetric: "open_rate",
      abMinSampleSize: 20,
      variantBSubject: "Subject B",
      actorEmail: "admin@thehoneypalaceafrica.com",
      sb: db.client,
    });

    // Unapproved campaign cannot execute
    const blocked = await executeApprovedCampaign({ campaignId: String(campaign.id), dryRun: true, sb: db.client });
    expect(blocked.ok).toBe(false);

    // Approve campaign draft -> only 1 consented non-suppressed recipient is emailed
    await approveDraft({ draftId, reviewerEmail: "admin@thehoneypalaceafrica.com", sb: db.client });
    const exec = await executeApprovedCampaign({ campaignId: String(campaign.id), dryRun: true, sb: db.client });
    expect(exec.ok).toBe(true);
    expect(exec.sent).toBe(1);
    expect(exec.skippedConsent).toBe(1);
    expect(exec.skippedSuppressed).toBe(1);

    // Behaviour trigger on consented lead creates pending approval draft
    const behavCamp = await upsertCampaignWithApprovalDraft({
      name: "Pricing Follow-up",
      type: "behaviour_trigger",
      triggerEvent: "pricing_visited",
      subject: "Need our 25L bulk price list?",
      blocks: [{ id: "1", type: "text", body: "Check our 25L pricing." }],
      actorEmail: "admin@thehoneypalaceafrica.com",
      sb: db.client,
    });
    await approveDraft({ draftId: behavCamp.draftId, reviewerEmail: "admin@thehoneypalaceafrica.com", sb: db.client });
    const trig = await handleBehaviourTrigger({
      leadId: "11111111-1111-4111-8111-111111111111",
      event: "pricing_visited",
      sb: db.client,
    });
    expect(trig.triggered).toBe(1);

    // A/B Winner waits below min_sample_size, then decides Variant B once metric threshold is met
    const tooEarly = await evaluateCampaignAbWinner({ campaignId: String(campaign.id), sb: db.client });
    expect(tooEarly.decided).toBe(false);

    db.tables.campaigns[0].ab_variant_a = { sent: 25, opened: 5, clicked: 1, replied: 0 };
    db.tables.campaigns[0].ab_variant_b = { sent: 25, opened: 14, clicked: 4, replied: 2 };
    const decided = await evaluateCampaignAbWinner({
      campaignId: String(campaign.id),
      actorEmail: "admin@thehoneypalaceafrica.com",
      sb: db.client,
    });
    expect(decided.decided).toBe(true);
    expect(decided.winner).toBe("B");
    expect(db.tables.campaigns[0].ab_winner).toBe("B");
  });
});

describe("Phase 3 Landing Pages, Lead Magnet Delivery & Consent Tracking", () => {
  afterEach(() => {
    delete process.env.OUTREACH_DRY_RUN;
    setGeminiTestOverrides(null);
  });

  it("delivers lead magnet automatically on form submit and blocks tracking without consent (Section 5.6 AC)", async () => {
    process.env.OUTREACH_DRY_RUN = "true";
    setGeminiTestOverrides({
      generate: async () => ({
        text: JSON.stringify({
          track: "b2c",
          temperature: "warm",
          score: 68,
          est_value_ghs: 80,
          summary: "Requested purity guide.",
          next_action: "Share WELCOME10",
          reasons: ["Lead magnet download"],
        }),
      }),
    });

    const db = createPhase3MockDb();
    await upsertLandingPage(
      {
        slug: "accra-purity-guide",
        title: "Accra Honey Purity Guide",
        headline: "5 Tests to Spot Real Ghanaian Honey",
        leadMagnetTitle: "5 Home Purity Tests PDF",
        leadMagnetUrl: "/purity-guide",
        status: "published",
      },
      "admin@thehoneypalaceafrica.com",
      db.client
    );

    // Without tracking consent -> refused
    const deniedTrack = await recordVisitorEvent({
      visitorId: "vis-1",
      eventType: "page_view",
      landingPageSlug: "accra-purity-guide",
      consentGranted: false,
      sb: db.client,
    });
    expect(deniedTrack.recorded).toBe(false);
    expect(db.tables.visitor_events).toHaveLength(0);

    // With tracking consent -> recorded
    const allowedTrack = await recordVisitorEvent({
      visitorId: "vis-1",
      eventType: "page_view",
      landingPageSlug: "accra-purity-guide",
      consentGranted: true,
      sb: db.client,
    });
    expect(allowedTrack.recorded).toBe(true);
    expect(db.tables.visitor_events).toHaveLength(1);

    // Submit form -> lead created/tagged + lead magnet delivered immediately
    const sub = await submitLandingPageForm({
      slug: "accra-purity-guide",
      name: "Yaa Asantewaa",
      phone: "+233244556677",
      email: "yaa@example.gh",
      marketingConsent: true,
      trackingConsent: true,
      sb: db.client,
    });
    expect(sub.ok).toBe(true);
    expect(sub.source).toBe("lead_magnet");
    expect(sub.leadMagnet.title).toBe("5 Home Purity Tests PDF");
    expect(sub.leadMagnet.emailed).toBe(true);
    expect(db.tables.lead_activities.some((a) => a.kind === "lead_magnet_delivered")).toBe(true);
    expect(generateSeoKeywordSuggestions({ track: "horeca" }).length).toBeGreaterThan(0);
  });
});

describe("Phase 3 Visual Automation Workflows Versioning, Pause & Backoff Retries", () => {
  it("versions workflows without losing run history, stops when paused, and retries failures with backoff (Section 5.7 AC)", async () => {
    const db = createPhase3MockDb();
    db.tables.leads.push({
      id: "55555555-5555-4555-8555-555555555555",
      name: "Hotel Volta",
      track: "horeca",
      stage: "new",
      score: 82,
      email: "hotel@volta.example.gh",
      tags: [],
    });

    // v1 workflow succeeds (adds tag + queues approval draft)
    const wf1 = await upsertWorkflow({
      name: "HoReCa Auto Triage",
      triggerType: "new_lead",
      status: "active",
      definition: {
        conditions: [{ field: "track", op: "eq", value: "horeca" }],
        actions: [
          { type: "add_tag", config: { tag: "wf-horeca" } },
          { type: "create_approval_draft", config: { body: "Hello Hotel Volta! Reply STOP to opt out." } },
        ],
      },
      actorEmail: "admin@thehoneypalaceafrica.com",
      sb: db.client,
    });
    expect(wf1.version).toBe(1);

    const runV1 = await executeWorkflow({
      workflowId: wf1.workflow.id,
      triggerEvent: "new_lead",
      leadId: "55555555-5555-4555-8555-555555555555",
      sb: db.client,
    });
    expect(runV1.status).toBe("succeeded");
    expect((db.tables.leads[0].tags as string[])).toContain("wf-horeca");
    expect(db.tables.drafts[0].status).toBe("pending");

    // Edit workflow -> v2 with outbound webhook that fails transiently twice then succeeds
    const wf2 = await upsertWorkflow({
      id: wf1.workflow.id,
      name: "HoReCa Auto Triage v2",
      triggerType: "new_lead",
      status: "active",
      definition: {
        conditions: [],
        actions: [{ type: "outbound_webhook", config: { url: "https://hooks.example.com/zap" } }],
      },
      actorEmail: "admin@thehoneypalaceafrica.com",
      sb: db.client,
    });
    expect(wf2.version).toBe(2);
    expect(db.tables.workflow_versions).toHaveLength(2);
    expect(db.tables.workflow_runs).toHaveLength(1); // v1 history preserved

    // Fail attempt 1 -> enters retrying with backoff
    const failingFetch = vi.fn().mockResolvedValue({ ok: false, status: 502 } as Response);
    const t0 = new Date("2026-07-01T10:00:00Z");
    const runV2Fail = await executeWorkflow({
      workflowId: wf1.workflow.id,
      triggerEvent: "new_lead",
      leadId: "55555555-5555-4555-8555-555555555555",
      now: t0,
      sb: db.client,
      fetchImpl: failingFetch as unknown as typeof fetch,
    });
    expect(runV2Fail.status).toBe("retrying");

    // Retry once due (10 min later) with recovering fetch -> succeeds
    const okFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 } as Response);
    const retryRes = await retryDueWorkflowRuns({
      now: new Date(t0.getTime() + 10 * 60_000),
      sb: db.client,
      fetchImpl: okFetch as unknown as typeof fetch,
    });
    expect(retryRes.succeeded).toBe(1);

    // Pause workflow -> stops execution cleanly
    await setWorkflowStatus(wf1.workflow.id, "paused", "admin@thehoneypalaceafrica.com", db.client);
    const pausedRun = await executeWorkflow({
      workflowId: wf1.workflow.id,
      triggerEvent: "new_lead",
      sb: db.client,
    });
    expect(pausedRun.status).toBe("skipped_paused");
  });
});
