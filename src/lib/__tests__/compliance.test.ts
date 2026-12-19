import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import {
  CONSENT_NOTICE_FORM,
  checkOutboundAllowed,
  isLegacyUnconfirmed,
  isStopKeyword,
  resolveConsentStatus,
} from "@/lib/compliance";
import { draftFollowUp } from "@/lib/gemini";
import { deleteLeadCompletely, exportLeadBundle, upsertLead } from "@/lib/leads";

type Row = Record<string, unknown>;

function createComplianceMockSupabase() {
  const tables: {
    leads: Row[];
    lead_activities: Row[];
    bot_conversations: Row[];
    messages: Row[];
  } = {
    leads: [],
    lead_activities: [],
    bot_conversations: [],
    messages: [],
  };

  function makeBuilder(table: keyof typeof tables) {
    let op: "select" | "insert" | "update" | "delete" = "select";
    let payload: Row | null = null;
    const filters: Array<[string, unknown]> = [];

    const execute = async () => {
      const rows = tables[table];
      const matches = (r: Row) => filters.every(([col, val]) => r[col] === val);

      if (op === "insert") {
        const record: Row = {
          id: `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, "0")}`,
          stage: "new",
          track: "unknown",
          score: 0,
          temperature: "cold",
          opted_out: false,
          tags: [],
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

      if (op === "delete") {
        tables[table] = rows.filter((r) => !matches(r));
        return { data: null, error: null };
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
      delete() {
        op = "delete";
        return builder;
      },
      eq(col: string, val: unknown) {
        filters.push([col, val]);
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

describe("STOP / UNSUBSCRIBE keyword detection", () => {
  it("detects explicit opt-out keywords and phrases", () => {
    expect(isStopKeyword("STOP")).toBe(true);
    expect(isStopKeyword("  stop! ")).toBe(true);
    expect(isStopKeyword("UNSUBSCRIBE")).toBe(true);
    expect(isStopKeyword("Please unsubscribe me from this list")).toBe(true);
    expect(isStopKeyword("opt out")).toBe(true);
    expect(isStopKeyword("Please stop messaging me on WhatsApp")).toBe(true);
    expect(isStopKeyword("Do not contact me again")).toBe(true);
    expect(isStopKeyword("Remove me")).toBe(true);
  });

  it("does not falsely trigger on ordinary customer messages", () => {
    expect(isStopKeyword("Deliver near Madina bus stop")).toBe(false);
    expect(isStopKeyword("Looking for 1L raw Ghanaian honey")).toBe(false);
    expect(isStopKeyword("")).toBe(false);
    expect(isStopKeyword(null)).toBe(false);
  });
});

describe("global outbound suppression & legacy consent checks", () => {
  it("blocks opted-out leads for both transactional and marketing messages", () => {
    const optedOutLead = { opted_out: true, marketing_consent: true, consent_status: "granted" };
    expect(checkOutboundAllowed(optedOutLead, "transactional")).toMatchObject({
      allowed: false,
      code: "opted_out",
    });
    expect(checkOutboundAllowed(optedOutLead, "marketing")).toMatchObject({
      allowed: false,
      code: "opted_out",
    });
  });

  it("allows transactional/1:1 but blocks bulk marketing for imported legacy contacts (consent=unknown)", () => {
    const legacyLead = { opted_out: false, marketing_consent: null, consent_status: "unknown" };
    expect(isLegacyUnconfirmed(legacyLead)).toBe(true);
    expect(resolveConsentStatus(legacyLead)).toBe("unknown");
    expect(checkOutboundAllowed(legacyLead, "transactional")).toEqual({ allowed: true });
    expect(checkOutboundAllowed(legacyLead, "marketing")).toMatchObject({
      allowed: false,
      code: "marketing_consent_required",
    });
  });

  it("allows marketing only when marketing_consent is explicitly true and not opted out", () => {
    const consentedLead = { opted_out: false, marketing_consent: true, consent_status: "granted" };
    expect(checkOutboundAllowed(consentedLead, "transactional")).toEqual({ allowed: true });
    expect(checkOutboundAllowed(consentedLead, "marketing")).toEqual({ allowed: true });
  });

  it("refuses draftFollowUp for opted-out leads and unconfirmed marketing drafts", async () => {
    await expect(
      draftFollowUp({
        lead: { name: "Ama", opted_out: true },
        channel: "whatsapp",
        purpose: "transactional",
      })
    ).rejects.toThrow(/opted out/i);

    await expect(
      draftFollowUp({
        lead: { name: "Legacy Contact", opted_out: false, marketing_consent: null, consent_status: "unknown" },
        channel: "whatsapp",
        purpose: "marketing",
      })
    ).rejects.toThrow(/marketing consent/i);
  });
});

describe("upsertLead consent recording, STOP handling, export, and full erasure", () => {
  it("records consent metadata on public capture and suppresses on inbound STOP", async () => {
    const mock = createComplianceMockSupabase();

    const { lead } = await upsertLead(
      {
        name: "Ama Boateng",
        phone: "0244555666",
        source: "lead_magnet",
        marketing_consent: true,
        consent_source: "lead_magnet",
        consent_text: CONSENT_NOTICE_FORM,
      },
      { score: false, sb: mock.client }
    );

    expect(lead.marketing_consent).toBe(true);
    expect(lead.consent_status).toBe("granted");
    expect(lead.consent_text).toBe(CONSENT_NOTICE_FORM);
    expect(lead.consent_at).toBeTruthy();
    expect(lead.opted_out).toBe(false);

    // Inbound STOP suppresses the lead globally
    const afterStop = await upsertLead(
      {
        phone: "+233244555666",
        source: "website_form",
        message: "STOP",
      },
      { score: false, sb: mock.client }
    );

    expect(afterStop.lead.opted_out).toBe(true);
    expect(afterStop.lead.marketing_consent).toBe(false);
    expect(afterStop.lead.consent_status).toBe("declined");
    expect(afterStop.lead.next_followup_at).toBeNull();
    expect(mock.tables.lead_activities.some((a) => a.kind === "opt_out")).toBe(true);

    // Subsequent submission does not silently clear opt-out
    const afterRepeat = await upsertLead(
      {
        phone: "0244555666",
        source: "website_form",
        marketing_consent: true,
        message: "hello again",
      },
      { score: false, sb: mock.client }
    );
    expect(afterRepeat.lead.opted_out).toBe(true);
  });

  it("exports lead, activities, and bot conversations, and deletes all three on erasure", async () => {
    const mock = createComplianceMockSupabase();

    const { lead } = await upsertLead(
      { name: "Kwesi Mensah", phone: "0502606270", source: "honeybot" },
      { score: false, sb: mock.client }
    );
    mock.tables.bot_conversations.push({
      id: "conv-1",
      session_id: "sess_12345678",
      lead_id: lead.id,
      messages: [{ role: "user", text: "Hi, how much is 1L?" }],
    });

    const exported = await exportLeadBundle(String(lead.id), mock.client);
    expect(exported).not.toBeNull();
    expect(exported?.lead.id).toBe(lead.id);
    expect(exported?.activities).toHaveLength(1);
    expect(exported?.bot_conversations).toHaveLength(1);

    await deleteLeadCompletely(String(lead.id), mock.client);
    expect(mock.tables.leads).toHaveLength(0);
    expect(mock.tables.lead_activities).toHaveLength(0);
    expect(mock.tables.bot_conversations).toHaveLength(0);
  });
});
