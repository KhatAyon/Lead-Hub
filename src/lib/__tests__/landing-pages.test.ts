import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LANDING_PAGES, renderLandingPageHtml, type LandingSlug } from "@/lib/landing-pages";
import { generatePrintableBottleQrSvg, getAllBottleQrSpecs } from "@/lib/qr";
import { GET as wholesaleGet } from "@/app/wholesale/route";
import { GET as giftingGet } from "@/app/gifting/route";
import { GET as manufacturersGet } from "@/app/manufacturers/route";
import { GET as beekeepingGet } from "@/app/beekeeping/route";
import { GET as purityGuideGet } from "@/app/purity-guide/route";
import { GET as refillGet } from "@/app/refill/route";

type Row = Record<string, unknown>;

function createCaptureMockSupabase() {
  const tables: {
    leads: Row[];
    lead_activities: Row[];
    sequence_enrollments: Row[];
    sequences: Row[];
    sequence_steps: Row[];
  } = {
    leads: [],
    lead_activities: [],
    sequence_enrollments: [],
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
          stage: table === "leads" ? "new" : undefined,
          track: table === "leads" ? "unknown" : undefined,
          tags: table === "leads" ? [] : undefined,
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
      order() {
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

let activeMock: ReturnType<typeof createCaptureMockSupabase> | null = null;

vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: () => {
    if (!activeMock) throw new Error("No mock Supabase configured");
    return activeMock.client;
  },
}));

vi.mock("@/lib/gemini", () => ({
  qualifyLead: vi.fn(async () => ({
    track: "unknown", // verifies landing-page track hint is preserved when AI is unsure!
    score: 65,
    temperature: "warm",
    est_value_ghs: 500,
    summary: "Landing page enquiry.",
    next_action: "Reply on WhatsApp.",
    reasons: ["Submitted landing page form"],
    suggested_tags: ["landing"],
  })),
}));

import { POST as capturePost } from "@/app/api/public/capture/route";

afterEach(() => {
  vi.clearAllMocks();
  activeMock = null;
});

describe("Public landing pages (structure, verified facts, and < 100 KB JS budget)", () => {
  const routes: Array<[LandingSlug, () => Response]> = [
    ["wholesale", wholesaleGet],
    ["gifting", giftingGet],
    ["manufacturers", manufacturersGet],
    ["beekeeping", beekeepingGet],
    ["purity-guide", purityGuideGet],
    ["refill", refillGet],
  ];

  it("keeps total client JS per landing page well under 100 KB (zero React bundle, deferred landing.js only)", () => {
    const jsPath = path.resolve(process.cwd(), "public/landing.js");
    expect(existsSync(jsPath)).toBe(true);
    const jsSize = statSync(jsPath).size;
    expect(jsSize).toBeGreaterThan(500);
    expect(jsSize).toBeLessThan(10_000); // < 10 KB, well under 100 KB budget

    for (const [slug] of routes) {
      const html = renderLandingPageHtml(slug);
      // Only external deferred /landing.js — no inline script tags
      const scripts = html.match(/<script[\s\S]*?<\/script>/gi) || [];
      expect(scripts).toHaveLength(1);
      expect(scripts[0]).toContain('src="/landing.js"');
      expect(scripts[0]).toContain("defer");
    }
  });

  it("renders all 6 mobile-first landing routes with WhatsApp-first capture, consent, single CTA, and track hints", async () => {
    for (const [slug, handler] of routes) {
      const cfg = LANDING_PAGES[slug];
      const res = handler();
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      const html = await res.text();

      // Accessibility & mobile-first essentials
      expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1" />');
      expect((html.match(/<h1\b/gi) || []).length).toBe(1);
      expect((html.match(/<button type="submit"/gi) || []).length).toBe(1);

      // WhatsApp primary field, consent checkbox, privacy link, honeypot
      expect(html).toContain('name="phone"');
      expect(html).toContain('type="tel"');
      expect(html).toContain("required");
      expect(html).toContain('name="marketing_consent"');
      expect(html).toContain('href="/privacy"');
      expect(html).toContain('name="website"');

      // Correct source, track hint, and campaign data attributes
      expect(html).toContain(`data-source="${cfg.source}"`);
      expect(html).toContain(`data-track="${cfg.track}"`);
      expect(html).toContain(`data-utm-campaign="${cfg.defaultUtmCampaign}"`);
    }
  });
});

