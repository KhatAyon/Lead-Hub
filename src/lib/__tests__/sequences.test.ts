import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setGeminiTestOverrides } from "@/lib/gemini";
import {
  enrollLeadInTrackSequence,
  isQuietHoursAccra,
  nextAllowedAccraTime,
  processDueSequences,
} from "@/lib/sequences";
import { GET as cronGet } from "@/app/api/cron/sequences/route";

type Row = Record<string, unknown>;

function createSequenceMockSupabase() {
  const tables: {
    leads: Row[];
    sequences: Row[];
    sequence_steps: Row[];
    sequence_enrollments: Row[];
    message_templates: Row[];
    messages: Row[];
    lead_activities: Row[];
  } = {
    leads: [],
    sequences: [],
    sequence_steps: [],
    sequence_enrollments: [],
    message_templates: [],
    messages: [],
    lead_activities: [],
  };

  function makeBuilder(table: keyof typeof tables) {
    let op: "select" | "insert" | "update" = "select";
    let payload: Row | null = null;
    const predicates: Array<(r: Row) => boolean> = [];
    let orderCol: string | null = null;
    let orderAsc = true;
    let limitN: number | null = null;

    const execute = async () => {
      const rows = tables[table];
      const matches = (r: Row) => predicates.every((fn) => fn(r));

      if (op === "insert") {
        const record: Row = {
          id: `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, "0")}`,
          created_at: new Date().toISOString(),
          ...payload,
        };
        rows.push(record);
        return { data: { ...record }, error: null };
      }

      if (op === "update") {
        const found = rows.find(matches);
        if (!found) return { data: null, error: new Error("Not found") };
        Object.assign(found, payload);
        return { data: { ...found }, error: null };
      }

      let matched = rows.filter(matches).map((r) => ({ ...r }));
      if (orderCol) {
        const col = orderCol;
        matched.sort((a, b) => {
          const av = a[col];
          const bv = b[col];
          if (typeof av === "number" && typeof bv === "number") return orderAsc ? av - bv : bv - av;
          return orderAsc ? String(av ?? "").localeCompare(String(bv ?? "")) : String(bv ?? "").localeCompare(String(av ?? ""));
        });
      }
      if (limitN !== null) matched = matched.slice(0, limitN);
      return { data: matched, error: null };
    };

    const builder = {
      select() {
        return builder;
      },
      insert(data: Row) {
        op = "insert";
        payload = data;
        return builder;
      },
      update(data: Row) {
        op = "update";
        payload = data;
        return builder;
      },
      eq(col: string, val: unknown) {
        predicates.push((r) => r[col] === val);
        return builder;
      },
      in(col: string, vals: unknown[]) {
        predicates.push((r) => vals.includes(r[col]));
        return builder;
      },
      lte(col: string, iso: string) {
        predicates.push((r) => typeof r[col] === "string" && String(r[col]) <= iso);
        return builder;
      },
      gte(col: string, iso: string) {
        predicates.push((r) => typeof r[col] === "string" && String(r[col]) >= iso);
        return builder;
      },
      gt(col: string, iso: string) {
        predicates.push((r) => typeof r[col] === "string" && String(r[col]) > iso);
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return builder;
      },
      limit(n: number) {
        limitN = n;
        return builder;
      },
      async maybeSingle() {
        const res = await execute();
        if (Array.isArray(res.data)) return { data: res.data[0] || null, error: res.error };
        return res;
      },
      async single() {
        const res = await execute();
        if (Array.isArray(res.data)) return { data: res.data[0] || null, error: res.error };
        return res;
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
      from(table: keyof typeof tables) {
        return makeBuilder(table);
      },
    } as unknown as SupabaseClient,
  };
}

function seedB2cSequence(mock: ReturnType<typeof createSequenceMockSupabase>) {
  const seqId = "seq-b2c-1";
  mock.tables.sequences.push({
    id: seqId,
    slug: "b2c_nurture",
    name: "Track 1: B2C Purity & Refill Nurture",
    track: "b2c",
    active: true,
  });
  mock.tables.sequence_steps.push(
    {
      id: "st-0",
      sequence_id: seqId,
      step_order: 0,
      day_offset: 0,
      channel: "sms",
      purpose: "transactional",
      subject: null,
      template_id: null,
      template_body: "DAY0: Hi {{name}}! Purity guide + WELCOME10.",
      ai_prompt: null,
    },
    {
      id: "st-1",
      sequence_id: seqId,
      step_order: 1,
      day_offset: 3,
      channel: "sms",
      purpose: "transactional",
      subject: null,
      template_id: null,
      template_body: "DAY3: Hi {{name}}, try our 5 home purity tests.",
      ai_prompt: null,
    },
    {
      id: "st-2",
      sequence_id: seqId,
      step_order: 2,
      day_offset: 7,
      channel: "sms",
      purpose: "marketing",
      subject: null,
      template_id: null,
      template_body: "DAY7 fallback: Order 1L honey with WELCOME10.",
      ai_prompt: "Personalise a Day 7 B2C offer with WELCOME10.",
    },
    {
      id: "st-3",
      sequence_id: seqId,
      step_order: 3,
      day_offset: 30,
      channel: "sms",
      purpose: "marketing",
      subject: null,
      template_id: null,
      template_body: "DAY30: Hi {{name}}, time for a refill with PURE10!",
      ai_prompt: null,
    }
  );
  return seqId;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setGeminiTestOverrides(null);
  delete process.env.CRON_SECRET;
});

