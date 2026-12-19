import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setGeminiTestOverrides } from "@/lib/gemini";
import { upsertLead } from "@/lib/leads";
import { processDueSequences } from "@/lib/sequences";
import { createAndSendProForma } from "@/lib/quotes";
import { sendSmsToLead } from "@/lib/sms";
import { createUnsubscribeToken, sendEmailToLead, verifyUnsubscribeToken } from "@/lib/email";
import { sendWhatsAppToLead } from "@/lib/whatsapp";

type Row = Record<string, unknown>;

/**
 * Full-fidelity in-memory Supabase test harness covering all tables touched across the
 * lead lifecycle: capture -> scoring -> assignment/SLA -> sequences -> opt-out -> quote -> won.
 */
function createFullLifecycleMockSupabase() {
  const tables: Record<string, Row[]> = {
    leads: [],
    lead_activities: [],
    admin_users: [
      {
        email: "admin@thehoneypalaceafrica.com",
        display_name: "Ops Admin",
        role: "admin",
        active: true,
        tracks: ["b2c", "horeca", "manufacturer", "csr_beekeeping", "unknown"],
      },
      {
        email: "agent.b2c@thehoneypalaceafrica.com",
        display_name: "Ama Sales",
        role: "agent",
        active: true,
        tracks: ["b2c", "csr_beekeeping"],
      },
      {
        email: "agent.b2b@thehoneypalaceafrica.com",
        display_name: "Kofi B2B",
        role: "agent",
        active: true,
        tracks: ["horeca", "manufacturer"],
      },
    ],
    round_robin_state: [],
    notifications: [],
    sequences: [
      { id: "seq-b2c", slug: "b2c_nurture", name: "B2C Purity & Refill", track: "b2c", active: true },
      { id: "seq-horeca", slug: "horeca_nurture", name: "HoReCa Rate Card & Sample", track: "horeca", active: true },
      { id: "seq-mfg", slug: "manufacturer_nurture", name: "Manufacturer Spec & Compliance", track: "manufacturer", active: true },
      { id: "seq-csr", slug: "csr_beekeeping_nurture", name: "CSR & Beekeeping Impact", track: "csr_beekeeping", active: true },
    ],
    sequence_steps: [
      // B2C (Day 0, Day 3, Day 7, Day 30)
      { id: "b2c-0", sequence_id: "seq-b2c", step_order: 0, day_offset: 0, channel: "sms", purpose: "transactional", template_body: "Hi {{name}}, here is your Purity Guide + 10% code WELCOME10.", ai_prompt: null },
      { id: "b2c-1", sequence_id: "seq-b2c", step_order: 1, day_offset: 3, channel: "sms", purpose: "transactional", template_body: "Hi {{name}}, try our 5 home purity tests!", ai_prompt: null },
      { id: "b2c-2", sequence_id: "seq-b2c", step_order: 2, day_offset: 7, channel: "sms", purpose: "marketing", template_body: "Hi {{name}}, use WELCOME10 for 10% off 1L honey.", ai_prompt: null },
      { id: "b2c-3", sequence_id: "seq-b2c", step_order: 3, day_offset: 30, channel: "sms", purpose: "marketing", template_body: "Hi {{name}}, ready for a refill with PURE10?", ai_prompt: null },
      // HoReCa (Day 0, Day 3, Day 30)
      { id: "hor-0", sequence_id: "seq-horeca", step_order: 0, day_offset: 0, channel: "email", purpose: "transactional", subject: "HoReCa Rate Card", template_body: "Hi {{name}}, attached is our HoReCa bulk rate card (25L GHS 1,500 / promo GHS 1,380).", ai_prompt: null },
      { id: "hor-1", sequence_id: "seq-horeca", step_order: 1, day_offset: 3, channel: "sms", purpose: "transactional", template_body: "Hi {{name}}, checking in on your HoReCa sample kit.", ai_prompt: null },
      // Manufacturer (Day 0, Day 4)
      { id: "mfg-0", sequence_id: "seq-mfg", step_order: 0, day_offset: 0, channel: "email", purpose: "transactional", subject: "Spec & Compliance Pack", template_body: "Hi {{name}}, Ghana FDA, GSA & Halal compliance pack enclosed.", ai_prompt: null },
      { id: "mfg-1", sequence_id: "seq-mfg", step_order: 1, day_offset: 4, channel: "email", purpose: "transactional", subject: "Volume Quote Follow-Up", template_body: "Hi {{name}}, following up on your 25L bulk honey volume quote.", ai_prompt: null },
      // CSR / Beekeeping (Day 0, Day 5)
      { id: "csr-0", sequence_id: "seq-csr", step_order: 0, day_offset: 0, channel: "email", purpose: "transactional", subject: "CSR Impact Brochure", template_body: "Hi {{name}}, explore our Ghana rural beekeeping training & CSR partnerships.", ai_prompt: null },
      { id: "csr-1", sequence_id: "seq-csr", step_order: 1, day_offset: 5, channel: "email", purpose: "transactional", subject: "Beekeeping Case Study", template_body: "Hi {{name}}, here is our community apiary impact case study.", ai_prompt: null },
    ],
    sequence_enrollments: [],
    message_templates: [],
    messages: [],
    quotes: [],
    lead_promo_usages: [],
  };

  let seqCounter = 1;

  function makeBuilder(table: string) {
    if (!tables[table]) tables[table] = [];
    let op: "select" | "insert" | "update" | "upsert" = "select";
    let payload: Row | Row[] | null = null;
    const predicates: Array<(r: Row) => boolean> = [];
    let orderCol: string | null = null;
    let orderAsc = true;
    let limitN: number | null = null;

    const execute = async () => {
      const rows = tables[table];
      const matches = (r: Row) => predicates.every((fn) => fn(r));

      if (op === "insert" || op === "upsert") {
        const items = Array.isArray(payload) ? payload : [payload || {}];
        const inserted: Row[] = [];
        for (const item of items) {
          const rec: Row = {
            id: `00000000-0000-4000-8000-${String(seqCounter++).padStart(12, "0")}`,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...item,
          };
          rows.push(rec);
          inserted.push({ ...rec });
        }
        return { data: Array.isArray(payload) ? inserted : inserted[0], error: null };
      }

      if (op === "update") {
        const matched = rows.filter(matches);
        for (const r of matched) Object.assign(r, payload);
        return { data: matched.length ? { ...matched[0] } : null, error: null };
      }

      let matched = rows.filter(matches).map((r) => ({ ...r }));
      if (orderCol) {
        const col = orderCol;
        matched.sort((a, b) => {
          const av = a[col];
          const bv = b[col];
          if (typeof av === "number" && typeof bv === "number") return orderAsc ? av - bv : bv - av;
          return orderAsc
            ? String(av ?? "").localeCompare(String(bv ?? ""))
            : String(bv ?? "").localeCompare(String(av ?? ""));
        });
      }
      if (limitN !== null) matched = matched.slice(0, limitN);
      return { data: matched, error: null };
    };

    const builder = {
      select() { return builder; },
      insert(data: Row | Row[]) { op = "insert"; payload = data; return builder; },
      upsert(data: Row | Row[]) { op = "upsert"; payload = data; return builder; },
      update(data: Row) { op = "update"; payload = data; return builder; },
      eq(col: string, val: unknown) { predicates.push((r) => r[col] === val); return builder; },
      ilike(col: string, val: string) {
        predicates.push((r) => String(r[col] ?? "").toLowerCase() === val.toLowerCase());
        return builder;
      },
      in(col: string, vals: unknown[]) { predicates.push((r) => vals.includes(r[col])); return builder; },
      lte(col: string, iso: string) { predicates.push((r) => typeof r[col] === "string" && String(r[col]) <= iso); return builder; },
      gte(col: string, iso: string) { predicates.push((r) => typeof r[col] === "string" && String(r[col]) >= iso); return builder; },
      gt(col: string, iso: string) { predicates.push((r) => typeof r[col] === "string" && String(r[col]) > iso); return builder; },
      order(col: string, opts?: { ascending?: boolean }) { orderCol = col; orderAsc = opts?.ascending !== false; return builder; },
      limit(n: number) { limitN = n; return builder; },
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
      from(table: string) {
        return makeBuilder(table);
      },
    } as unknown as SupabaseClient,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setGeminiTestOverrides(null);
  delete process.env.EMAIL_UNSUBSCRIBE_SECRET;
  delete process.env.SMS_DRY_RUN;
  delete process.env.EMAIL_DRY_RUN;
  delete process.env.WHATSAPP_ENABLED;
  delete process.env.WHATSAPP_DRY_RUN;
});