describe("Landing page submissions -> /api/public/capture", () => {
  it("stores correct source, track hint, utm_campaign, and consent for each landing funnel", async () => {
    activeMock = createCaptureMockSupabase();

    const submissions = [
      {
        phone: "0244001001",
        name: "Chef Kojo",
        company: "Accra Bistro",
        source: "bulk_quote",
        track: "horeca",
        utm_source: "landing",
        utm_medium: "web",
        utm_campaign: "landing-wholesale",
        marketing_consent: true,
      },
      {
        phone: "0201002002",
        name: "Ama Serwaa",
        source: "lead_magnet",
        track: "b2c",
        utm_source: "instagram",
        utm_medium: "social",
        utm_campaign: "landing-purity-guide",
        marketing_consent: true,
      },
      {
        phone: "0553003003",
        name: "Dr. Mensah",
        company: "Gold Skincare Ltd",
        source: "bulk_quote",
        track: "manufacturer",
        utm_source: "landing",
        utm_medium: "web",
        utm_campaign: "landing-manufacturers",
        marketing_consent: false,
      },
      {
        phone: "0264004004",
        name: "Esi Agyeman",
        source: "qr_refill",
        track: "b2c",
        utm_source: "bottle_label",
        utm_medium: "qr",
        utm_campaign: "qr-refill-honey-1l",
        interest: "1L Raw Honey (GHS 80.00)",
        marketing_consent: true,
      },
    ];

    for (let i = 0; i < submissions.length; i++) {
      const sub = submissions[i];
      const res = await capturePost(
        new Request("https://thehoneypalaceafrica.com/api/public/capture", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": `10.0.0.${i + 1}`,
          },
          body: JSON.stringify(sub),
        })
      );
      expect(res.status).toBe(200);
      const json = (await res.json()) as { ok: boolean; source: string; track: string; utm_campaign: string };
      expect(json.ok).toBe(true);
      expect(json.source).toBe(sub.source);
      expect(json.track).toBe(sub.track);
      expect(json.utm_campaign).toBe(sub.utm_campaign);
    }

    expect(activeMock.tables.leads).toHaveLength(4);
    expect(activeMock.tables.leads[0].track).toBe("horeca");
    expect(activeMock.tables.leads[0].source).toBe("bulk_quote");
    expect(activeMock.tables.leads[1].source).toBe("lead_magnet");
    expect(activeMock.tables.leads[2].track).toBe("manufacturer");
    expect(activeMock.tables.leads[3].source).toBe("qr_refill");
    expect(activeMock.tables.leads[3].utm_campaign).toBe("qr-refill-honey-1l");
  });
});

describe("Printable bottle-label QR SVGs", () => {
  it("generates distinct utm_campaign QR SVGs for every bottle/bulk SKU in public/qr/", async () => {
    const specs = getAllBottleQrSpecs();
    expect(specs.length).toBe(9);

    const campaigns = new Set(specs.map((s) => s.utmCampaign));
    expect(campaigns.size).toBe(specs.length); // every SKU has a distinct utm_campaign

    for (const spec of specs) {
      expect(spec.targetUrl).toContain("/refill?");
      expect(spec.targetUrl).toContain(`utm_campaign=${spec.utmCampaign}`);
      expect(spec.targetUrl).toContain(`sku=${spec.sku}`);

      const filePath = path.resolve(process.cwd(), "public/qr", spec.filename);
      expect(existsSync(filePath)).toBe(true);
      const svg = readFileSync(filePath, "utf8");
      expect(svg).toContain("<svg");
      expect(svg).toContain("<path");
      expect(svg).toContain("PURE10");
      expect(svg).toContain(spec.utmCampaign);
    }

    // Also verify generator produces valid SVG directly
    const generated = await generatePrintableBottleQrSvg(specs[0]);
    expect(generated).toContain("<svg");
    expect(generated).toContain(specs[0].utmCampaign);
  });
});
