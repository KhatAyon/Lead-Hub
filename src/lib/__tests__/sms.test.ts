import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getArkeselSenderId,
  normaliseArkeselStatus,
  sendBulkSms,
  sendSmsToLead,
} from "@/lib/sms";

type Row = Record<string, unknown>;

function createSmsMockSupabase(initialLeads: Row[] = [], initialMessages: Row[] = []) {
  const tables: {
    leads: Row[];
    messages: Row[];
    lead_activities: Row[];
  } = {
    leads: initialLeads.map((l) => ({ ...l })),
    messages: initialMessages.map((m) => ({ ...m })),
    lead_activities: [],
  };

  function makeBuilder(table: keyof typeof tables) {
    let op: "select" | "insert" | "update" = "select";
    let payload: Row | null = null;
    const predicates: Array<(r: Row) => boolean> = [];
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
      gte(col: string, iso: string) {
        predicates.push((r) => typeof r[col] === "string" && String(r[col]) >= iso);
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

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.SMS_DRY_RUN;
  delete process.env.ARKESEL_API_KEY;
  delete process.env.ARKESEL_SENDER_ID;
});

describe("Arkesel SMS helpers", () => {
  it("normalises sender ID to alphanumeric max 11 chars and maps delivery statuses", () => {
    expect(getArkeselSenderId("Honey Palace Africa!")).toBe("HoneyPalace");
    expect(normaliseArkeselStatus("DELIVERED")).toBe("delivered");
    expect(normaliseArkeselStatus("SUBMITTED")).toBe("sent");
    expect(normaliseArkeselStatus("UNDELIVERED")).toBe("failed");
    expect(normaliseArkeselStatus("REJECTED")).toBe("rejected");
  });
});

describe("sendSmsToLead (dry-run, live Arkesel v2, opt-out, and 48h cap)", () => {
  it("completes dry-run end to end without calling Arkesel and writes message + timeline activity", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    process.env.SMS_DRY_RUN = "true";

    const mock = createSmsMockSupabase([
      {
        id: "lead-1",
        phone: "233244000001",
        stage: "new",
        opted_out: false,
        marketing_consent: true,
        consent_status: "granted",
      },
    ]);
    const fetchSpy = vi.fn();

    const res = await sendSmsToLead({
      leadId: "lead-1",
      body: "Hi Ama, your 1L raw honey bottle is ready for Accra delivery!",
      purpose: "transactional",
      author: "admin@thehoneypalaceafrica.com",
      sb: mock.client,
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.dryRun).toBe(true);
      expect(res.status).toBe("dry_run");
      expect(res.providerId).toMatch(/^dry_run_/);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(mock.tables.messages).toHaveLength(1);
    expect(mock.tables.messages[0]).toMatchObject({
      lead_id: "lead-1",
      channel: "sms",
      direction: "outbound",
      status: "dry_run",
    });
    expect(mock.tables.leads[0].stage).toBe("contacted");
    expect(mock.tables.lead_activities).toHaveLength(1);
    expect(mock.tables.lead_activities[0].kind).toBe("message_sent");
  });

  it("sends live SMS via Arkesel v2 API and stores provider_id", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    process.env.SMS_DRY_RUN = "false";
    process.env.ARKESEL_API_KEY = "test-arkesel-key";
    process.env.ARKESEL_SENDER_ID = "HoneyPalace";

    const mock = createSmsMockSupabase([
      {
        id: "lead-2",
        phone: "0502606270",
        stage: "qualified",
        opted_out: false,
        marketing_consent: true,
        consent_status: "granted",
      },
    ]);

    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("https://sms.arkesel.com/api/v2/sms/send");
      const headers = init?.headers as Record<string, string>;
      expect(headers["api-key"]).toBe("test-arkesel-key");
      const payload = JSON.parse(String(init?.body));
      expect(payload.sender).toBe("HoneyPalace");
      expect(payload.recipients).toEqual(["233502606270"]);
      return new Response(
        JSON.stringify({
          status: "success",
          data: [{ recipient: "233502606270", id: "ark_msg_98765" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const res = await sendSmsToLead({
      leadId: "lead-2",
      body: "Hello! Here is our wholesale rate card.",
      purpose: "transactional",
      sb: mock.client,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.dryRun).toBe(false);
      expect(res.status).toBe("sent");
      expect(res.providerId).toBe("ark_msg_98765");
    }
    expect(mock.tables.messages[0]).toMatchObject({
      status: "sent",
      provider_id: "ark_msg_98765",
    });
  });

  it("blocks opted-out leads and enforces the 48-hour marketing SMS frequency cap", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    process.env.SMS_DRY_RUN = "true";

    const mock = createSmsMockSupabase([
      {
        id: "lead-optout",
        phone: "233244000010",
        opted_out: true,
        marketing_consent: false,
        consent_status: "declined",
      },
      {
        id: "lead-cap",
        phone: "233244000011",
        opted_out: false,
        marketing_consent: true,
        consent_status: "granted",
      },
    ]);

    // Opted-out lead is blocked even for transactional SMS
    const blockedOptOut = await sendSmsToLead({
      leadId: "lead-optout",
      body: "Order update",
      purpose: "transactional",
      sb: mock.client,
    });
    expect(blockedOptOut).toMatchObject({ ok: false, blocked: true, code: "opted_out" });

    // First marketing SMS succeeds
    const firstMkt = await sendSmsToLead({
      leadId: "lead-cap",
      body: "Use WELCOME10 for 10% off your first honey order!",
      purpose: "marketing",
      sb: mock.client,
    });
    expect(firstMkt.ok).toBe(true);

    // Second marketing SMS within 48h is blocked by frequency cap
    const secondMkt = await sendSmsToLead({
      leadId: "lead-cap",
      body: "Another promo SMS right away",
      purpose: "marketing",
      sb: mock.client,
    });
    expect(secondMkt).toMatchObject({ ok: false, blocked: true, code: "frequency_cap" });

    // Transactional SMS is still permitted even when marketing cap is hit
    const txn = await sendSmsToLead({
      leadId: "lead-cap",
      body: "Your delivery rider arrives at 2pm.",
      purpose: "transactional",
      sb: mock.client,
    });
    expect(txn.ok).toBe(true);
  });
});

describe("sendBulkSms with batching and compliance filtering", () => {
  it("batches eligible leads and suppresses opted-out / unconfirmed / frequency-capped leads", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    process.env.SMS_DRY_RUN = "false";
    process.env.ARKESEL_API_KEY = "bulk-key";

    const recentSentAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(); // 2h ago
    const mock = createSmsMockSupabase(
      [
        { id: "l1", phone: "233200001001", opted_out: false, marketing_consent: true, consent_status: "granted" },
        { id: "l2", phone: "233200001002", opted_out: false, marketing_consent: true, consent_status: "granted" },
        { id: "l3", phone: "233200001003", opted_out: false, marketing_consent: true, consent_status: "granted" },
        { id: "l4-optout", phone: "233200001004", opted_out: true, marketing_consent: true, consent_status: "declined" },
        { id: "l5-legacy", phone: "233200001005", opted_out: false, marketing_consent: null, consent_status: "unknown" },
        { id: "l6-capped", phone: "233200001006", opted_out: false, marketing_consent: true, consent_status: "granted" },
      ],
      [
        {
          id: "m-recent",
          lead_id: "l6-capped",
          channel: "sms",
          direction: "outbound",
          purpose: "marketing",
          status: "sent",
          sent_at: recentSentAt,
        },
      ]
    );

    const batchesReceived: string[][] = [];
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body));
      batchesReceived.push(payload.recipients);
      return new Response(
        JSON.stringify({
          status: "success",
          data: payload.recipients.map((r: string, i: number) => ({ recipient: r, id: `ark_${batchesReceived.length}_${i}` })),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const summary = await sendBulkSms({
      leadIds: ["l1", "l2", "l3", "l4-optout", "l5-legacy", "l6-capped"],
      body: "Use PURE10 for 10% off raw Ghanaian honey!",
      purpose: "marketing",
      batchSize: 2,
      sb: mock.client,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(summary.ok).toBe(true);
    expect(summary.total).toBe(6);
    expect(summary.sent).toBe(3);
    expect(summary.suppressed).toBe(3);
    expect(summary.failed).toBe(0);
    expect(summary.batches).toBe(2);
    expect(batchesReceived).toEqual([
      ["233200001001", "233200001002"],
      ["233200001003"],
    ]);
  });
});