describe("End-to-End QA: All 4 Tracks (Capture -> Score -> Sequence -> Quote -> Won) + Opt-Out", () => {
  it("runs complete lifecycle across B2C, HoReCa, Manufacturer, and CSR/Beekeeping tracks", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const startTime = new Date("2026-06-10T10:00:00.000Z"); // 10:00 Africa/Accra (within active send window)
    vi.setSystemTime(startTime);

    process.env.SMS_DRY_RUN = "true";
    process.env.EMAIL_DRY_RUN = "true";
    process.env.WHATSAPP_ENABLED = "true";
    process.env.WHATSAPP_DRY_RUN = "true";
    process.env.EMAIL_UNSUBSCRIBE_SECRET = "qa_test_unsubscribe_secret_32_chars";

    const mock = createFullLifecycleMockSupabase();

    // Mock Gemini qualification per track with deterministic, realistic responses
    setGeminiTestOverrides({
      logAiCall: () => {},
      generate: async ({ contents }) => {
        const text = String(contents);
        if (text.includes("Labadi Boutique Hotel")) {
          return {
            text: JSON.stringify({
              track: "horeca",
              score: 88,
              temperature: "hot",
              est_value_ghs: 2760,
              summary: "HoReCa kitchen seeking recurring 25L raw honey jerrycans.",
              reasons: ["Named hotel kitchen", "Clear 25L bulk volume", "Immediate Accra delivery"],
              next_action: "Send HoReCa rate card and offer sample kit today.",
              suggested_tags: ["horeca", "bulk-25l"],
            }),
          };
        }
        if (text.includes("Tema Natural Foods")) {
          return {
            text: JSON.stringify({
              track: "manufacturer",
              score: 84,
              temperature: "hot",
              est_value_ghs: 6900,
              summary: "Food manufacturer requesting FDA/GSA/Halal spec pack and 5x 25L quote.",
              reasons: ["Industrial food manufacturer", "Requested compliance pack"],
              next_action: "Send FDA/GSA/Halal compliance pack and volume pro-forma.",
              suggested_tags: ["manufacturer", "compliance"],
            }),
          };
        }
        if (text.includes("Volta Youth Foundation")) {
          return {
            text: JSON.stringify({
              track: "csr_beekeeping",
              score: 76,
              temperature: "hot",
              est_value_ghs: 15000,
              summary: "NGO inquiring about rural beekeeping training and CSR apiary sponsorship.",
              reasons: ["Funded youth livelihood programme", "Specific training cohort"],
              next_action: "Share CSR impact brochure and propose discovery call.",
              suggested_tags: ["csr", "training"],
            }),
          };
        }
        return {
          text: JSON.stringify({
            track: "b2c",
            score: 68,
            temperature: "warm",
            est_value_ghs: 265,
            summary: "Household buyer looking for pure raw honey gift bundle in East Legon.",
            reasons: ["Clear gift bundle interest", "Valid Ghanaian WhatsApp number"],
            next_action: "Share Purity Guide and Family Value Pack with WELCOME10.",
            suggested_tags: ["b2c", "gifting"],
          }),
        };
      },
    });

    // =========================================================================
    // TRACK 1: B2C (Capture -> Score -> Sequence Day 0 & Day 3 -> Quote HTML -> Won)
    // =========================================================================
    const b2cCapture = await upsertLead(
      {
        name: "Abena Osei",
        phone: "0244 100 001",
        email: "abena@example.gh",
        location: "East Legon, Accra",
        source: "lead_magnet",
        track: "b2c",
        interest: "Family Value Pack + Purity Guide",
        utm_source: "instagram",
        utm_medium: "social",
        utm_campaign: "landing-purity-guide",
        landing_page: "/purity-guide",
        promo_code: "WELCOME10",
        marketing_consent: true,
        consent_source: "landing_purity_guide",
        consent_text: "Yes, send me updates and offers on WhatsApp/SMS.",
      },
      { score: true, sb: mock.client }
    );
    expect(b2cCapture.isNew).toBe(true);
    expect(b2cCapture.lead.phone).toBe("233244100001");
    expect(b2cCapture.lead.track).toBe("b2c");
    expect(b2cCapture.lead.score).toBe(68);
    expect(b2cCapture.lead.assigned_to).toBeTruthy();

    // Day 0 sequence fires
    const seqDay0 = await processDueSequences({ now: new Date(), dryRun: true, sb: mock.client });
    expect(seqDay0.sent).toBeGreaterThanOrEqual(1);

    // Move B2C lead to quoted -> generate HTML fallback pro-forma with WELCOME10
    const b2cRow = mock.tables.leads.find((l) => l.id === b2cCapture.lead.id)!;
    b2cRow.stage = "quoted";
    const b2cQuote = await createAndSendProForma({
      leadId: String(b2cRow.id),
      quoteInput: {
        items: [{ sku: "bundle-family-value", quantity: 1 }], // GHS 265.50 = 26550 pesewas
        discountType: "percent",
        discountValue: 10,
        discountReason: "WELCOME10",
        deliveryMethod: "accra",
        deliveryFeeGhs: "30.00",
      },
      sb: mock.client,
      webhookUrlOverride: "",
    });
    // 26550 - 2655 (10%) + 3000 = 26895 pesewas (GHS 268.95)
    expect(b2cQuote.mode).toBe("html_fallback");
    expect(b2cQuote.calculated.totalPesewas).toBe(26895);
    expect(b2cQuote.printableHtml).toContain("GHS 268.95");

    // Mark B2C lead won -> verify sequence halts on next tick
    b2cRow.stage = "won";
    vi.setSystemTime(new Date("2026-06-13T10:00:00.000Z"));
    const seqAfterB2cWon = await processDueSequences({ now: new Date(), dryRun: true, sb: mock.client });
    expect(seqAfterB2cWon.halted).toBeGreaterThanOrEqual(1);

    // =========================================================================
    // TRACK 2: HoReCa (Capture -> Phone Dedupe -> Hot Score/SLA/Notify -> ERP Quote -> Won)
    // =========================================================================
    vi.setSystemTime(new Date("2026-06-14T10:00:00.000Z"));
    const horecaFirst = await upsertLead(
      {
        name: "Chef Yaw Mensah",
        company: "Labadi Boutique Hotel",
        phone: "0209 200 002",
        email: "procurement@labadihotel.example.gh",
        location: "Labadi, Accra",
        source: "bulk_quote",
        track: "horeca",
        interest: "2 x 25L raw honey jerrycans monthly",
        marketing_consent: true,
      },
      { score: true, sb: mock.client }
    );
    expect(horecaFirst.isNew).toBe(true);
    expect(horecaFirst.lead.score).toBe(88);
    expect(horecaFirst.lead.temperature).toBe("hot");
    expect(horecaFirst.lead.sla_due_at).toBeTruthy();

    // Hot lead created notification(s)
    expect(mock.tables.notifications.some((n) => n.lead_id === horecaFirst.lead.id)).toBe(true);

    // Fire HoReCa Day 0 sequence (email from purchases@thehoneypalaceafrica.com)
    const seqHoreca = await processDueSequences({ now: new Date(), dryRun: true, sb: mock.client });
    expect(seqHoreca.sent).toBeGreaterThanOrEqual(1);

    // Same contact replies / submits again with +233 format -> MUST MERGE AND halt active sequence
    const horecaDup = await upsertLead(
      {
        phone: "+233 209 200 002",
        message: "Also interested in 250ml room gift jars",
        source: "website_form",
      },
      { score: false, sb: mock.client }
    );
    expect(horecaDup.isNew).toBe(false);
    expect(horecaDup.lead.id).toBe(horecaFirst.lead.id);
    const horecaEnroll = mock.tables.sequence_enrollments.find((e) => e.lead_id === horecaFirst.lead.id);
    expect(horecaEnroll?.status).toBe("stopped");
    expect(horecaEnroll?.stopped_reason).toBe("Lead replied");

    // Move to quoted -> push Pro-Forma to ERP webhook (mocked) -> store quote ID + Paystack URL
    const horecaRow = mock.tables.leads.find((l) => l.id === horecaFirst.lead.id)!;
    horecaRow.stage = "quoted";
    const erpFetch: typeof fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({ quote_id: "ERP-HORECA-77", paystack_url: "https://paystack.com/pay/horeca-77" }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );
    const horecaQuote = await createAndSendProForma({
      leadId: String(horecaRow.id),
      quoteInput: {
        items: [{ sku: "honey-25l", quantity: 2, usePromoPrice: true }],
        deliveryMethod: "accra",
        deliveryFeeGhs: "50.00",
      },
      sb: mock.client,
      fetchImpl: erpFetch,
      webhookUrlOverride: "https://erp.thehoneypalaceafrica.com/webhooks/quotes",
      webhookSecretOverride: "erp_qa_secret_1234",
    });
    expect(horecaQuote.mode).toBe("erp_webhook");
    expect(horecaQuote.erpQuoteId).toBe("ERP-HORECA-77");
    expect(horecaQuote.paystackUrl).toBe("https://paystack.com/pay/horeca-77");
    expect(horecaRow.latest_quote_id).toBe("ERP-HORECA-77");
    expect(horecaRow.latest_quote_paystack_url).toBe("https://paystack.com/pay/horeca-77");
    horecaRow.stage = "won";

    // =========================================================================
    // TRACK 3: Manufacturer (Capture -> Score -> Sequence -> Bulk Quote -> Won)
    // =========================================================================
    vi.setSystemTime(new Date("2026-06-15T10:00:00.000Z"));
    const mfgCapture = await upsertLead(
      {
        name: "Dr. Kofi Boateng",
        company: "Tema Natural Foods",
        phone: "0551 300 003",
        email: "qa@temanaturalfoods.example.gh",
        location: "Tema Industrial Area",
        source: "bulk_quote",
        track: "manufacturer",
        interest: "5 x 25L raw honey with FDA/GSA/Halal certs",
        marketing_consent: true,
      },
      { score: true, sb: mock.client }
    );
    expect(mfgCapture.lead.track).toBe("manufacturer");
    expect(mfgCapture.lead.score).toBe(84);

    const seqMfg = await processDueSequences({ now: new Date(), dryRun: true, sb: mock.client });
    expect(seqMfg.sent).toBeGreaterThanOrEqual(1);

    const mfgRow = mock.tables.leads.find((l) => l.id === mfgCapture.lead.id)!;
    mfgRow.stage = "quoted";
    const mfgQuote = await createAndSendProForma({
      leadId: String(mfgRow.id),
      quoteInput: {
        items: [{ sku: "honey-25l", quantity: 5, usePromoPrice: true }], // 5 x 1380 = GHS 6,900.00
        discountType: "percent",
        discountValue: 15,
        discountReason: "EXPO15",
        deliveryMethod: "nationwide",
        deliveryFeeGhs: "150.00",
      },
      sb: mock.client,
      webhookUrlOverride: "",
    });
    // 690000 - 103500 + 15000 = 601500 pesewas (GHS 6,015.00)
    expect(mfgQuote.calculated.totalPesewas).toBe(601500);
    mfgRow.stage = "won";

    // =========================================================================
    // TRACK 4: CSR / Beekeeping (Capture -> Score -> Sequence -> Won) + Opt-Out Suppression
    // =========================================================================
    vi.setSystemTime(new Date("2026-06-16T10:00:00.000Z"));
    const csrCapture = await upsertLead(
      {
        name: "Efua Agyeman",
        company: "Volta Youth Foundation",
        phone: "0267 400 004",
        email: "efua@voltayouth.example.gh",
        location: "Ho, Volta Region",
        source: "website_form",
        track: "csr_beekeeping",
        interest: "Sponsor 20 youth beekeeping kits & training",
        marketing_consent: true,
      },
      { score: true, sb: mock.client }
    );
    expect(csrCapture.lead.track).toBe("csr_beekeeping");
    expect(csrCapture.lead.score).toBe(76);

    const seqCsr = await processDueSequences({ now: new Date(), dryRun: true, sb: mock.client });
    expect(seqCsr.sent).toBeGreaterThanOrEqual(1);

    const csrRow = mock.tables.leads.find((l) => l.id === csrCapture.lead.id)!;
    csrRow.stage = "won";

    // Opt-out verification on a separate opted-out contact:
    // 1) Signed unsubscribe token round-trips cleanly
    const unsubLead = await upsertLead(
      {
        name: "Kwesi OptOut",
        phone: "0244 999 888",
        email: "kwesi.optout@example.gh",
        track: "b2c",
        marketing_consent: true,
      },
      { score: false, sb: mock.client }
    );
    const token = createUnsubscribeToken(String(unsubLead.lead.id), "kwesi.optout@example.gh");
    const verified = verifyUnsubscribeToken(token);
    expect(verified).toEqual({
      leadId: String(unsubLead.lead.id),
      email: "kwesi.optout@example.gh",
    });

    // 2) Inbound STOP keyword triggers immediate global opt-out & halts active sequences
    const stopRes = await upsertLead(
      {
        phone: "0244 999 888",
        message: "STOP",
        source: "whatsapp",
      },
      { score: false, sb: mock.client }
    );
    expect(stopRes.lead.opted_out).toBe(true);

    // 3) All outbound channels (SMS, Email, WhatsApp) refuse to send to opted-out lead
    const smsBlocked = await sendSmsToLead({
      leadId: String(unsubLead.lead.id),
      body: "Promo offer",
      purpose: "transactional",
      sb: mock.client,
    });
    expect(smsBlocked.ok).toBe(false);
    if (!smsBlocked.ok) expect(smsBlocked.error).toMatch(/opted out|suppressed/i);

    const emailBlocked = await sendEmailToLead({
      leadId: String(unsubLead.lead.id),
      subject: "Follow up",
      body: "Hello",
      purpose: "transactional",
      sb: mock.client,
    });
    expect(emailBlocked.ok).toBe(false);
    if (!emailBlocked.ok) expect(emailBlocked.error).toMatch(/opted out|suppressed/i);

    const waBlocked = await sendWhatsAppToLead({
      leadId: String(unsubLead.lead.id),
      body: "Hello on WhatsApp",
      purpose: "transactional",
      sb: mock.client,
    });
    expect(waBlocked.ok).toBe(false);
    if (!waBlocked.ok) expect(waBlocked.error).toMatch(/opted out|suppressed/i);

    // Final assertion: all 4 primary track leads reached 'won' cleanly
    const wonTracks = mock.tables.leads.filter((l) => l.stage === "won").map((l) => l.track);
    expect(wonTracks).toEqual(expect.arrayContaining(["b2c", "horeca", "manufacturer", "csr_beekeeping"]));
  });
});
