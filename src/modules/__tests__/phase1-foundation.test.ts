import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { enrollLeadInSequence } from "@/lib/sequences";
import { callClaude, checkSpendCaps, setClaudeTestOverrides } from "@/modules/ai/claude";
import {
  approveDraft,
  assertDraftApprovedForSend,
  bulkApproveDrafts,
  computeSimpleDiff,
  createApprovalToken,
  createDraft,
  rejectDraft,
  verifyApprovalToken,
} from "@/modules/approvals/service";
import { runLeadResearcherBot } from "@/modules/bots/runner";
import { addToSuppressionList, isAddressSuppressed } from "@/modules/compliance/suppression";
import { clearEventHandlers, emitEvent, onEvent } from "@/modules/events/bus";
import { enqueueJob, processPendingJobs } from "@/modules/jobs/queue";
import { checkNeverSayViolations, upsertKnowledgeEntry } from "@/modules/knowledge/service";
import {
  computeFitAndIntentScore,
  findDuplicateLead,
  fuzzyNameCompanySimilarity,
  verifyEmailAddress,
  verifyPhoneNumber,
} from "@/modules/leads/core";

type Row = Record<string, unknown>;

function createPhase1MockSupabase() {
  const tables: Record<string, Row[]> = {
    leads: [],
    lead_activities: [],
    companies: [],
    contacts: [],
    lead_scores: [],
    pipeline_stages: [],
    deals: [],
    suppression_list: [],
    consent_records: [],
    knowledge_base: [
      {
        id: "kb-1",
        entry_key: "never_say_rules",
        type: "never_say",
        title: "Mandatory Never-Say Rules",
        body: "NEVER promise guaranteed returns.\nban_phrase: magic secret elixir",
        version: 1,
        approved: true,
        updated_by: "system",
        created_at: new Date().toISOString(),
      },
    ],
    prompt_templates: [],
    ai_settings: [{ id: "default", global_monthly_spend_cap_usd: 50 }],
    bots: [
      {
        id: "00000000-0000-4000-8000-00000000b001",
        slug: "lead_researcher",
        name: "Lead Researcher",
        role: "Research leads",
        model_tier: "sonnet",
        model: "claude-sonnet-5-5",
        system_prompt_ref: "lead_researcher",
        schedule: "0 8 * * 1-5",
        spend_cap_usd: 20,
        status: "active",
        allowed_tools: ["read_knowledge", "public_web_scrape", "upsert_lead", "create_draft"],
      },
    ],
    bot_runs: [],
    drafts: [],
    background_jobs: [],
    domain_events: [],
    audit_log: [],
    ai_calls: [],
    admin_users: [{ email: "admin@thehoneypalaceafrica.com", role: "admin", active: true }],
    notifications: [],
    sequences: [{ id: "seq-1", name: "HoReCa Nurture", active: true, track: "horeca" }],
    sequence_steps: [{ step_order: 0, day_offset: 0, channel: "email", template_body: "Hi" }],
    sequence_enrollments: [],
  };

  let seq = 1;
  function makeBuilder(table: string) {
    if (!tables[table]) tables[table] = [];
    let op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
    let payload: Row | Row[] | null = null;
    const predicates: Array<(r: Row) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let limitN: number | null = null;

    const execute = async () => {
      const rows = tables[table];
      const matches = (r: Row) => predicates.every((fn) => fn(r));

      if (op === "insert" || op === "upsert") {
        const items = Array.isArray(payload) ? payload : [payload || {}];
        const inserted: Row[] = [];
        for (const item of items) {
          const rec: Row = {
            id: `00000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`,
            created_at: new Date().toISOString(),
            ...item,
          };
          if (table === "background_jobs" && rows.some((r) => r.idempotency_key === rec.idempotency_key)) {
            return { data: null, error: new Error("duplicate idempotency_key") };
          }
          rows.push(rec);
          inserted.push({ ...rec });
        }
        return { data: Array.isArray(payload) ? inserted : inserted[0], error: null };
      }

      if (op === "update") {
        const matched = rows.filter(matches);
        for (const r of matched) Object.assign(r, payload);
        return { data: matched[0] ? { ...matched[0] } : null, error: null };
      }

      let res = rows.filter(matches).map((r) => ({ ...r }));
      for (const ord of orders.reverse()) {
        res.sort((a, b) => {
          const av = a[ord.col];
          const bv = b[ord.col];
          if (typeof av === "number" && typeof bv === "number") return ord.asc ? av - bv : bv - av;
          return ord.asc ? String(av ?? "").localeCompare(String(bv ?? "")) : String(bv ?? "").localeCompare(String(av ?? ""));
        });
      }
      if (limitN !== null) res = res.slice(0, limitN);
      return { data: res, error: null };
    };

    const builder = {
      select() { return builder; },
      insert(d: Row | Row[]) { op = "insert"; payload = d; return builder; },
      upsert(d: Row | Row[]) { op = "upsert"; payload = d; return builder; },
      update(d: Row) { op = "update"; payload = d; return builder; },
      delete() { op = "delete"; return builder; },
      eq(c: string, v: unknown) { predicates.push((r) => r[c] === v); return builder; },
      ilike(c: string, p: string) {
        const needle = p.replace(/^%|%$/g, "").toLowerCase();
        predicates.push((r) => {
          const h = String(r[c] ?? "").toLowerCase();
          if (p.startsWith("%") && p.endsWith("%")) return h.includes(needle);
          if (p.startsWith("%")) return h.endsWith(needle);
          if (p.endsWith("%")) return h.startsWith(needle);
          return h === needle;
        });
        return builder;
      },
      in(c: string, vals: unknown[]) { predicates.push((r) => vals.includes(r[c])); return builder; },
      not(c: string, _op: string, _v: unknown) { predicates.push((r) => r[c] != null); return builder; },
      gte(c: string, v: string) { predicates.push((r) => String(r[c] ?? "") >= v); return builder; },
      lte(c: string, v: string) { predicates.push((r) => String(r[c] ?? "") <= v); return builder; },
      or(expr: string) {
        predicates.push((r) =>
          expr.split(",").some((part) => {
            const m = part.match(/^([^.]+)\.ilike\.(.+)$/);
            if (!m) return true;
            const needle = m[2].replace(/^%|%$/g, "").toLowerCase();
            return String(r[m[1]] ?? "").toLowerCase().includes(needle);
          })
        );
        return builder;
      },
      order(c: string, o?: { ascending?: boolean }) { orders.push({ col: c, asc: o?.ascending !== false }); return builder; },
      limit(n: number) { limitN = n; return builder; },
      async maybeSingle() {
        const out = await execute();
        return Array.isArray(out.data) ? { data: out.data[0] || null, error: out.error } : out;
      },
      async single() {
        const out = await execute();
        return Array.isArray(out.data) ? { data: out.data[0] || null, error: out.error } : out;
      },
      then(resolve: (v: unknown) => void, reject: (e: unknown) => void) {
        return execute().then(resolve, reject);
      },
    };
    return builder;
  }

  return {
    tables,
    client: { from: (t: string) => makeBuilder(t) } as unknown as SupabaseClient,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  setClaudeTestOverrides(null);
  clearEventHandlers();
});