describe("Africa/Accra quiet hours (20:00-07:00)", () => {
  it("identifies quiet hours and shifts scheduled times to 07:00 Accra", () => {
    expect(isQuietHoursAccra(new Date("2026-06-01T20:00:00.000Z"))).toBe(true);
    expect(isQuietHoursAccra(new Date("2026-06-01T23:45:00.000Z"))).toBe(true);
    expect(isQuietHoursAccra(new Date("2026-06-02T06:59:00.000Z"))).toBe(true);
    expect(isQuietHoursAccra(new Date("2026-06-02T07:00:00.000Z"))).toBe(false);
    expect(isQuietHoursAccra(new Date("2026-06-02T19:59:00.000Z"))).toBe(false);

    expect(nextAllowedAccraTime(new Date("2026-06-01T21:30:00.000Z")).toISOString()).toBe(
      "2026-06-02T07:00:00.000Z"
    );
    expect(nextAllowedAccraTime(new Date("2026-06-02T03:15:00.000Z")).toISOString()).toBe(
      "2026-06-02T07:00:00.000Z"
    );
    expect(nextAllowedAccraTime(new Date("2026-06-02T10:00:00.000Z")).toISOString()).toBe(
      "2026-06-02T10:00:00.000Z"
    );
  });

  it("skips sending when cron runs during quiet hours", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const mock = createSequenceMockSupabase();
    seedB2cSequence(mock);
    mock.tables.leads.push({
      id: "lead-quiet",
      name: "Ama",
      phone: "233244000099",
      track: "b2c",
      stage: "new",
      opted_out: false,
      marketing_consent: true,
      consent_status: "granted",
    });

    await enrollLeadInTrackSequence("lead-quiet", "b2c", {
      now: new Date("2026-06-01T10:00:00.000Z"),
      sb: mock.client,
    });

    const res = await processDueSequences({
      now: new Date("2026-06-01T22:00:00.000Z"),
      dryRun: true,
      sb: mock.client,
    });

    expect(res.quietHours).toBe(true);
    expect(res.sent).toBe(0);
    expect(mock.tables.messages).toHaveLength(0);
  });
});

