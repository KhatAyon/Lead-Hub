import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CATALOGUE, formatGhsPesewas, formatPesewas } from "@/lib/catalogue";
import { BRAND_KNOWLEDGE } from "@/lib/knowledge";
import { draftProFormaCoverNote, setGeminiTestOverrides } from "@/lib/gemini";
import {
  calculatePercentDiscountPesewas,
  calculateQuoteTotals,
  createAndSendProForma,
  ghsToPesewas,
  renderPrintableQuoteHtml,
  signErpWebhookBody,
} from "@/lib/quotes";

type Row = Record<string, unknown>;

function createQuoteMockSupabase(initialLeads: Row[] = []) {
  const tables: {
    leads: Row[];
    quotes: Row[];
    lead_activities: Row[];
  } = {
    leads: initialLeads.map((l) => ({ ...l })),
    quotes: [],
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
  setGeminiTestOverrides(null);
  delete process.env.ERP_QUOTE_WEBHOOK_URL;
  delete process.env.ERP_QUOTE_WEBHOOK_SECRET;
});

describe("Single source of truth catalogue <-> knowledge.ts", () => {
  it("keeps BRAND_KNOWLEDGE prices strictly synchronised with CATALOGUE", () => {
    expect(CATALOGUE.length).toBe(13);
    expect(BRAND_KNOWLEDGE).toContain("250ml 25");
    expect(BRAND_KNOWLEDGE).toContain("1L 80 (bestseller)");
    expect(BRAND_KNOWLEDGE).toContain("25L jerrycan 1,500 (promo 1,380)");
    expect(BRAND_KNOWLEDGE).toContain("Artisanal Duo 121.50");
    expect(BRAND_KNOWLEDGE).toContain("Family Value Pack 265.50");
    expect(BRAND_KNOWLEDGE).toContain("Mega Family Bundle 535.50");
    expect(BRAND_KNOWLEDGE).toContain("Ultimate Honey Reserve 657.00");
  });
});

describe("Pesewa-exact quote math", () => {
  it("parses GHS strings and numbers to exact integer pesewas without float drift", () => {
    expect(ghsToPesewas("19.99")).toBe(1999);
    expect(ghsToPesewas("0.1") + ghsToPesewas("0.2")).toBe(30);
    expect(ghsToPesewas("265.50")).toBe(26550);
    expect(ghsToPesewas(121.5)).toBe(12150);
    expect(ghsToPesewas("1,234.565")).toBe(123457); // half-up
    expect(ghsToPesewas("1,234.564")).toBe(123456);
    expect(ghsToPesewas("")).toBe(0);
    expect(formatGhsPesewas(292725)).toBe("GHS 2,927.25");
    expect(formatPesewas(5)).toBe("0.05");
  });

  it("calculates multi-item subtotal, percentage discount, delivery, and total to the exact pesewa", () => {
    // 3 x Artisanal Duo (121.50 = 12150) = 36450
    // 1 x Family Value Pack (265.50 = 26550) = 26550
    // 2 x 25L Jerrycan promo (1,380.00 = 138000) = 276000
    // Subtotal = 339000 (GHS 3,390.00)
    // 15% EXPO15 discount = 50850 (GHS 508.50)
    // Net = 288150 (GHS 2,881.50)
    // Delivery = 45.75 (4575)
    // Grand total = 292725 (GHS 2,927.25)
    const calc = calculateQuoteTotals({
      items: [
        { sku: "bundle-artisanal-duo", quantity: 3 },
        { sku: "bundle-family-value", quantity: 1 },
        { sku: "honey-25l", quantity: 2, usePromoPrice: true },
      ],
      discountType: "percent",
      discountValue: "15",
      discountReason: "EXPO15 trade fair discount",
      deliveryMethod: "accra",
      deliveryFeeGhs: "45.75",
    });

    expect(calc.subtotalPesewas).toBe(339000);
    expect(calc.discountPesewas).toBe(50850);
    expect(calc.netSubtotalPesewas).toBe(288150);
    expect(calc.deliveryFeePesewas).toBe(4575);
    expect(calc.totalPesewas).toBe(292725);
    expect(calc.totalGhs).toBe(2927.25);
    expect(calc.subtotalPesewas - calc.discountPesewas + calc.deliveryFeePesewas).toBe(calc.totalPesewas);
  });

  it("handles half-up pesewa rounding on fractional percent discounts and fixed discounts accurately", () => {
    // 15% of 12150 = 1822.5 -> rounds half-up to 1823 pesewas (GHS 18.23)
    expect(calculatePercentDiscountPesewas(12150, 1500)).toBe(1823);

    const percentQuote = calculateQuoteTotals({
      items: [{ sku: "bundle-artisanal-duo", quantity: 1 }],
      discountType: "percent",
      discountValue: 15,
      discountReason: "EXPO15",
      deliveryMethod: "pickup",
      deliveryFeeGhs: "50.00", // forced to 0 for pickup
    });
    expect(percentQuote.discountPesewas).toBe(1823);
    expect(percentQuote.deliveryFeePesewas).toBe(0);
    expect(percentQuote.totalPesewas).toBe(12150 - 1823); // 10327 = GHS 103.27

    const fixedQuote = calculateQuoteTotals({
      items: [{ sku: "honey-1l", quantity: 3 }], // 24000
      discountType: "fixed",
      discountValue: "19.99", // 1999
      discountReason: "Loyalty credit",
      deliveryMethod: "nationwide",
      deliveryFeeGhs: "30.01", // 3001
    });
    expect(fixedQuote.discountPesewas).toBe(1999);
    expect(fixedQuote.deliveryFeePesewas).toBe(3001);
    expect(fixedQuote.totalPesewas).toBe(25002); // GHS 250.02 exact!
  });

  it("validates discount reason, unknown SKU, negative/excess amounts, and fractional quantities", () => {
    expect(() =>
      calculateQuoteTotals({
        items: [{ sku: "honey-1l", quantity: 1 }],
        discountType: "percent",
        discountValue: 10,
        discountReason: "",
      })
    ).toThrow("discount reason is required");

    expect(() =>
      calculateQuoteTotals({
        items: [{ sku: "honey-1l", quantity: 1 }],
        discountType: "fixed",
        discountValue: "999.00",
        discountReason: "Too big",
      })
    ).toThrow("cannot exceed");

    expect(() =>
      calculateQuoteTotals({
        items: [{ sku: "fake-sku", quantity: 1 }],
      })
    ).toThrow("Unknown catalogue SKU");

    expect(() =>
      calculateQuoteTotals({
        items: [{ sku: "honey-1l", quantity: 1.5 }],
      })
    ).toThrow("whole number");

    expect(() => ghsToPesewas("-5.00")).toThrow("cannot be negative");
  });
});