describe("Phase 1 Lead Core: verification, fuzzy dedupe & scoring", () => {
  it("verifies Ghanaian/international phones and rejects invalid or disposable emails", () => {
    expect(verifyPhoneNumber("0244 123 456")).toEqual({
      valid: true,
      isGhana: true,
      status: "verified_ghana",
      normalized: "233244123456",
    });
    expect(verifyPhoneNumber("123")).toEqual({ valid: false, isGhana: false, status: "invalid", normalized: null });

    expect(verifyEmailAddress("chef@labadiboutique.gh").status).toBe("verified_syntax");
    expect(verifyEmailAddress("spammer@mailinator.com").status).toBe("disposable");
    expect(verifyEmailAddress("not-an-email").valid).toBe(false);
  });

  it("matches duplicate leads by domain and fuzzy company name", async () => {
    const mock = createPhase1MockSupabase();
    mock.tables.leads.push({
      id: "lead-existing-1",
      name: "Chef Yaw Mensah",
      company: "Labadi Boutique Hotel Ghana Ltd",
      phone: "233200001001",
      email: "kitchen@labadihotel.gh",
    });

    expect(fuzzyNameCompanySimilarity("Labadi Boutique Hotel", "Labadi Boutique Hotel Ltd")).toBeGreaterThanOrEqual(0.82);

    const byDomain = await findDuplicateLead(
      { email: "procurement@labadihotel.gh", company: "Different Dept" },
      mock.client
    );
    expect(byDomain.matchedBy).toBe("domain");
    expect(byDomain.duplicate?.id).toBe("lead-existing-1");

    const byFuzzy = await findDuplicateLead(
      { company: "Labadi Boutique Hotel", name: "F&B Desk" },
      mock.client
    );
    expect(byFuzzy.matchedBy).toBe("fuzzy_company");
    expect(byFuzzy.duplicate?.id).toBe("lead-existing-1");
  });

  it("computes fit + intent score breakdown with explicit reasons", () => {
    const res = computeFitAndIntentScore({
      track: "horeca",
      location: "East Legon, Accra",
      phone: "233244000111",
      email: "chef@hotel.gh",
      interest: "25L raw honey jerrycans monthly quote",
      est_value_ghs: 2760,
      stage: "replied",
    });
    expect(res.fit_score).toBeGreaterThanOrEqual(50);
    expect(res.intent_score).toBeGreaterThanOrEqual(25);
    expect(res.total).toBeGreaterThanOrEqual(75);
    expect(res.temperature).toBe("hot");
    expect(res.reasons.length).toBeGreaterThanOrEqual(4);
  });
});

