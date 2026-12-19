import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it } from "vitest";
import { setGeminiTestOverrides } from "@/lib/gemini";
import { normaliseEmail, normalisePhone, scoreLead, upsertLead } from "@/lib/leads";

type Row = Record<string, unknown>;

function createMockSupabase(opts?: {
  failInsert?: boolean;
  failUpdate?: boolean;
  failScoreLookup?: boolean;
}) {
  const tables: { leads: Row[]; lead_activities: Row[] } = {
    leads: [],
    lead_activities: [],
  };

  function makeBuilder(table: "leads" | "lead_activities") {
    let op: "select" | "insert" | "update" = "select";
    let payload: Row | null = null;
    const filters: Array<[string, unknown]> = [];

    const execute = async () => {
      const rows = tables[table];
      const matches = (r: Row) => filters.every(([col, val]) => r[col] === val);

      if (op === "insert") {
        if (table === "leads" && opts?.failInsert) {
          return { data: null, error: new Error("DB insert failed") };
        }
        const record: Row = {
          id: `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, "0")}`,
          stage: "new",
          track: "unknown",
          score: 0,
          temperature: "cold",
          est_value_ghs: 0,
          tags: [],
          ...payload,
        };
        rows.push(record);
        return { data: { ...record }, error: null };
      }

      if (op === "update") {
        if (table === "leads" && opts?.failUpdate) {
          return { data: null, error: new Error("DB update failed") };
        }
        const found = rows.find(matches);
        if (!found) return { data: null, error: new Error("Lead not found") };
        Object.assign(found, payload);
        return { data: { ...found }, error: null };
      }

      if (table === "leads" && opts?.failScoreLookup && filters.some(([c]) => c === "id")) {
        return { data: null, error: new Error("DB lookup failed") };
      }
      const found = rows.find(matches) || null;
      return { data: found ? { ...found } : null, error: null };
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
        filters.push([col, val]);
        return builder;
      },
      maybeSingle() {
        return execute();
      },
      single() {
        return execute();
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
      from(table: "leads" | "lead_activities") {
        return makeBuilder(table);
      },
    } as unknown as SupabaseClient,
  };
}

afterEach(() => {
  setGeminiTestOverrides(null);
});

describe("normalisePhone", () => {
  it("normalises all valid Ghana phone formats to 233XXXXXXXXX", () => {
    expect(normalisePhone("+233502606270")).toBe("233502606270");
    expect(normalisePhone("+233 50 260 6270")).toBe("233502606270");
    expect(normalisePhone("+233-24-400-0000")).toBe("233244000000");
    expect(normalisePhone("+233 (0) 24 400 0000")).toBe("233244000000");
    expect(normalisePhone("2330244000000")).toBe("233244000000");
    expect(normalisePhone("00233502606270")).toBe("233502606270");
    expect(normalisePhone("00 233 55 454 8978")).toBe("233554548978");
    expect(normalisePhone("233502606270")).toBe("233502606270");
    expect(normalisePhone("0244000000")).toBe("233244000000");
    expect(normalisePhone("050 260 6270")).toBe("233502606270");
    expect(normalisePhone("055-454-8978")).toBe("233554548978");
    expect(normalisePhone("244000000")).toBe("233244000000");
    expect(normalisePhone("502606270")).toBe("233502606270");
  });

  it("returns null for empty, short, malformed, or garbage inputs", () => {
    expect(normalisePhone(null)).toBeNull();
    expect(normalisePhone(undefined)).toBeNull();
    expect(normalisePhone("")).toBeNull();
    expect(normalisePhone("   ")).toBeNull();
    expect(normalisePhone("not a phone")).toBeNull();
    expect(normalisePhone("12345")).toBeNull();
    expect(normalisePhone("0244")).toBeNull();
    expect(normalisePhone("+233 12 34")).toBeNull();
    expect(normalisePhone("++233502606270")).toBeNull();
    expect(normalisePhone("0502606270 / +233554548978")).toBeNull();
    expect(normalisePhone("1234567890123456")).toBeNull();
  });
});