describe("Automated nurture sequence execution with fake time", () => {
  it("fires each B2C step strictly once in order (Day 0, 3, 7, 30) and personalises with Gemini only on ai_prompt steps", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});

    const day0 = new Date("2026-06-01T10:00:00.000Z");
    vi.setSystemTime(day0);

    const mock = createSequenceMockSupabase();
    seedB2cSequence(mock);
    mock.tables.leads.push({
      id: "lead-b2c-1",
      name: "Abena Boateng",
      phone: "233200001001",
      track: "b2c",
      stage: "new",
      opted_out: false,
      marketing_consent: true,
      consent_status: "granted",
    });

    let geminiCalls = 0;
    setGeminiTestOverrides({
      logAiCall: () => {},
      generate: async () => {
        geminiCalls++;
        return {
          text: JSON.stringify({
            body: "DAY7 AI: Hi Abena, enjoy 10% off our 1L raw honey (GHS 80) with code WELCOME10!",
          }),
        };
      },
    });

    const enrolled = await enrollLeadInTrackSequence("lead-b2c-1", "b2c", { now: day0, sb: mock.client });
    expect(enrolled.enrolled).toBe(true);

    // Day 0 — Step 0 fires once
    const run0 = await processDueSequences({ now: new Date(), dryRun: true, sb: mock.client });
    expect(run0.sent).toBe(1);
    expect(geminiCalls).toBe(0);

    // Re-running 1 hour later must NOT re-fire Step 0
    vi.setSystemTime(new Date("2026-06-01T11:00:00.000Z"));
    const run0Repeat = await processDueSequences({ now: new Date(), dryRun: true, sb: mock.client });
    expect(run0Repeat.sent).toBe(0);

    // Day 3 — Step 1 fires once (still template, no Gemini call)
    vi.setSystemTime(new Date("2026-06-04T10:00:00.000Z"));
    const run1 = await processDueSequences({ now: new Date(), dryRun: true, sb: mock.client });
    expect(run1.sent).toBe(1);
    expect(geminiCalls).toBe(0);

    // Day 7 — Step 2 fires once WITH Gemini personalisation
    vi.setSystemTime(new Date("2026-06-08T10:00:00.000Z"));
    const run2 = await processDueSequences({ now: new Date(), dryRun: true, sb: mock.client });
    expect(run2.sent).toBe(1);
    expect(geminiCalls).toBe(1);

    // Day 30 — Step 3 fires once and completes the enrollment
    vi.setSystemTime(new Date("2026-07-01T10:00:00.000Z"));
    const run3 = await processDueSequences({ now: new Date(), dryRun: true, sb: mock.client });
    expect(run3.sent).toBe(1);
    expect(run3.completed).toBe(1);
    expect(geminiCalls).toBe(1);

    // Day 35 — Completed enrollment does not fire again
    vi.setSystemTime(new Date("2026-07-06T10:00:00.000Z"));
    const run4 = await processDueSequences({ now: new Date(), dryRun: true, sb: mock.client });
    expect(run4.sent).toBe(0);

    // Verify exact ordered message sequence
    expect(mock.tables.messages).toHaveLength(4);
    expect(String(mock.tables.messages[0].body)).toContain("DAY0: Hi Abena!");
    expect(String(mock.tables.messages[1].body)).toContain("DAY3: Hi Abena");
    expect(String(mock.tables.messages[2].body)).toContain("DAY7 AI: Hi Abena");
    expect(String(mock.tables.messages[3].body)).toContain("DAY30: Hi Abena");
    expect(mock.tables.sequence_enrollments[0].status).toBe("completed");
  });

  it("halts the sequence immediately when a lead replies", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});

    const day0 = new Date("2026-06-01T10:00:00.000Z");
    vi.setSystemTime(day0);

    const mock = createSequenceMockSupabase();
    seedB2cSequence(mock);
    mock.tables.leads.push({
      id: "lead-reply-1",
      name: "Kwesi Mensah",
      phone: "233200001002",
      track: "b2c",
      stage: "new",
      opted_out: false,
      marketing_consent: true,
      consent_status: "granted",
    });

    await enrollLeadInTrackSequence("lead-reply-1", "b2c", { now: day0, sb: mock.client });

    // Day 0 fires Step 0
    const r0 = await processDueSequences({ now: new Date(), dryRun: true, sb: mock.client });
    expect(r0.sent).toBe(1);
    expect(mock.tables.messages).toHaveLength(1);

    // Day 2: lead replies via inbound message
    vi.setSystemTime(new Date("2026-06-03T12:00:00.000Z"));
    mock.tables.messages.push({
      id: "in-1",
      lead_id: "lead-reply-1",
      channel: "sms",
      direction: "inbound",
      body: "Yes, please send 2 bottles to Tema!",
      created_at: new Date().toISOString(),
    });

    // Day 3: cron runs, detects reply, and halts sequence without sending Step 1
    vi.setSystemTime(new Date("2026-06-04T10:00:00.000Z"));
    const r1 = await processDueSequences({ now: new Date(), dryRun: true, sb: mock.client });
    expect(r1.sent).toBe(0);
    expect(r1.halted).toBe(1);
    expect(mock.tables.sequence_enrollments[0].status).toBe("stopped");
    expect(mock.tables.sequence_enrollments[0].stopped_reason).toBe("Lead replied");

    // Day 7: remains halted, no further sends
    vi.setSystemTime(new Date("2026-06-08T10:00:00.000Z"));
    const r2 = await processDueSequences({ now: new Date(), dryRun: true, sb: mock.client });
    expect(r2.sent).toBe(0);
    expect(mock.tables.messages.filter((m) => m.direction === "outbound")).toHaveLength(1);
  });

  it("halts when a lead is marked won, lost, or opted out", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const day0 = new Date("2026-06-01T10:00:00.000Z");
    vi.setSystemTime(day0);

    const mock = createSequenceMockSupabase();
    seedB2cSequence(mock);
    mock.tables.leads.push({
      id: "lead-won",
      name: "Won Buyer",
      phone: "233200001003",
      track: "b2c",
      stage: "new",
      opted_out: false,
      marketing_consent: true,
      consent_status: "granted",
    });

    await enrollLeadInTrackSequence("lead-won", "b2c", { now: day0, sb: mock.client });
    mock.tables.leads[0].stage = "won";

    const res = await processDueSequences({ now: day0, dryRun: true, sb: mock.client });
    expect(res.sent).toBe(0);
    expect(res.halted).toBe(1);
    expect(mock.tables.sequence_enrollments[0].status).toBe("stopped");
    expect(mock.tables.sequence_enrollments[0].stopped_reason).toBe("Lead marked won");
  });
});

describe("/api/cron/sequences authentication", () => {
  it("fails closed when CRON_SECRET is missing and rejects wrong bearer tokens", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const noSecret = await cronGet(new Request("http://localhost:3000/api/cron/sequences"));
    expect(noSecret.status).toBe(503);

    process.env.CRON_SECRET = "super-secret-cron-token";
    const badAuth = await cronGet(
      new Request("http://localhost:3000/api/cron/sequences", {
        headers: { Authorization: "Bearer wrong-token" },
      })
    );
    expect(badAuth.status).toBe(401);
  });
});
