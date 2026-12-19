import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import {
  buildTouchAttributionPatch,
  describeScoreCorrelation,
  extractPromoCodes,
  formatResponseMinutes,
  normaliseAttributionPath,
} from "@/lib/attribution";
import { upsertLead } from "@/lib/leads";
import { createAndSendProForma } from "@/lib/quotes";

type Row = Record<string, unknown>;

function createAttributionMockSupabase(initialLeads: Row[] = []) {
  const tables: {
    leads: Row[];
    lead_activities: Row[];
    lead_promo_usages: Row[];
    quotes: Row[];
    sequence_enrollments: Row[];
  } = {
    leads: initialLeads.map((l) => ({ ...l })),
    lead_activities: [],
    lead_promo_usages: [],
    quotes: [],
    sequence_enrollments: [],
  };

  function makeBuilder(table: keyof typeof tables) {
    let op: "select" | "insert" | "update" | "upsert" = "select";
    let payload: Row | null = null;
    const predicates: Array<(r: Row) => boolean> = [];

    const execute = async () => {
      const rows = tables[table];
      const matches = (r: Row) => predicates.every((fn) => fn(r));

      if (op === "insert") {
        const record: Row = {
          id: `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, "0")}`,
          created_at: new Date().toISOString(),
          stage: table === "leads" ? "new" : undefined,
          track: table === "leads" ? "unknown" : undefined,
          tags: table === "leads" ? [] : undefined,
          promo_codes: table === "leads" ? [] : undefined,
          opted_out: table === "leads" ? false : undefined,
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

      if (op === "upsert") {
        const existing = rows.find(
          (r) =>
            r.lead_id === payload?.lead_id &&
            r.promo_code === payload?.promo_code &&
            r.context === payload?.context &&
            r.reference_id === payload?.reference_id
        );
        if (existing) {
          Object.assign(existing, payload);
          return { data: { ...existing }, error: null };
        }
        const record: Row = {
          id: `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, "0")}`,
          ...payload,
        };
        rows.push(record);
        return { data: { ...record }, error: null };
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
      upsert(data: Row) {
        op = "upsert";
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

describe("Attribution helpers", () => {
  it("extracts only verified promo codes (WELCOME10, PURE10, EXPO15) case-insensitively", () => {
    expect(extractPromoCodes("Use welcome10 for first order and FAKE90")).toEqual(["WELCOME10"]);
    expect(extractPromoCodes("PURE10 applied", "Also attended expo15")).toEqual(["PURE10", "EXPO15"]);
    expect(extractPromoCodes("No discount here")).toEqual([]);
  });

  it("sanitises attribution paths and rejects dangerous URI schemes", () => {
    expect(normaliseAttributionPath("/refill?utm_campaign=qr-refill-honey-1l")).toBe(
      "/refill?utm_campaign=qr-refill-honey-1l"
    );
    expect(normaliseAttributionPath("https://instagram.com/honeypalace")).toBe("https://instagram.com/honeypalace");
    expect(normaliseAttributionPath("javascript:alert(1)")).toBeNull();
  });

  it("formats response minutes and describes score correlation clearly", () => {
    expect(formatResponseMinutes(null)).toBe("—");
    expect(formatResponseMinutes(0.4)).toBe("< 1m");
    expect(formatResponseMinutes(14)).toBe("14m");
    expect(formatResponseMinutes(135)).toBe("2h 15m");
    expect(formatResponseMinutes(2880)).toBe("2.0d");

    expect(describeScoreCorrelation(0.65, 40)).toContain("Strong positive");
    expect(describeScoreCorrelation(0.32, 20)).toContain("Moderate positive");
    expect(describeScoreCorrelation(0.1, 20)).toContain("Weak positive");
    expect(describeScoreCorrelation(-0.05, 20)).toContain("recalibration");
    expect(describeScoreCorrelation(0.8, 3)).toContain("at least 5 closed");
  });

  it("preserves first-touch while updating last-touch attribution", () => {
    const first = buildTouchAttributionPatch({
      existing: null,
      utmSource: "instagram",
      utmMedium: "social",
      utmCampaign: "landing-purity-guide",
      landingPage: "/purity-guide",
      referrer: "https://instagram.com/",
      nowIso: "2026-06-01T10:00:00Z",
    });
    expect(first.first_touch_utm_campaign).toBe("landing-purity-guide");
    expect(first.last_touch_utm_campaign).toBe("landing-purity-guide");

    const second = buildTouchAttributionPatch({
      existing: first,
      utmSource: "bottle_label",
      utmMedium: "qr",
      utmCampaign: "qr-refill-honey-1l",
      landingPage: "/refill?sku=honey-1l",
      referrer: null,
      nowIso: "2026-06-20T12:00:00Z",
    });
    // First-touch untouched
    expect(second.first_touch_utm_campaign).toBeUndefined();
    expect(second.first_touch_landing_page).toBeUndefined();
    // Last-touch updated
    expect(second.last_touch_utm_source).toBe("bottle_label");
    expect(second.last_touch_utm_campaign).toBe("qr-refill-honey-1l");
    expect(second.last_touch_landing_page).toBe("/refill?sku=honey-1l");
  });
});

describe("End-to-end first/last-touch and promo code attribution", () => {
  it("stores first-touch on creation, updates last-touch on repeat capture, and links promo codes from orders and quotes", async () => {
    const mock = createAttributionMockSupabase();

    // 1st touch: Purity guide landing page with WELCOME10
    const first = await upsertLead(
      {
        name: "Yaa Mensah",
        phone: "0244556677",
        source: "lead_magnet",
        track: "b2c",
        interest: "Free purity guide + WELCOME10",
        utm_source: "instagram",
        utm_medium: "social",
        utm_campaign: "landing-purity-guide",
        landing_page: "/purity-guide?utm_source=instagram",
        referrer: "https://l.instagram.com/",
      },
      { score: false, sb: mock.client }
    );

    expect(first.lead.first_touch_utm_campaign).toBe("landing-purity-guide");
    expect(first.lead.first_touch_landing_page).toBe("/purity-guide?utm_source=instagram");
    expect(first.lead.first_touch_referrer).toBe("https://l.instagram.com/");
    expect(first.lead.last_touch_utm_campaign).toBe("landing-purity-guide");
    expect(first.lead.promo_codes).toEqual(["WELCOME10"]);
    expect(mock.tables.lead_promo_usages).toHaveLength(1);
    expect(mock.tables.lead_promo_usages[0].promo_code).toBe("WELCOME10");

    // 2nd touch: QR bottle refill order mentioning PURE10
    const second = await upsertLead(
      {
        phone: "+233244556677",
        source: "qr_refill",
        utm_source: "bottle_label",
        utm_medium: "qr",
        utm_campaign: "qr-refill-honey-1l",
        landing_page: "/refill?sku=honey-1l",
        promo_code: "PURE10",
        order_value_ghs: 72,
        order_reference_id: "ORD-1001",
      },
      { score: false, sb: mock.client }
    );

    expect(second.isNew).toBe(false);
    // First touch preserved!
    expect(second.lead.first_touch_utm_campaign).toBe("landing-purity-guide");
    expect(second.lead.first_touch_landing_page).toBe("/purity-guide?utm_source=instagram");
    // Last touch updated!
    expect(second.lead.last_touch_utm_campaign).toBe("qr-refill-honey-1l");
    expect(second.lead.last_touch_landing_page).toBe("/refill?sku=honey-1l");
    expect(second.lead.promo_codes).toEqual(["WELCOME10", "PURE10"]);

    // 3rd touch: Pro-forma quote in stage "quoted" using EXPO15
    mock.tables.leads[0].stage = "quoted";
    await createAndSendProForma({
      leadId: String(first.lead.id),
      quoteInput: {
        items: [{ sku: "honey-25l", quantity: 1 }],
        discountType: "percent",
        discountValue: 15,
        discountReason: "Trade fair code EXPO15",
        deliveryMethod: "pickup",
      },
      sb: mock.client,
      webhookUrlOverride: "",
    });

    expect(mock.tables.leads[0].promo_codes).toEqual(["WELCOME10", "PURE10", "EXPO15"]);
    const quotePromoRow = mock.tables.lead_promo_usages.find((u) => u.promo_code === "EXPO15");
    expect(quotePromoRow).toBeTruthy();
    expect(quotePromoRow?.context).toBe("quote");
    expect(quotePromoRow?.order_value_ghs).toBe(1275); // 1500 - 15% = 1275 GHS
  });
});