describe("normaliseEmail", () => {
  it("lowercases, trims, and accepts valid emails", () => {
    expect(normaliseEmail("  Sales@TheHoneyPalaceAfrica.com ")).toBe("sales@thehoneypalaceafrica.com");
    expect(normaliseEmail("ama.mensah+vip@sub.domain.gh")).toBe("ama.mensah+vip@sub.domain.gh");
  });

  it("rejects missing, malformed, and unsafe emails", () => {
    expect(normaliseEmail(null)).toBeNull();
    expect(normaliseEmail(undefined)).toBeNull();
    expect(normaliseEmail("")).toBeNull();
    expect(normaliseEmail("not-an-email")).toBeNull();
    expect(normaliseEmail("ama@localhost")).toBeNull();
    expect(normaliseEmail("ama mensah@example.com")).toBeNull();
    expect(normaliseEmail("ama@example.com?subject=hack")).toBeNull();
    expect(normaliseEmail("ama<script>@example.com")).toBeNull();
    expect(normaliseEmail(`${"a".repeat(250)}@example.com`)).toBeNull();
  });
});

describe("upsertLead and scoreLead", () => {
  it("throws when none of name, phone, or email is provided", async () => {
    const mock = createMockSupabase();
    await expect(upsertLead({ name: "  ", phone: "garbage", email: "bad" }, { sb: mock.client })).rejects.toThrow(
      "A name, phone or email is required"
    );
  });

  it("creates a new lead, scores with Gemini, and logs inbound + ai_score activities", async () => {
    const mock = createMockSupabase();
    setGeminiTestOverrides({
      logAiCall: () => {},
      generate: async () => ({
        text: JSON.stringify({
          track: "horeca",
          score: 85,
          temperature: "hot",
          est_value_ghs: 4500,
          summary: "Hotel requesting monthly wholesale supply.",
          reasons: ["Recurring HoReCa buyer"],
          next_action: "Send wholesale rate card on WhatsApp.",
          suggested_tags: ["hotel", "accra"],
        }),
      }),
    });

    const { lead, isNew } = await upsertLead(
      {
        name: "Kofi Adjei",
        company: "Golden Palm Hotel",
        phone: "0244000000",
        email: "KOFI@GoldenPalm.example.com",
        location: "Osu, Accra",
        source: "bulk_quote",
        interest: "25L jerrycan",
        message: "Need monthly supply",
        tags: ["vip", "<b>raw</b>"],
      },
      { score: true, sb: mock.client }
    );

    expect(isNew).toBe(true);
    expect(mock.tables.leads).toHaveLength(1);
    expect(lead.phone).toBe("233244000000");
    expect(lead.email).toBe("kofi@goldenpalm.example.com");
    expect(lead.track).toBe("horeca");
    expect(lead.score).toBe(85);
    expect(lead.temperature).toBe("hot");
    expect(lead.tags).toEqual(["vip", "raw", "hotel", "accra"]);
    expect(mock.tables.lead_activities.map((a) => a.kind)).toEqual(["inbound", "ai_score"]);
  });

  it("dedupes and merges by phone across formats (0244000000 vs +233244000000) without overwriting existing fields", async () => {
    const mock = createMockSupabase();

    const first = await upsertLead(
      {
        name: "Abena Boateng",
        phone: "0244000000",
        source: "website_form",
        interest: "1L bottle",
        message: "First enquiry",
      },
      { score: false, sb: mock.client }
    );

    const second = await upsertLead(
      {
        name: "Different Name Should Not Overwrite",
        company: "Boateng Catering",
        phone: "+233244000000",
        email: "abena@example.com",
        location: "East Legon",
        source: "honeybot",
        interest: "25L jerrycan",
        message: "Second enquiry",
      },
      { score: false, sb: mock.client }
    );

    expect(first.isNew).toBe(true);
    expect(second.isNew).toBe(false);
    expect(second.lead.id).toBe(first.lead.id);
    expect(mock.tables.leads).toHaveLength(1);
    expect(second.lead.name).toBe("Abena Boateng");
    expect(second.lead.company).toBe("Boateng Catering");
    expect(second.lead.email).toBe("abena@example.com");
    expect(second.lead.location).toBe("East Legon");
    expect(second.lead.interest).toBe("1L bottle | 25L jerrycan");
    expect(second.lead.message).toBe("First enquiry\n---\nSecond enquiry");
    expect(mock.tables.lead_activities.map((a) => a.kind)).toEqual(["inbound", "inbound_repeat"]);
  });

  it("dedupes by email when phone is omitted, backfills phone, and re-opens won/lost leads to new", async () => {
    const mock = createMockSupabase();

    const first = await upsertLead(
      {
        name: "Daniel Tetteh",
        email: "daniel@sungrain.example.com",
        source: "website_form",
      },
      { score: false, sb: mock.client }
    );
    mock.tables.leads[0].stage = "won";

    const second = await upsertLead(
      {
        phone: "00233502606270",
        email: "DANIEL@SUNGRAIN.EXAMPLE.COM",
        source: "bulk_quote",
        interest: "Repeat order",
      },
      { score: false, sb: mock.client }
    );

    expect(second.isNew).toBe(false);
    expect(second.lead.id).toBe(first.lead.id);
    expect(second.lead.phone).toBe("233502606270");
    expect(second.lead.stage).toBe("new");
  });

  it("saves lead with score 0 and AI unavailable note when Gemini fails, then clears tag upon rescore", async () => {
    const mock = createMockSupabase();
    setGeminiTestOverrides({
      baseBackoffMs: 0,
      logAiCall: () => {},
      generate: async () => {
        const err = new Error("Service unavailable") as Error & { status?: number };
        err.status = 503;
        throw err;
      },
    });

    const { lead } = await upsertLead(
      { name: "Esi Owusu", phone: "0200001003", source: "website_form" },
      { score: true, sb: mock.client }
    );

    expect(lead.score).toBe(0);
    expect(lead.temperature).toBe("cold");
    expect(lead.ai_scored_at).toBeNull();
    expect(lead.tags).toContain("ai-unavailable");
    expect(mock.tables.lead_activities.some((a) => String(a.body).includes("AI unavailable"))).toBe(true);

    // Recover Gemini and re-score
    setGeminiTestOverrides({
      logAiCall: () => {},
      generate: async () => ({
        text: JSON.stringify({
          track: "b2c",
          score: 72,
          temperature: "hot",
          est_value_ghs: 265.5,
          summary: "B2C buyer.",
          reasons: ["Clear interest"],
          next_action: "WhatsApp WELCOME10.",
          suggested_tags: ["retail"],
        }),
      }),
    });

    const rescored = await scoreLead(String(lead.id), null, mock.client);
    expect(rescored.score).toBe(72);
    expect(rescored.tags).not.toContain("ai-unavailable");
    expect(rescored.tags).toContain("retail");
  });

  it("catches unexpected scoreLead errors inside upsertLead without losing the lead", async () => {
    const mock = createMockSupabase({ failScoreLookup: true });

    const { lead, isNew } = await upsertLead(
      { name: "Fallback Test", phone: "0244111222", source: "manual" },
      { score: true, sb: mock.client }
    );

    expect(isNew).toBe(true);
    expect(mock.tables.leads).toHaveLength(1);
    expect(lead.phone).toBe("233244111222");
    expect(mock.tables.lead_activities.some((a) => String(a.body).includes("AI unavailable"))).toBe(true);
  });

  it("propagates database insert/update errors", async () => {
    const failInsertMock = createMockSupabase({ failInsert: true });
    await expect(upsertLead({ name: "Fail Insert" }, { score: false, sb: failInsertMock.client })).rejects.toThrow(
      "DB insert failed"
    );

    const failUpdateMock = createMockSupabase({ failUpdate: true });
    await upsertLead({ name: "Existing", phone: "0244333444" }, { score: false, sb: failUpdateMock.client });
    await expect(
      upsertLead({ phone: "+233244333444", company: "New Co" }, { score: false, sb: failUpdateMock.client })
    ).rejects.toThrow("DB update failed");
  });
});