describe("Phase 1 Knowledge Base Never-Say & Global Suppression List", () => {
  it("versions Knowledge Base entries and flags Never-Say violations", async () => {
    const mock = createPhase1MockSupabase();
    const v2 = await upsertKnowledgeEntry({
      entryKey: "never_say_rules",
      type: "never_say",
      title: "Mandatory Never-Say Rules",
      body: "ban_phrase: magic secret elixir",
      updatedBy: "admin@thehoneypalaceafrica.com",
      sb: mock.client,
    });
    expect(v2.version).toBe(2);

    const flags = checkNeverSayViolations(
      "This magic secret elixir cures diabetes and guarantees profits — only 2 jars left, 50% off!",
      [v2]
    );
    expect(flags.length).toBeGreaterThanOrEqual(4);
  });

  it("enforces global suppression list across sequence enrollment and draft approval", async () => {
    const mock = createPhase1MockSupabase();
    mock.tables.leads.push({
      id: "lead-supp-1",
      phone: "233244555666",
      email: "blocked@example.gh",
      stage: "new",
      opted_out: false,
    });

    await addToSuppressionList({
      address: "blocked@example.gh",
      reason: "bounced",
      source: "resend_webhook",
      sb: mock.client,
    });

    const check = await isAddressSuppressed({ email: "BLOCKED@example.gh", sb: mock.client });
    expect(check.suppressed).toBe(true);

    // Suppressed contact CANNOT enter a sequence even if leads.opted_out wasn't flipped
    const seqRes = await enrollLeadInSequence("lead-supp-1", "seq-1", { sb: mock.client });
    expect(seqRes.enrolled).toBe(false);
    expect(seqRes.reason).toMatch(/suppression/i);

    // Draft targeting a suppressed address CANNOT be approved
    const draft = await createDraft({
      leadId: "lead-supp-1",
      channel: "email",
      recipientAddress: "blocked@example.gh",
      body: "Hello! Our 1L honey bottle is GHS 80.",
      createdBy: "outreach_drafter",
      notifyExternal: false,
      sb: mock.client,
    });
    const app = await approveDraft({
      draftId: draft.id,
      reviewerEmail: "admin@thehoneypalaceafrica.com",
      sb: mock.client,
    });
    expect(app.ok).toBe(false);
    if (!app.ok) expect(app.error).toMatch(/suppression/i);
  });
});

describe("Phase 1 Claude Wrapper Spend Caps, Job Queue & Event Bus", () => {
  it("halts bot calls, marks cap_reached, emits event & notifies admin when monthly spend cap is hit", async () => {
    const mock = createPhase1MockSupabase();
    const eventsSeen: string[] = [];
    onEvent("bot.spend_cap_hit", (ev) => {
      eventsSeen.push(ev.eventName);
    });

    mock.tables.bot_runs.push({
      id: "run-expensive",
      bot_id: mock.tables.bots[0].id,
      started_at: new Date().toISOString(),
      cost_usd: 21.5,
    });

    const cap = await checkSpendCaps({
      botId: String(mock.tables.bots[0].id),
      botName: "Lead Researcher",
      sb: mock.client,
    });
    expect(cap.allowed).toBe(false);
    expect(mock.tables.bots[0].status).toBe("cap_reached");
    expect(mock.tables.notifications.length).toBeGreaterThanOrEqual(1);
    expect(eventsSeen).toContain("bot.spend_cap_hit");

    const claudeRes = await callClaude({
      botId: String(mock.tables.bots[0].id),
      system: "Test",
      userPrompt: "Hello",
      sb: mock.client,
    });
    expect(claudeRes.ok).toBe(false);
    if (!claudeRes.ok) expect(claudeRes.capBlocked).toBe(true);
  });

  it("deduplicates jobs by idempotency_key and retries failures with exponential backoff", async () => {
    const mock = createPhase1MockSupabase();
    const first = await enqueueJob({
      jobType: "test_job",
      idempotencyKey: "job-once-2026-12-12",
      payload: { x: 1 },
      maxAttempts: 2,
      sb: mock.client,
    });
    expect(first.queued).toBe(true);

    const dup = await enqueueJob({
      jobType: "test_job",
      idempotencyKey: "job-once-2026-12-12",
      payload: { x: 1 },
      sb: mock.client,
    });
    expect(dup.queued).toBe(false);
    expect(mock.tables.background_jobs).toHaveLength(1);

    let tries = 0;
    const pass1 = await processPendingJobs({
      now: new Date(),
      handlers: {
        test_job: async () => {
          tries++;
          if (tries === 1) throw new Error("Transient fail");
        },
      },
      sb: mock.client,
    });
    expect(pass1.retried).toBe(1);
    expect(mock.tables.background_jobs[0].status).toBe("queued");

    // Advance 3 minutes past backoff -> second run succeeds
    const pass2 = await processPendingJobs({
      now: new Date(Date.now() + 3 * 60_000),
      handlers: {
        test_job: async () => {
          tries++;
        },
      },
      sb: mock.client,
    });
    expect(pass2.succeeded).toBe(1);
    expect(mock.tables.background_jobs[0].status).toBe("succeeded");
  });
});