describe("createAndSendProForma (ERP webhook + HTML fallback + lead timeline)", () => {
  it("rejects creating a pro-forma when lead is not in stage quoted", async () => {
    const leadId = "11111111-1111-4111-8111-111111111111";
    const mock = createQuoteMockSupabase([{ id: leadId, name: "Ama", stage: "qualified" }]);

    await expect(
      createAndSendProForma({
        leadId,
        quoteInput: { items: [{ sku: "honey-1l", quantity: 2 }] },
        sb: mock.client,
      })
    ).rejects.toThrow('stage "quoted"');
  });

  it("pushes signed quote to Inventory ERP webhook, stores quote ID & Paystack link on lead, and logs to timeline", async () => {
    const leadId = "22222222-2222-4222-8222-222222222222";
    const mock = createQuoteMockSupabase([
      {
        id: leadId,
        name: "Kofi Mensah",
        company: "Labadi Bistro",
        phone: "233244555666",
        email: "kofi@labadibistro.example.com",
        location: "Labadi, Accra",
        track: "horeca",
        stage: "quoted",
      },
    ]);

    const captured: { url?: string; headers?: Record<string, string>; body?: string } = {};
    const fakeFetch: typeof fetch = vi.fn(async (url, init) => {
      captured.url = String(url);
      captured.headers = (init?.headers || {}) as Record<string, string>;
      captured.body = String(init?.body || "");
      return new Response(
        JSON.stringify({
          quote_id: "ERP-Q-9001",
          paystack_url: "https://paystack.com/pay/hp-erp-9001",
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    const result = await createAndSendProForma({
      leadId,
      quoteInput: {
        items: [{ sku: "honey-25l", quantity: 2, usePromoPrice: true }],
        discountType: "percent",
        discountValue: 10,
        discountReason: "WELCOME10",
        deliveryMethod: "accra",
        deliveryFeeGhs: "50.00",
      },
      coverNote: "Thank you for partnering with The Honey Palace Africa.",
      author: "sales@thehoneypalaceafrica.com",
      sb: mock.client,
      fetchImpl: fakeFetch,
      webhookUrlOverride: "https://erp.example.com/api/quotes",
      webhookSecretOverride: "erp_shared_secret",
    });

    // 2 x 138000 = 276000; 10% = 27600; net = 248400; + 5000 delivery = 253400 (GHS 2,534.00)
    expect(result.mode).toBe("erp_webhook");
    expect(result.erpQuoteId).toBe("ERP-Q-9001");
    expect(result.paystackUrl).toBe("https://paystack.com/pay/hp-erp-9001");
    expect(result.calculated.totalPesewas).toBe(253400);

    // Webhook signature verified
    expect(captured.url).toBe("https://erp.example.com/api/quotes");
    expect(captured.headers?.["X-Webhook-Secret"]).toBe("erp_shared_secret");
    expect(captured.headers?.["X-HoneyPalace-Signature"]).toBe(
      signErpWebhookBody(captured.body || "", "erp_shared_secret")
    );

    // Stored on lead record
    expect(mock.tables.leads[0].latest_quote_id).toBe("ERP-Q-9001");
    expect(mock.tables.leads[0].latest_quote_paystack_url).toBe("https://paystack.com/pay/hp-erp-9001");
    expect(mock.tables.leads[0].latest_quote_total_pesewas).toBe(253400);
    expect(mock.tables.leads[0].est_value_ghs).toBe(2534);

    // Saved in quotes table & lead timeline
    expect(mock.tables.quotes).toHaveLength(1);
    expect(mock.tables.lead_activities).toHaveLength(1);
    expect(mock.tables.lead_activities[0].kind).toBe("proforma_quote");
    expect(String(mock.tables.lead_activities[0].body)).toContain("ERP-Q-9001");
    expect(String(mock.tables.lead_activities[0].body)).toContain("GHS 2,534.00");
    expect(String(mock.tables.lead_activities[0].body)).toContain("https://paystack.com/pay/hp-erp-9001");
  });

  it("falls back to printable PDF-ready HTML when ERP webhook is not configured and escapes untrusted HTML", async () => {
    const leadId = "33333333-3333-4333-8333-333333333333";
    const mock = createQuoteMockSupabase([
      {
        id: leadId,
        name: "Esi <script>alert(1)</script> Owusu",
        company: "Accra Sweets",
        phone: "233501112222",
        track: "b2c",
        stage: "quoted",
      },
    ]);

    const result = await createAndSendProForma({
      leadId,
      quoteInput: {
        items: [{ sku: "bundle-family-value", quantity: 2 }],
        deliveryMethod: "pickup",
      },
      coverNote: "Enjoy 100% pure honey! <img src=x onerror=alert(1)>",
      sb: mock.client,
      webhookUrlOverride: "",
    });

    expect(result.mode).toBe("html_fallback");
    expect(result.erpQuoteId).toBeNull();
    expect(result.paystackUrl).toBeNull();
    expect(result.calculated.totalPesewas).toBe(53100); // 2 x 26550 = GHS 531.00
    expect(mock.tables.leads[0].latest_quote_id).toBe(result.quoteNumber);
    expect(mock.tables.lead_activities[0].kind).toBe("proforma_quote");

    // Printable HTML contains @media print, exact formatted total, and properly escaped HTML
    expect(result.printableHtml).toContain("@media print");
    expect(result.printableHtml).toContain("GHS 531.00");
    expect(result.printableHtml).toContain("Family Value Pack");
    expect(result.printableHtml).not.toContain("<script>");
    expect(result.printableHtml).not.toContain("<img src=x");
    expect(result.printableHtml).toContain("&lt;script&gt;");

    // Standalone renderer smoke check
    const rendered = renderPrintableQuoteHtml({
      quoteNumber: "HP-PF-20260601-ABCD",
      issuedAt: "2026-06-01T10:00:00Z",
      validUntil: "2026-06-15T10:00:00Z",
      lead: { name: "Test Buyer" },
      calculated: result.calculated,
    });
    expect(rendered).toContain("HP-PF-20260601-ABCD");
  });
});

describe("Gemini draftProFormaCoverNote", () => {
  it("returns validated AI cover note and falls back safely on Gemini outage", async () => {
    setGeminiTestOverrides({
      logAiCall: () => {},
      generate: async () => ({
        text: JSON.stringify({
          cover_note:
            "Dear Kofi, thank you for choosing The Honey Palace Africa. Your pro-forma totals GHS 2,534.00 for FDA, GSA, and Halal certified raw Ghanaian honey. Kindly confirm via Paystack or WhatsApp (+233 50 260 6270) for same-day Accra delivery.",
        }),
      }),
    });

    const okDraft = await draftProFormaCoverNote({
      lead: { name: "Kofi", company: "Labadi Bistro", track: "horeca" },
      items: [{ name: "25L Jerrycan Raw Honey", quantity: 2, unitPriceGhs: 1380, lineTotalGhs: 2760 }],
      subtotalFormatted: "GHS 2,760.00",
      discountFormatted: "GHS 276.00",
      discountReason: "WELCOME10",
      deliveryLabel: "Greater Accra Delivery",
      deliveryFeeFormatted: "GHS 50.00",
      totalFormatted: "GHS 2,534.00",
    });
    expect(okDraft.ai_unavailable).toBeUndefined();
    expect(okDraft.cover_note).toContain("GHS 2,534.00");

    // Simulate outage -> safe fallback
    setGeminiTestOverrides({
      baseBackoffMs: 0,
      logAiCall: () => {},
      generate: async () => {
        const err = new Error("503 unavailable") as Error & { status?: number };
        err.status = 503;
        throw err;
      },
    });
    const fallback = await draftProFormaCoverNote({
      lead: { name: "Kofi" },
      items: [{ name: "1L Raw Honey", quantity: 1, unitPriceGhs: 80, lineTotalGhs: 80 }],
      subtotalFormatted: "GHS 80.00",
      deliveryLabel: "Pickup",
      deliveryFeeFormatted: "GHS 0.00",
      totalFormatted: "GHS 80.00",
    });
    expect(fallback.ai_unavailable).toBe(true);
    expect(fallback.cover_note).toContain("GHS 80.00");
  });
});
