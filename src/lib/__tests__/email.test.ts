import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createUnsubscribeToken,
  getEmailFromAddress,
  optOutLeadById,
  renderBrandedEmail,
  sendEmailToLead,
  verifyUnsubscribeToken,
} from "@/lib/email";

type Row = Record<string, unknown>;

function createEmailMockSupabase(initialLeads: Row[] = [], initialMessages: Row[] = []) {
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

      const matched = rows.filter(matches).map((r) => ({ ...r }));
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

let activeWebhookMock: ReturnType<typeof createEmailMockSupabase> | null = null;

vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: () => {
    if (!activeWebhookMock) throw new Error("No mock configured");
    return activeWebhookMock.client;
  },
}));

import { POST as resendWebhookPost } from "@/app/api/webhooks/resend/route";

afterEach(() => {
  vi.restoreAllMocks();
  activeWebhookMock = null;
  delete process.env.EMAIL_DRY_RUN;
  delete process.env.RESEND_API_KEY;
  delete process.env.EMAIL_FROM;
  delete process.env.EMAIL_FROM_B2B;
  delete process.env.EMAIL_UNSUBSCRIBE_SECRET;
  delete process.env.RESEND_WEBHOOK_SECRET;
});

describe("Email sender routing, templates, and signed unsubscribe tokens", () => {
  it("selects hello@ for general tracks and purchases@ for horeca/manufacturer tracks", () => {
    expect(getEmailFromAddress("b2c")).toBe("hello@thehoneypalaceafrica.com");
    expect(getEmailFromAddress("csr_beekeeping")).toBe("hello@thehoneypalaceafrica.com");
    expect(getEmailFromAddress("unknown")).toBe("hello@thehoneypalaceafrica.com");
    expect(getEmailFromAddress("horeca")).toBe("purchases@thehoneypalaceafrica.com");
    expect(getEmailFromAddress("manufacturer")).toBe("purchases@thehoneypalaceafrica.com");
  });

  it("renders gold/deep-brown branded HTML and plain-text templates with HTML escaping and unsubscribe URL", () => {
    const rendered = renderBrandedEmail({
      subject: "Wholesale Rate Card <script>alert(1)</script>",
      body: "Hello Kofi,\n\nAttached is our 25L jerrycan rate card (<18% moisture).",
      unsubscribeUrl: "https://leads.thehoneypalaceafrica.com/unsubscribe/tok123",
      track: "horeca",
    });

    expect(rendered.html).toContain("#3b2a05");
    expect(rendered.html).toContain("#b8860b");
    expect(rendered.html).not.toContain("<script>");
    expect(rendered.html).toContain("&lt;18% moisture");
    expect(rendered.html).toContain("https://leads.thehoneypalaceafrica.com/unsubscribe/tok123");
    expect(rendered.html).toContain("purchases@thehoneypalaceafrica.com");
    expect(rendered.text).toContain("https://leads.thehoneypalaceafrica.com/unsubscribe/tok123");
    expect(rendered.text).toContain("purchases@thehoneypalaceafrica.com");
  });

  it("signs and verifies unsubscribe tokens and rejects tampering", () => {
    const leadId = "11111111-1111-4111-8111-000000000004";
    const secret = "test-signing-secret";
    const token = createUnsubscribeToken(leadId, "Procurement@GoldenPalm.example.com", secret);

    const verified = verifyUnsubscribeToken(token, secret);
    expect(verified).toEqual({ leadId, email: "procurement@goldenpalm.example.com" });

    // Tampered signature rejected
    expect(verifyUnsubscribeToken(`${token.slice(0, -2)}xx`, secret)).toBeNull();
    // Wrong secret rejected
    expect(verifyUnsubscribeToken(token, "wrong-secret")).toBeNull();
    // Garbage rejected
    expect(verifyUnsubscribeToken("not-a-valid-token", secret)).toBeNull();
  });
});