describe("Phase 1 Exit Criteria: Lead Researcher Bot -> CRM -> Approval Gate", () => {
  it("runs Lead Researcher bot, stores normalized lead/contact/company/score, queues draft, and requires human approval with edit diff", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const mock = createPhase1MockSupabase();

    // Emit event listener check
    const createdEvents: string[] = [];
    onEvent("draft.created", (e) => { createdEvents.push(e.eventName); });

    const runRes = await runLeadResearcherBot({
      brief: "Find hospitality buyers in East Legon, Accra for 25L raw honey.",
      track: "horeca",
      location: "East Legon, Accra",
      maxResults: 1,
      actorEmail: "admin@thehoneypalaceafrica.com",
      sb: mock.client,
    });

    expect(runRes.ok).toBe(true);
    expect(runRes.status).toBe("succeeded");
    expect(runRes.leadsSaved).toBe(3);
    expect(runRes.draftsCreated).toBe(3);

    // Normalized tables populated
    expect(mock.tables.leads).toHaveLength(3);
    expect(mock.tables.companies).toHaveLength(3);
    expect(mock.tables.contacts).toHaveLength(3);
    expect(mock.tables.lead_scores).toHaveLength(3);
    expect(mock.tables.drafts).toHaveLength(3);
    expect(createdEvents).toContain("draft.created");

    const draftId = String(mock.tables.drafts[0].id);

    // Code-level invariant: unapproved draft CANNOT be sent
    await expect(assertDraftApprovedForSend(draftId, mock.client)).rejects.toThrow(/Approval required/i);

    // Edit & approve the draft
    const approved = await approveDraft({
      draftId,
      reviewerEmail: "admin@thehoneypalaceafrica.com",
      editedBody: "Hello! Updated intro: our 25L raw honey jerrycan is GHS 1,500 (promo GHS 1,380).",
      sb: mock.client,
    });
    expect(approved.ok).toBe(true);
    if (approved.ok) {
      expect(approved.draft.status).toBe("edited");
      expect(approved.draft.reviewer_id).toBe("admin@thehoneypalaceafrica.com");
      expect(approved.draft.edit_diff).toContain("- ");
      expect(approved.draft.edit_diff).toContain("+ ");
    }

    const ready = await assertDraftApprovedForSend(draftId, mock.client);
    expect(ready.finalBody).toContain("Updated intro");
    expect(mock.tables.audit_log.some((a) => a.action === "draft_approve")).toBe(true);

    // Rejection & one-click token helpers sanity check
    const d2 = await createDraft({
      channel: "sms",
      body: "Short SMS draft for 1L bottle (GHS 80).",
      createdBy: "outreach_drafter",
      notifyExternal: false,
      sb: mock.client,
    });
    const tok = createApprovalToken(d2.id, "reject", "tg_reviewer");
    const parsedTok = verifyApprovalToken(tok);
    expect(parsedTok?.draftId).toBe(d2.id);
    expect(parsedTok?.decision).toBe("reject");

    const rej = await rejectDraft({
      draftId: d2.id,
      reviewerEmail: "tg_reviewer",
      reason: "Too brief — add Ghana FDA certification",
      sb: mock.client,
    });
    expect(rej.ok).toBe(true);

    const bulkRes = await bulkApproveDrafts({ draftIds: [d2.id], reviewerEmail: "admin@thehoneypalaceafrica.com", sb: mock.client });
    expect(bulkRes.approved).toBe(0);
    expect(bulkRes.skipped).toBe(1);
    expect(computeSimpleDiff("Line A", "Line B")).toContain("+ Line B");
  });
});
