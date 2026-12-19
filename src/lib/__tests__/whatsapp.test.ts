import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

function createWhatsAppMockSupabase(seed: {
  leads?: Row[];
  messages?: Row[];
  sequence_enrollments?: Row[];
} = {}) {
  const tables: {
    leads: Row[];
    messages: Row[];
    lead_activities: Row[];
    sequence_enrollments: Row[];
    sequences: Row[];
    sequence_steps: Row[];
  } = {
    leads: (seed.leads || []).map((r) => ({ ...r })),
    messages: (seed.messages || []).map((r) => ({ ...r })),
    lead_activities: [],
    sequence_enrollments: (seed.sequence_enrollments || []).map((r) => ({ ...r })),
    sequences: [],
    sequence_steps: [],
  };

  function makeBuilder(table: keyof typeof tables) {
    let op: "select" | "insert" | "update" = "select";
    let payload: Row | null = null;
    const predicates: Array<(r: Row) => boolean> = [];

    const execute = async () => {
      const rows = tables[table];
      const matches = (r: Row) => predicates.every((fn) => fn(r));

      if (op === "insert") {
        const record: Row = {
          id: `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, "0")}`,
          created_at: new Date().toISOString(),
          unread_inbound_count: table === "leads" ? 0 : undefined,
          opted_out: table === "leads" ? false : undefined,
          tags: table === "leads" ? [] : undefined,
          stage: table === "leads" ? "new" : undefined,
          ...payload,
        };
        rows.push(record);
        return { data: { ...record }, error: null };
      }

      if (op === "update") {
        const matched = rows.filter(matches);
        for (const row of matched) Object.assign(row, payload);
        return { data: matched.length === 1 ? { ...matched[0] } : matched.map((r) => ({ ...r })), error: null };
      }

      return { data: rows.filter(matches).map((r) => ({ ...r })), error: null };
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
      is(col: string, val: unknown) {
        predicates.push((r) => (r[col] ?? null) === val);
        return builder;
      },
      gt(col: string, val: number) {
        predicates.push((r) => Number(r[col] || 0) > val);
        return builder;
      },
      order() {
        return builder;
      },
      limit() {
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

let activeMock: ReturnType<typeof createWhatsAppMockSupabase> | null = null;

vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: () => {
    if (!activeMock) throw new Error("No WhatsApp mock Supabase configured");
    return activeMock.client;
  },
}));

vi.mock("@/lib/gemini", () => ({
  qualifyLead: vi.fn(async () => ({
    track: "horeca",
    score: 82,
    temperature: "hot",
    est_value_ghs: 12000,
    summary: "Boutique hotel in Accra asking for 20kg raw honey buckets.",
    next_action: "Send HoReCa rate card and offer sample kit.",
    reasons: ["High volume bulk inquiry", "Hospitality buyer in Accra"],
    suggested_tags: ["hotel", "bulk"],
  })),
  draftFollowUp: vi.fn(async () => ({
    body: "Akwaaba! Thanks for messaging The Honey Palace Africa. Our FDA/GSA/Halal-certified raw honey is available in bulk buckets for HoReCa partners — shall I send our current rate card?",
  })),
}));

import {
  isWithinWhatsApp24hWindow,
  processWhatsAppWebhook,
  sendWhatsAppToLead,
  verifyWhatsAppChallenge,
  verifyWhatsAppSignature,
} from "@/lib/whatsapp";
import { GET as whatsappWebhookGet, POST as whatsappWebhookPost } from "@/app/api/webhooks/whatsapp/route";

function signPayload(rawBody: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody, "utf8").digest("hex")}`;
}

function buildInboundWebhook(opts: {
  wamid: string;
  from: string;
  name?: string;
  text: string;
  timestamp?: string;
}) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "WABA_1",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              contacts: opts.name ? [{ wa_id: opts.from, profile: { name: opts.name } }] : [],
              messages: [
                {
                  id: opts.wamid,
                  from: opts.from,
                  timestamp: opts.timestamp || String(Math.floor(Date.now() / 1000)),
                  type: "text",
                  text: { body: opts.text },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

afterEach(() => {
  vi.clearAllMocks();
  activeMock = null;
  delete process.env.WHATSAPP_ENABLED;
  delete process.env.WHATSAPP_DRY_RUN;
  delete process.env.WHATSAPP_VERIFY_TOKEN;
  delete process.env.WHATSAPP_APP_SECRET;
  delete process.env.WHATSAPP_ACCESS_TOKEN;
  delete process.env.WHATSAPP_PHONE_NUMBER_ID;
  delete process.env.WHATSAPP_DEFAULT_TEMPLATE;
});

describe("WhatsApp verification & 24-hour window", () => {
  it("verifies Meta GET challenge token correctly", () => {
    const okParams = new URLSearchParams({
      "hub.mode": "subscribe",
      "hub.verify_token": "hp_verify_123",
      "hub.challenge": "99887766",
    });
    expect(verifyWhatsAppChallenge(okParams, "hp_verify_123")).toBe("99887766");
    expect(verifyWhatsAppChallenge(okParams, "wrong_token")).toBeNull();

    const badMode = new URLSearchParams({
      "hub.mode": "unsubscribe",
      "hub.verify_token": "hp_verify_123",
      "hub.challenge": "99887766",
    });
    expect(verifyWhatsAppChallenge(badMode, "hp_verify_123")).toBeNull();
  });

  it("verifies X-Hub-Signature-256 HMAC signatures", () => {
    const body = JSON.stringify({ hello: "world" });
    const sig = signPayload(body, "app_secret_xyz");
    expect(verifyWhatsAppSignature(body, sig, "app_secret_xyz")).toBe(true);
    expect(verifyWhatsAppSignature(body, "sha256=deadbeef", "app_secret_xyz")).toBe(false);
    expect(verifyWhatsAppSignature(body + " ", sig, "app_secret_xyz")).toBe(false);
    expect(verifyWhatsAppSignature(body, null, "app_secret_xyz")).toBe(false);
  });

  it("evaluates the 24-hour customer service window accurately", () => {
    const now = new Date("2026-06-15T12:00:00Z");
    expect(isWithinWhatsApp24hWindow("2026-06-15T10:00:00Z", now)).toBe(true);
    expect(isWithinWhatsApp24hWindow("2026-06-14T12:00:00Z", now)).toBe(true);
    expect(isWithinWhatsApp24hWindow("2026-06-14T11:59:59Z", now)).toBe(false);
    expect(isWithinWhatsApp24hWindow(null, now)).toBe(false);
  });
});

describe("WhatsApp webhook route feature flag & auth", () => {
  it("returns 503 when WHATSAPP_ENABLED is not enabled", async () => {
    const getRes = await whatsappWebhookGet(
      new Request("https://example.com/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=t&hub.challenge=123")
    );
    expect(getRes.status).toBe(503);

    const postRes = await whatsappWebhookPost(
      new Request("https://example.com/api/webhooks/whatsapp", {
        method: "POST",
        body: "{}",
      })
    );
    expect(postRes.status).toBe(503);
  });

  it("handles GET verify challenge when enabled", async () => {
    process.env.WHATSAPP_ENABLED = "true";
    process.env.WHATSAPP_VERIFY_TOKEN = "secret-verify-token";

    const okRes = await whatsappWebhookGet(
      new Request(
        "https://example.com/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=secret-verify-token&hub.challenge=chal_42"
      )
    );
    expect(okRes.status).toBe(200);
    expect(await okRes.text()).toBe("chal_42");

    const badRes = await whatsappWebhookGet(
      new Request(
        "https://example.com/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=chal_42"
      )
    );
    expect(badRes.status).toBe(403);
  });

  it("rejects POST with invalid HMAC signature", async () => {
    process.env.WHATSAPP_ENABLED = "true";
    process.env.WHATSAPP_APP_SECRET = "my-app-secret";
    activeMock = createWhatsAppMockSupabase();

    const res = await whatsappWebhookPost(
      new Request("https://example.com/api/webhooks/whatsapp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": "sha256=invalid",
        },
        body: JSON.stringify({ object: "whatsapp_business_account", entry: [] }),
      })
    );
    expect(res.status).toBe(401);
  });
});

describe("Simulated WhatsApp webhook processing", () => {
  it("creates a new lead from an unknown phone, stores unread inbound message, scores, and drafts AI reply for /inbox", async () => {
    process.env.WHATSAPP_ENABLED = "true";
    process.env.WHATSAPP_APP_SECRET = "test_secret_123";
    activeMock = createWhatsAppMockSupabase();

    const payload = buildInboundWebhook({
      wamid: "wamid.HBgLMjMzMjQ0NTU2Njc3",
      from: "+233244556677",
      name: "Ama Mensah",
      text: "Hello, we run a boutique hotel in Osu and need 20kg raw honey monthly.",
    });
    const raw = JSON.stringify(payload);

    const res = await whatsappWebhookPost(
      new Request("https://example.com/api/webhooks/whatsapp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signPayload(raw, "test_secret_123"),
        },
        body: raw,
      })
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean; created: number; updated: number; processed: number };
    expect(json.ok).toBe(true);
    expect(json.created).toBe(1);
    expect(json.processed).toBe(1);

    // Lead created with normalised phone, source "whatsapp", unread count for /inbox, score, and AI suggested reply
    expect(activeMock.tables.leads).toHaveLength(1);
    const lead = activeMock.tables.leads[0];
    expect(lead.phone).toBe("233244556677");
    expect(lead.source).toBe("whatsapp");
    expect(lead.name).toBe("Ama Mensah");
    expect(lead.unread_inbound_count).toBe(1);
    expect(lead.last_contacted_at).toBeTruthy();
    expect(lead.last_inbound_at).toBeTruthy();
    expect(lead.track).toBe("horeca");
    expect(lead.score).toBe(82);
    expect(String(lead.ai_suggested_reply)).toContain("Honey Palace Africa");

    // Inbound message saved unread so /inbox displays it
    expect(activeMock.tables.messages).toHaveLength(1);
    expect(activeMock.tables.messages[0].channel).toBe("whatsapp");
    expect(activeMock.tables.messages[0].direction).toBe("inbound");
    expect(activeMock.tables.messages[0].read_at).toBeNull();
    expect(activeMock.tables.messages[0].provider_id).toBe("wamid.HBgLMjMzMjQ0NTU2Njc3");
  });

  it("matches existing lead by normalised phone, increments unread count, pauses active sequence, and deduplicates retries", async () => {
    const existingLeadId = "11111111-1111-4111-8111-111111111111";
    const mock = createWhatsAppMockSupabase({
      leads: [
        {
          id: existingLeadId,
          name: "Kwame Boateng",
          phone: "233201234567",
          source: "website_form",
          stage: "contacted",
          track: "horeca",
          score: 55,
          temperature: "warm",
          opted_out: false,
          unread_inbound_count: 1,
        },
      ],
      sequence_enrollments: [
        {
          id: "22222222-2222-4222-8222-222222222222",
          lead_id: existingLeadId,
          sequence_id: "33333333-3333-4333-8333-333333333333",
          step: 1,
          status: "active",
        },
      ],
    });

    const payload = buildInboundWebhook({
      wamid: "wamid.EXISTING_MSG_1",
      from: "0201234567",
      text: "Can you deliver samples to Airport Residential tomorrow?",
    });

    const first = await processWhatsAppWebhook(payload, { sb: mock.client });
    expect(first.created).toBe(0);
    expect(first.updated).toBe(1);
    expect(mock.tables.leads).toHaveLength(1);
    expect(mock.tables.leads[0].unread_inbound_count).toBe(2);
    expect(mock.tables.leads[0].ai_suggested_reply).toBeTruthy();

    // Active nurture sequence paused (not deleted, ready for staff to resume if needed)
    expect(mock.tables.sequence_enrollments[0].status).toBe("paused");
    expect(mock.tables.lead_activities.some((a) => a.kind === "sequence_paused")).toBe(true);

    // Duplicate delivery with same wamid is safely ignored
    const retry = await processWhatsAppWebhook(payload, { sb: mock.client });
    expect(retry.processed).toBe(0);
    expect(mock.tables.messages).toHaveLength(1);
    expect(mock.tables.leads[0].unread_inbound_count).toBe(2);
  });

  it("handles STOP keyword by opting out and halting sequences, and processes delivery statuses", async () => {
    const existingLeadId = "44444444-4444-4444-8444-444444444444";
    const mock = createWhatsAppMockSupabase({
      leads: [
        {
          id: existingLeadId,
          name: "Efua Sarpong",
          phone: "233551112222",
          source: "website_form",
          stage: "new",
          opted_out: false,
          unread_inbound_count: 0,
        },
      ],
      messages: [
        {
          id: "55555555-5555-4555-8555-555555555555",
          lead_id: existingLeadId,
          channel: "whatsapp",
          direction: "outbound",
          status: "sent",
          provider_id: "wamid.OUTBOUND_1",
        },
      ],
      sequence_enrollments: [
        {
          id: "66666666-6666-4666-8666-666666666666",
          lead_id: existingLeadId,
          sequence_id: "33333333-3333-4333-8333-333333333333",
          step: 0,
          status: "active",
        },
      ],
    });

    const res = await processWhatsAppWebhook(
      {
        object: "whatsapp_business_account",
        entry: [
          {
            changes: [
              {
                value: {
                  statuses: [{ id: "wamid.OUTBOUND_1", status: "delivered" }],
                  messages: [
                    {
                      id: "wamid.STOP_MSG",
                      from: "233551112222",
                      type: "text",
                      text: { body: "STOP" },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
      { sb: mock.client }
    );

    expect(res.statuses).toBe(1);
    expect(res.optedOut).toBe(1);
    expect(mock.tables.messages[0].status).toBe("delivered");
    expect(mock.tables.leads[0].opted_out).toBe(true);
    expect(mock.tables.sequence_enrollments[0].status).toBe("stopped");
  });
});

describe("sendWhatsAppToLead (24h window vs template & feature flag)", () => {
  it("blocks sending when WHATSAPP_ENABLED is false", async () => {
    const mock = createWhatsAppMockSupabase();
    const res = await sendWhatsAppToLead({
      leadId: "11111111-1111-4111-8111-111111111111",
      body: "Hello",
      sb: mock.client,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("disabled");
  });

  it("sends free-form text inside the 24h window and clears unread inbox state", async () => {
    process.env.WHATSAPP_ENABLED = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "meta_token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "100200300";

    const now = new Date("2026-06-15T12:00:00Z");
    const leadId = "77777777-7777-4777-8777-777777777777";
    const mock = createWhatsAppMockSupabase({
      leads: [
        {
          id: leadId,
          phone: "233244000111",
          stage: "new",
          opted_out: false,
          marketing_consent: true,
          consent_status: "granted",
          last_inbound_at: "2026-06-15T10:30:00Z",
          unread_inbound_count: 2,
          ai_suggested_reply: "Draft reply",
        },
      ],
      messages: [
        {
          id: "88888888-8888-4888-8888-888888888888",
          lead_id: leadId,
          channel: "whatsapp",
          direction: "inbound",
          read_at: null,
        },
      ],
    });

    const sentPayloads: Array<Record<string, unknown>> = [];
    const fakeFetch: typeof fetch = vi.fn(async (_url, init) => {
      sentPayloads.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
      return new Response(JSON.stringify({ messages: [{ id: "wamid.SENT_TEXT_1" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const res = await sendWhatsAppToLead({
      leadId,
      body: "Hi! Sending over our HoReCa rate card now.",
      now,
      sb: mock.client,
      fetchImpl: fakeFetch,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.usedTemplate).toBe(false);
      expect(res.templateName).toBeNull();
      expect(res.providerId).toBe("wamid.SENT_TEXT_1");
    }
    expect(sentPayloads[0]?.type).toBe("text");
    expect(mock.tables.leads[0].unread_inbound_count).toBe(0);
    expect(mock.tables.leads[0].ai_suggested_reply).toBeNull();
    expect(mock.tables.leads[0].stage).toBe("contacted");
    expect(mock.tables.messages[0].read_at).toBeTruthy();
  });

  it("automatically sends a template message when outside the 24h window", async () => {
    process.env.WHATSAPP_ENABLED = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "meta_token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "100200300";
    process.env.WHATSAPP_DEFAULT_TEMPLATE = "honey_palace_followup";

    const now = new Date("2026-06-15T12:00:00Z");
    const leadId = "99999999-9999-4999-8999-999999999999";
    const mock = createWhatsAppMockSupabase({
      leads: [
        {
          id: leadId,
          phone: "233244000222",
          stage: "contacted",
          opted_out: false,
          marketing_consent: null,
          consent_status: "unknown",
          last_inbound_at: "2026-06-12T08:00:00Z", // > 24h ago
        },
      ],
    });

    const sentPayloads: Array<Record<string, unknown>> = [];
    const fakeFetch: typeof fetch = vi.fn(async (_url, init) => {
      sentPayloads.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
      return new Response(JSON.stringify({ messages: [{ id: "wamid.SENT_TPL_1" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const res = await sendWhatsAppToLead({
      leadId,
      body: "Checking in on your sample kit request.",
      now,
      sb: mock.client,
      fetchImpl: fakeFetch,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.usedTemplate).toBe(true);
      expect(res.templateName).toBe("honey_palace_followup");
    }
    expect(sentPayloads[0]?.type).toBe("template");
    expect((sentPayloads[0]?.template as { name?: string })?.name).toBe("honey_palace_followup");
    expect(mock.tables.messages[0].template_name).toBe("honey_palace_followup");
  });

  it("suppresses outbound WhatsApp for opted-out leads", async () => {
    process.env.WHATSAPP_ENABLED = "true";
    process.env.WHATSAPP_DRY_RUN = "true";
    const leadId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const mock = createWhatsAppMockSupabase({
      leads: [{ id: leadId, phone: "233244000333", opted_out: true }],
    });

    const res = await sendWhatsAppToLead({
      leadId,
      body: "Should never send",
      sb: mock.client,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("opted_out");
    expect(mock.tables.messages).toHaveLength(0);
  });
});