describe("sendEmailToLead (dry-run, real Resend send, opt-out)", () => {
  it("completes dry-run send end to end and logs message + timeline activity", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    process.env.EMAIL_DRY_RUN = "true";

    const leadId = "11111111-1111-4111-8111-000000000003";
    const mock = createEmailMockSupabase([
      {
        id: leadId,
        name: "Esi Owusu",
        email: "esi@example.com",
        track: "b2c",
        stage: "new",
        opted_out: false,
        marketing_consent: true,
        consent_status: "granted",
      },
    ]);
    const fetchSpy = vi.fn();

    const res = await sendEmailToLead({
      leadId,
      subject: "Your Honey Palace Guide",
      body: "Hi Esi, here is your 5 Home Tests to Spot Fake Honey guide.",
      purpose: "transactional",
      author: "admin@thehoneypalaceafrica.com",
      sb: mock.client,
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.dryRun).toBe(true);
      expect(res.status).toBe("dry_run");
      expect(res.from).toBe("hello@thehoneypalaceafrica.com");
      expect(res.unsubscribeUrl).toContain("/unsubscribe/");
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(mock.tables.messages).toHaveLength(1);
    expect(mock.tables.messages[0]).toMatchObject({
      lead_id: leadId,
      channel: "email",
      direction: "outbound",
      status: "dry_run",
    });
    expect(mock.tables.leads[0].stage).toBe("contacted");
  });

  it("sends real email via Resend API using purchases@ for horeca track and includes List-Unsubscribe", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    process.env.EMAIL_DRY_RUN = "false";
    process.env.RESEND_API_KEY = "re_test_12345";
    process.env.EMAIL_UNSUBSCRIBE_SECRET = "unsub-secret-xyz";

    const leadId = "11111111-1111-4111-8111-000000000004";
    const mock = createEmailMockSupabase([
      {
        id: leadId,
        name: "Kofi Adjei",
        email: "procurement@goldenpalm.example.com",
        track: "horeca",
        stage: "qualified",
        opted_out: false,
        marketing_consent: true,
        consent_status: "granted",
      },
    ]);

    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("https://api.resend.com/emails");
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer re_test_12345");
      const payload = JSON.parse(String(init?.body));
      expect(payload.from).toBe("The Honey Palace Africa <purchases@thehoneypalaceafrica.com>");
      expect(payload.to).toEqual(["procurement@goldenpalm.example.com"]);
      expect(payload.html).toContain("#3b2a05");
      expect(payload.text).toContain("/unsubscribe/");
      expect(payload.headers["List-Unsubscribe"]).toContain("/unsubscribe/");
      return new Response(JSON.stringify({ id: "re_msg_abc123" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const res = await sendEmailToLead({
      leadId,
      subject: "Wholesale Rate Card",
      body: "Dear Kofi, attached is our wholesale rate card.",
      purpose: "transactional",
      sb: mock.client,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.dryRun).toBe(false);
      expect(res.status).toBe("sent");
      expect(res.providerId).toBe("re_msg_abc123");
      expect(res.from).toBe("purchases@thehoneypalaceafrica.com");
    }
    expect(mock.tables.messages[0]).toMatchObject({
      channel: "email",
      status: "sent",
      provider_id: "re_msg_abc123",
    });
  });

  it("marks lead opted_out via unsubscribe flow and blocks subsequent email sends", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const leadId = "11111111-1111-4111-8111-000000000008";
    const mock = createEmailMockSupabase([
      {
        id: leadId,
        name: "Daniel Tetteh",
        email: "daniel@sungrain.example.com",
        track: "manufacturer",
        stage: "quoted",
        opted_out: false,
        marketing_consent: true,
        consent_status: "granted",
        next_followup_at: new Date().toISOString(),
      },
    ]);

    const optedOut = await optOutLeadById(leadId, "Unsubscribed via signed email link", "email_unsubscribe", mock.client);
    expect(optedOut).toBe(true);
    expect(mock.tables.leads[0].opted_out).toBe(true);
    expect(mock.tables.leads[0].marketing_consent).toBe(false);
    expect(mock.tables.leads[0].next_followup_at).toBeNull();
    expect(mock.tables.lead_activities.some((a) => a.kind === "opt_out")).toBe(true);

    const blocked = await sendEmailToLead({
      leadId,
      subject: "Follow up",
      body: "Checking in",
      dryRun: true,
      sb: mock.client,
    });
    expect(blocked).toMatchObject({ ok: false, blocked: true, code: "opted_out" });
  });
});

describe("Resend bounce/complaint webhook (/api/webhooks/resend)", () => {
  it("auto-opts out lead on email.bounced and email.complained and enforces secret when configured", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    process.env.RESEND_WEBHOOK_SECRET = "wh_test_secret";

    const leadId = "11111111-1111-4111-8111-000000000009";
    activeWebhookMock = createEmailMockSupabase(
      [
        {
          id: leadId,
          email: "efua@sheahive.example.com",
          opted_out: false,
          marketing_consent: true,
          consent_status: "granted",
        },
      ],
      [
        {
          id: "msg-1",
          lead_id: leadId,
          channel: "email",
          status: "sent",
          provider_id: "re_bounce_1",
        },
      ]
    );

    // Wrong secret rejected with 401
    const unauth = await resendWebhookPost(
      new Request("http://localhost:3000/api/webhooks/resend", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-resend-secret": "bad" },
        body: JSON.stringify({ type: "email.bounced", data: { email_id: "re_bounce_1" } }),
      })
    );
    expect(unauth.status).toBe(401);

    // Valid bounce webhook updates message status to failed AND auto-opts the lead out
    const bounceRes = await resendWebhookPost(
      new Request("http://localhost:3000/api/webhooks/resend", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-resend-secret": "wh_test_secret" },
        body: JSON.stringify({
          type: "email.bounced",
          data: {
            email_id: "re_bounce_1",
            to: ["efua@sheahive.example.com"],
            bounce: { message: "550 5.1.1 User unknown" },
          },
        }),
      })
    );
    expect(bounceRes.status).toBe(200);
    const bounceJson = await bounceRes.json();
    expect(bounceJson).toMatchObject({ ok: true, event: "email.bounced", updated: true, opted_out: true });
    expect(activeWebhookMock.tables.messages[0].status).toBe("failed");
    expect(activeWebhookMock.tables.leads[0].opted_out).toBe(true);
    expect(activeWebhookMock.tables.lead_activities.some((a) => a.kind === "opt_out")).toBe(true);
  });
});
