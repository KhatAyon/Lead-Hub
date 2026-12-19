import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setGeminiTestOverrides } from "@/lib/gemini";
import { upsertLead } from "@/lib/leads";
import {
  assignLeadRoundRobin,
  canAccessLead,
  canExportOrDelete,
  computeSlaDueAt,
  extractMentionTokens,
  getLeadSlaStatus,
  isAdminOnlyRoute,
  notifyHotLead,
  resolveMentionedStaff,
  type StaffMember,
} from "@/lib/team";

type Row = Record<string, unknown>;

function createTeamMockSupabase(seed: {
  admin_users?: Row[];
  leads?: Row[];
} = {}) {
  const tables: {
    admin_users: Row[];
    round_robin_state: Row[];
    leads: Row[];
    lead_activities: Row[];
    notifications: Row[];
    lead_tasks: Row[];
    sequence_enrollments: Row[];
    sequences: Row[];
    sequence_steps: Row[];
  } = {
    admin_users: (seed.admin_users || []).map((r) => ({ ...r })),
    round_robin_state: [],
    leads: (seed.leads || []).map((r) => ({ ...r })),
    lead_activities: [],
    notifications: [],
    lead_tasks: [],
    sequence_enrollments: [],
    sequences: [],
    sequence_steps: [],
  };

  function makeBuilder(table: keyof typeof tables) {
    let op: "select" | "insert" | "update" | "upsert" = "select";
    let payload: Row | null = null;
    let conflictCol = "track";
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
        const keyVal = payload?.[conflictCol];
        const existing = rows.find((r) => r[conflictCol] === keyVal);
        if (existing) {
          Object.assign(existing, payload);
          return { data: { ...existing }, error: null };
        }
        const record: Row = { ...payload };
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
      upsert(data: Row, opts?: { onConflict?: string }) {
        op = "upsert";
        payload = data;
        if (opts?.onConflict) conflictCol = opts.onConflict;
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

afterEach(() => {
  vi.restoreAllMocks();
  setGeminiTestOverrides(null);
  delete process.env.HOT_LEAD_ALERT_EMAIL;
  delete process.env.RESEND_API_KEY;
  delete process.env.HOT_LEAD_ALERT_WHATSAPP_ENABLED;
  delete process.env.HOT_LEAD_ALERT_WHATSAPP;
  delete process.env.WHATSAPP_ACCESS_TOKEN;
  delete process.env.WHATSAPP_PHONE_NUMBER_ID;
});

describe("RBAC (admin vs agent)", () => {
  it("identifies admin-only pages accurately so agents cannot access them", () => {
    expect(isAdminOnlyRoute("/audit")).toBe(true);
    expect(isAdminOnlyRoute("/sequences")).toBe(true);
    expect(isAdminOnlyRoute("/import")).toBe(true);
    expect(isAdminOnlyRoute("/embed")).toBe(true);
    expect(isAdminOnlyRoute("/analytics")).toBe(true);

    expect(isAdminOnlyRoute("/")).toBe(false);
    expect(isAdminOnlyRoute("/my-leads")).toBe(false);
    expect(isAdminOnlyRoute("/leads")).toBe(false);
    expect(isAdminOnlyRoute("/pipeline")).toBe(false);
    expect(isAdminOnlyRoute("/inbox")).toBe(false);
    expect(isAdminOnlyRoute("/notifications")).toBe(false);
  });

  it("restricts agents to own and unassigned leads and blocks export/delete", () => {
    const admin = { role: "admin" as const, email: "boss@thehoneypalaceafrica.com" };
    const agentAma = { role: "agent" as const, email: "ama@thehoneypalaceafrica.com" };

    expect(canAccessLead(admin, { assigned_to: "kofi@thehoneypalaceafrica.com" })).toBe(true);
    expect(canAccessLead(agentAma, { assigned_to: "ama@thehoneypalaceafrica.com" })).toBe(true);
    expect(canAccessLead(agentAma, { assigned_to: null })).toBe(true);
    expect(canAccessLead(agentAma, { assigned_to: "kofi@thehoneypalaceafrica.com" })).toBe(false);

    expect(canExportOrDelete(admin)).toBe(true);
    expect(canExportOrDelete(agentAma)).toBe(false);
  });
});

describe("SLA rules (hot = 1h, others = 24h)", () => {
  it("flags overdue hot leads after 1 hour and non-hot leads after 24 hours", () => {
    const created = "2026-06-15T10:00:00Z";
    expect(computeSlaDueAt(created, "hot")).toBe("2026-06-15T11:00:00.000Z");
    expect(computeSlaDueAt(created, "warm")).toBe("2026-06-16T10:00:00.000Z");

    const at30m = new Date("2026-06-15T10:30:00Z");
    const at75m = new Date("2026-06-15T11:15:00Z");
    const at25h = new Date("2026-06-16T11:00:00Z");

    expect(getLeadSlaStatus({ created_at: created, temperature: "hot", stage: "new" }, at30m).overdue).toBe(false);
    const hotOverdue = getLeadSlaStatus({ created_at: created, temperature: "hot", stage: "new" }, at75m);
    expect(hotOverdue.overdue).toBe(true);
    expect(hotOverdue.slaHours).toBe(1);
    expect(hotOverdue.overdueMinutes).toBe(15);

    expect(getLeadSlaStatus({ created_at: created, temperature: "warm", stage: "new" }, at75m).overdue).toBe(false);
    const warmOverdue = getLeadSlaStatus({ created_at: created, temperature: "warm", stage: "new" }, at25h);
    expect(warmOverdue.overdue).toBe(true);
    expect(warmOverdue.slaHours).toBe(24);

    // Contacted lead meets SLA
    expect(
      getLeadSlaStatus(
        { created_at: created, temperature: "hot", stage: "contacted", first_contacted_at: "2026-06-15T10:20:00Z" },
        at25h
      ).status
    ).toBe("met");
  });
});

describe("Round-robin assignment by track & hot lead notifications", () => {
  it("rotates assignments across track-dedicated agents in circular order", async () => {
    const mock = createTeamMockSupabase({
      admin_users: [
        { email: "ama@thehoneypalaceafrica.com", role: "agent", display_name: "Ama", tracks: ["horeca"], active: true },
        { email: "kofi@thehoneypalaceafrica.com", role: "agent", display_name: "Kofi", tracks: ["horeca"], active: true },
        { email: "esi@thehoneypalaceafrica.com", role: "agent", display_name: "Esi", tracks: ["b2c"], active: true },
      ],
      leads: [
        { id: "11111111-1111-4111-8111-111111111111", name: "Hotel A", track: "horeca" },
        { id: "22222222-2222-4222-8222-222222222222", name: "Hotel B", track: "horeca" },
        { id: "33333333-3333-4333-8333-333333333333", name: "Hotel C", track: "horeca" },
        { id: "44444444-4444-4444-8444-444444444444", name: "Family D", track: "b2c" },
      ],
    });

    const r1 = await assignLeadRoundRobin("11111111-1111-4111-8111-111111111111", "horeca", { sb: mock.client });
    const r2 = await assignLeadRoundRobin("22222222-2222-4222-8222-222222222222", "horeca", { sb: mock.client });
    const r3 = await assignLeadRoundRobin("33333333-3333-4333-8333-333333333333", "horeca", { sb: mock.client });
    const r4 = await assignLeadRoundRobin("44444444-4444-4444-8444-444444444444", "b2c", { sb: mock.client });

    expect(r1.assignedTo).toBe("ama@thehoneypalaceafrica.com");
    expect(r2.assignedTo).toBe("kofi@thehoneypalaceafrica.com");
    expect(r3.assignedTo).toBe("ama@thehoneypalaceafrica.com");
    expect(r4.assignedTo).toBe("esi@thehoneypalaceafrica.com");
    expect(mock.tables.notifications.filter((n) => n.kind === "lead_assigned")).toHaveLength(4);
  });

  it("auto-assigns and creates hot-lead notifications when a new hot lead is scored", async () => {
    const mock = createTeamMockSupabase({
      admin_users: [
        { email: "boss@thehoneypalaceafrica.com", role: "admin", display_name: "Boss", tracks: [], active: true },
        { email: "ama@thehoneypalaceafrica.com", role: "agent", display_name: "Ama", tracks: ["horeca"], active: true },
      ],
    });

    setGeminiTestOverrides({
      logAiCall: () => {},
      generate: async () => ({
        text: JSON.stringify({
          track: "horeca",
          score: 91,
          temperature: "hot",
          est_value_ghs: 15000,
          summary: "5-star hotel ready to order 10x 25L jerrycans.",
          reasons: ["Immediate bulk purchase intent"],
          next_action: "Call within 1 hour with HoReCa rate card.",
          suggested_tags: ["hotel", "priority"],
        }),
      }),
    });

    const { lead } = await upsertLead(
      {
        name: "Chef Mensah",
        company: "Accra Grand Hotel",
        phone: "0244888999",
        source: "bulk_quote",
        interest: "10x 25L jerrycans this week",
      },
      { score: true, sb: mock.client }
    );

    expect(lead.assigned_to).toBe("ama@thehoneypalaceafrica.com");
    expect(lead.temperature).toBe("hot");
    expect(lead.sla_due_at).toBeTruthy();

    // Both assignment and hot_lead notifications created!
    const assignedNotifs = mock.tables.notifications.filter((n) => n.kind === "lead_assigned");
    const hotNotifs = mock.tables.notifications.filter((n) => n.kind === "hot_lead");
    expect(assignedNotifs).toHaveLength(1);
    expect(assignedNotifs[0].recipient_email).toBe("ama@thehoneypalaceafrica.com");
    expect(hotNotifs.map((n) => n.recipient_email).sort()).toEqual([
      "ama@thehoneypalaceafrica.com",
      "boss@thehoneypalaceafrica.com",
    ]);
  });

  it("sends optional email and WhatsApp alerts to sales line for hot leads when configured", async () => {
    process.env.HOT_LEAD_ALERT_EMAIL = "sales@thehoneypalaceafrica.com";
    process.env.RESEND_API_KEY = "re_test_key";
    process.env.HOT_LEAD_ALERT_WHATSAPP_ENABLED = "true";
    process.env.HOT_LEAD_ALERT_WHATSAPP = "233502606270";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa_token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "12345";

    const mock = createTeamMockSupabase({
      admin_users: [
        { email: "boss@thehoneypalaceafrica.com", role: "admin", display_name: "Boss", tracks: [], active: true },
      ],
    });
    const calledUrls: string[] = [];
    const fakeFetch: typeof fetch = vi.fn(async (url) => {
      calledUrls.push(String(url));
      return new Response(JSON.stringify({ id: "ok" }), { status: 200 });
    });

    const res = await notifyHotLead(
      {
        id: "55555555-5555-4555-8555-555555555555",
        name: "Big Hotel",
        track: "horeca",
        score: 92,
        assigned_to: "boss@thehoneypalaceafrica.com",
      },
      { sb: mock.client, fetchImpl: fakeFetch }
    );

    expect(res.inAppCount).toBe(1);
    expect(res.emailAlertSent).toBe(true);
    expect(res.whatsappAlertSent).toBe(true);
    expect(calledUrls.some((u) => u.includes("api.resend.com"))).toBe(true);
    expect(calledUrls.some((u) => u.includes("graph.facebook.com"))).toBe(true);
  });
});

describe("@mention parsing and resolution", () => {
  it("resolves @handles and @emails against active staff", () => {
    const staff: StaffMember[] = [
      { email: "ama@thehoneypalaceafrica.com", role: "agent", display_name: "Ama Boateng", tracks: ["horeca"] },
      { email: "kofi.mensah@thehoneypalaceafrica.com", role: "agent", display_name: "Kofi Mensah", tracks: ["b2c"] },
      { email: "admin@thehoneypalaceafrica.com", role: "admin", display_name: "Sales Lead", tracks: [] },
    ];

    expect(extractMentionTokens("Hi @ama and @kofi.mensah — cc @admin@thehoneypalaceafrica.com")).toEqual([
      "ama",
      "kofi.mensah",
      "admin@thehoneypalaceafrica.com",
    ]);

    const resolved = resolveMentionedStaff(
      "Hey @ama please follow up, and @kofi.mensah check stock. Ignore @nobody.",
      staff
    );
    expect(resolved.map((m) => m.email)).toEqual([
      "ama@thehoneypalaceafrica.com",
      "kofi.mensah@thehoneypalaceafrica.com",
    ]);
  });
});
