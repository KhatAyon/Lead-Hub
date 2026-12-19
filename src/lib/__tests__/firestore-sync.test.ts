import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatSyncReport,
  getFirestoreCollectionSpecs,
  mapFirestoreDocToLeadInput,
  parseServiceAccount,
  syncFirestoreToSupabase,
  type FirestoreDocRecord,
  type ReadOnlyFirestoreSource,
} from "@/lib/firestore-sync";

type Row = Record<string, unknown>;

function createSyncMockSupabase(initialLeads: Row[] = []) {
  const tables: {
    leads: Row[];
    lead_activities: Row[];
    sync_state: Row[];
    sequence_enrollments: Row[];
  } = {
    leads: initialLeads.map((l) => ({ ...l })),
    lead_activities: [],
    sync_state: [],
    sequence_enrollments: [],
  };

  function makeBuilder(table: keyof typeof tables) {
    let op: "select" | "insert" | "update" | "upsert" = "select";
    let payload: Row | null = null;
    let conflictCol = "source_key";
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

function createMockFirestoreSource(collections: Record<string, FirestoreDocRecord[]>): ReadOnlyFirestoreSource {
  return {
    async readCollection(collectionName: string, since: Date | null): Promise<FirestoreDocRecord[]> {
      const docs = collections[collectionName] || [];
      if (!since) return docs.map((d) => ({ ...d, data: { ...d.data } }));
      // Mimic Firestore >= updatedAt incremental query
      return docs
        .filter((d) => {
          const ts = d.data.updatedAt ?? d.data.createdAt ?? d.updateTime;
          const date =
            ts instanceof Date
              ? ts
              : typeof ts === "string"
                ? new Date(ts)
                : ts && typeof ts === "object" && "toDate" in ts
                  ? (ts as { toDate: () => Date }).toDate()
                  : null;
          return !date || date.getTime() >= since.getTime();
        })
        .map((d) => ({ ...d, data: { ...d.data } }));
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.CRON_SECRET;
  delete process.env.FIREBASE_SERVICE_ACCOUNT;
});

describe("parseServiceAccount", () => {
  it("parses raw JSON and base64-encoded JSON and unescapes private_key newlines", () => {
    const raw = JSON.stringify({
      project_id: "honey-palace-prod",
      client_email: "sync@honey-palace-prod.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----",
    });

    const parsed = parseServiceAccount(raw);
    expect(parsed.projectId).toBe("honey-palace-prod");
    expect(parsed.clientEmail).toBe("sync@honey-palace-prod.iam.gserviceaccount.com");
    expect(parsed.privateKey).toContain("\nabc\n");

    const b64 = Buffer.from(raw, "utf8").toString("base64");
    const parsedB64 = parseServiceAccount(b64);
    expect(parsedB64.projectId).toBe("honey-palace-prod");
  });

  it("throws clear errors on missing or invalid JSON", () => {
    expect(() => parseServiceAccount("")).toThrow("FIREBASE_SERVICE_ACCOUNT env var is not configured");
    expect(() => parseServiceAccount("not-json")).toThrow("not valid JSON");
    expect(() => parseServiceAccount(JSON.stringify({ project_id: "x" }))).toThrow("missing project_id");
  });
});

describe("mapFirestoreDocToLeadInput", () => {
  it("maps fields across all four collections and preserves source tags", () => {
    const specs = Object.fromEntries(getFirestoreCollectionSpecs({}).map((s) => [s.key, s]));

    const cust = mapFirestoreDocToLeadInput(specs.customers, {
      id: "cust_1",
      data: {
        firstName: "Akosua",
        lastName: "Mensah",
        phoneNumber: "0244 555 111",
        email: "AKOSUA@example.com",
        city: "East Legon, Accra",
        updatedAt: { toDate: () => new Date("2026-05-01T10:00:00Z") },
      },
    });
    expect(cust.phone).toBe("233244555111");
    expect(cust.email).toBe("akosua@example.com");
    expect(cust.leadInput.name).toBe("Akosua Mensah");
    expect(cust.leadInput.source).toBe("import");
    expect(cust.leadInput.tags).toEqual(["firestore", "customer"]);

    const news = mapFirestoreDocToLeadInput(specs.newsletter, {
      id: "news_1",
      data: {
        email: "reader@example.com",
        subscribed: true,
        updatedAt: { _seconds: 1777630000, _nanoseconds: 0 },
      },
    });
    expect(news.leadInput.source).toBe("newsletter");
    expect(news.leadInput.tags).toEqual(["firestore", "newsletter"]);
    expect(news.leadInput.marketing_consent).toBe(true);
    expect(news.leadInput.consent_status).toBe("granted");

    const inq = mapFirestoreDocToLeadInput(specs.inquiries, {
      id: "inq_1",
      data: {
        fullName: "Yaw Boateng",
        whatsapp: "+233501234567",
        subject: "Wedding honey favors",
        message: "Looking for 150 mini jars in July.",
        updatedAt: "2026-05-02T09:00:00Z",
      },
    });
    expect(inq.leadInput.source).toBe("contact");
    expect(inq.leadInput.tags).toEqual(["firestore", "contact"]);
    expect(inq.leadInput.interest).toContain("Wedding honey favors");

    const bulk = mapFirestoreDocToLeadInput(specs.bulk_quotes, {
      id: "bq_1",
      data: {
        contactName: "Esi Owusu",
        businessName: "Palm Bay Hotel",
        phone: "233551234567",
        product: "25L Raw Honey Jerrycan",
        quantity: "4 jerrycans",
        frequency: "monthly",
        businessType: "Hotel",
        stage: "new", // should NEVER override staff stage
        updatedAt: "2026-05-03T12:00:00Z",
      },
    });
    expect(bulk.leadInput.source).toBe("bulk_quote");
    expect(bulk.leadInput.tags).toEqual(["firestore", "bulk_quote"]);
    expect(bulk.leadInput.company).toBe("Palm Bay Hotel");
    expect(bulk.leadInput.interest).toContain("25L Raw Honey Jerrycan");
    expect(bulk.leadInput.interest).toContain("4 jerrycans");
  });
});

describe("syncFirestoreToSupabase (dry-run, stage preservation, tags, incremental idempotency)", () => {
  const buildDataset = () => ({
    customers: [
      {
        id: "c_existing",
        data: {
          name: "Existing Staff Lead",
          phone: "0244000001",
          stage: "new",
          updatedAt: new Date("2026-05-01T08:00:00Z"),
        },
      },
      {
        id: "c_won",
        data: {
          name: "Already Won Customer",
          phone: "0244000099",
          updatedAt: new Date("2026-05-01T08:30:00Z"),
        },
      },
      {
        id: "c_new",
        data: {
          name: "Kofi Asante",
          phone: "0201112222",
          updatedAt: new Date("2026-05-01T09:00:00Z"),
        },
      },
      {
        id: "c_empty",
        data: {
          phone: "invalid",
          email: "not-an-email",
          updatedAt: new Date("2026-05-01T09:30:00Z"),
        },
      },
    ],
    newsletter_subscribers: [
      {
        id: "n_same_as_kofi",
        data: {
          phone: "+233201112222",
          email: "kofi.asante@example.com",
          subscribed: true,
          updatedAt: new Date("2026-05-01T10:00:00Z"),
        },
      },
    ],
    inquiries: [
      {
        id: "i_1",
        data: {
          name: "Abena Darko",
          email: "abena@bakery.example.com",
          subject: "Wholesale enquiry",
          message: "Do you supply bakeries in Kumasi?",
          updatedAt: new Date("2026-05-01T11:00:00Z"),
        },
      },
    ],
    bulk_quotes: [
      {
        id: "b_1",
        data: {
          name: "Kwesi Appiah",
          company: "Gold Coast Foods",
          phone: "0559998888",
          product: "200L Drum",
          quantity: "2 drums",
          updatedAt: new Date("2026-05-01T12:00:00Z"),
        },
      },
    ],
  });

  it("dry-run prints accurate would-create / would-merge / skipped counts without writing to Supabase", async () => {
    const sbMock = createSyncMockSupabase([
      {
        id: "11111111-1111-4111-8111-111111111111",
        name: "Existing Staff Lead",
        phone: "233244000001",
        stage: "quoted",
        tags: ["vip"],
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        name: "Already Won Customer",
        phone: "233244000099",
        stage: "won",
        tags: [],
      },
    ]);
    const fsSource = createMockFirestoreSource(buildDataset());

    const summary = await syncFirestoreToSupabase({
      dryRun: true,
      firestoreSource: fsSource,
      sb: sbMock.client,
    });

    expect(summary.ok).toBe(true);
    expect(summary.dryRun).toBe(true);
    // 7 docs total:
    // - c_existing -> would merge (exists in Supabase)
    // - c_won -> would merge (exists in Supabase)
    // - c_new -> would create
    // - c_empty -> skipped
    // - n_same_as_kofi -> would merge (deduped against c_new in same dry-run!)
    // - i_1 -> would create
    // - b_1 -> would create
    expect(summary.totals).toEqual({ read: 7, created: 3, merged: 3, skipped: 1 });

    // Dry-run performs ZERO writes to Supabase
    expect(sbMock.tables.leads).toHaveLength(2);
    expect(sbMock.tables.lead_activities).toHaveLength(0);
    expect(sbMock.tables.sync_state).toHaveLength(0);

    // Report shows expected dry-run column headers and contains no raw PII
    const report = formatSyncReport(summary);
    expect(report).toContain("DRY RUN");
    expect(report).toContain("Would Create");
    expect(report).toContain("Would Merge");
    expect(report).toContain("Skipped");
    expect(report).not.toContain("233201112222");
    expect(report).not.toContain("abena@bakery.example.com");
  });

  it("real run preserves staff-changed stage & source tags, tracks sync_state cursors, and is idempotent on repeat runs", async () => {
    const dataset = buildDataset();
    const sbMock = createSyncMockSupabase([
      {
        id: "11111111-1111-4111-8111-111111111111",
        name: "Existing Staff Lead",
        phone: "233244000001",
        stage: "quoted",
        tags: ["vip"],
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        name: "Already Won Customer",
        phone: "233244000099",
        stage: "won",
        tags: [],
      },
    ]);
    const fsSource = createMockFirestoreSource(dataset);

    // 1st real run
    const run1 = await syncFirestoreToSupabase({
      dryRun: false,
      firestoreSource: fsSource,
      sb: sbMock.client,
    });
    expect(run1.ok).toBe(true);
    expect(run1.totals).toEqual({ read: 7, created: 3, merged: 3, skipped: 1 });
    expect(sbMock.tables.leads).toHaveLength(5);

    // Staff-changed stages NEVER overwritten (including quoted and won!)
    const quotedLead = sbMock.tables.leads.find((l) => l.phone === "233244000001");
    const wonLead = sbMock.tables.leads.find((l) => l.phone === "233244000099");
    expect(quotedLead?.stage).toBe("quoted");
    expect(quotedLead?.tags).toEqual(["vip", "firestore", "customer"]);
    expect(wonLead?.stage).toBe("won");

    // Cross-collection merged lead (customers + newsletter) preserves BOTH source tags & email backfill
    const kofi = sbMock.tables.leads.find((l) => l.phone === "233201112222");
    expect(kofi?.email).toBe("kofi.asante@example.com");
    expect(kofi?.tags).toEqual(["firestore", "customer", "newsletter"]);
    expect(kofi?.marketing_consent).toBe(true);

    // Inquiries & bulk quotes preserve contact / bulk_quote source tags
    const abena = sbMock.tables.leads.find((l) => l.email === "abena@bakery.example.com");
    expect(abena?.source).toBe("contact");
    expect(abena?.tags).toEqual(["firestore", "contact"]);

    const kwesi = sbMock.tables.leads.find((l) => l.phone === "233559998888");
    expect(kwesi?.source).toBe("bulk_quote");
    expect(kwesi?.tags).toEqual(["firestore", "bulk_quote"]);

    // sync_state persisted for all 4 collections
    expect(sbMock.tables.sync_state).toHaveLength(4);
    expect(sbMock.tables.sync_state.every((s) => s.last_status === "ok" && Boolean(s.last_synced_at))).toBe(true);

    const activitiesAfterRun1 = sbMock.tables.lead_activities.length;

    // 2nd real run immediately after -> strictly incremental, 0 processed (idempotent)
    const run2 = await syncFirestoreToSupabase({
      dryRun: false,
      firestoreSource: fsSource,
      sb: sbMock.client,
    });
    expect(run2.ok).toBe(true);
    expect(run2.totals).toEqual({ read: 0, created: 0, merged: 0, skipped: 0 });
    expect(sbMock.tables.leads).toHaveLength(5);
    expect(sbMock.tables.lead_activities.length).toBe(activitiesAfterRun1);

    // 3rd run after adding 1 new bulk quote with newer updatedAt -> only syncs the new doc
    dataset.bulk_quotes.push({
      id: "b_2",
      data: {
        name: "Nana Yeboah",
        company: "Accra Roasters",
        phone: "0267776666",
        product: "5kg Bucket",
        quantity: "10 buckets",
        updatedAt: new Date("2026-05-02T14:00:00Z"),
      },
    });
    const run3 = await syncFirestoreToSupabase({
      dryRun: false,
      firestoreSource: fsSource,
      sb: sbMock.client,
    });
    expect(run3.totals).toEqual({ read: 1, created: 1, merged: 0, skipped: 0 });
    expect(sbMock.tables.leads).toHaveLength(6);

    // 4th run with full=true -> idempotent (no duplicate leads, tags, interest, or stage overwrite)
    const activitiesBeforeFull = sbMock.tables.lead_activities.length;
    const runFull = await syncFirestoreToSupabase({
      dryRun: false,
      full: true,
      firestoreSource: fsSource,
      sb: sbMock.client,
    });
    expect(runFull.ok).toBe(true);
    expect(runFull.totals.created).toBe(0);
    expect(sbMock.tables.leads).toHaveLength(6);
    expect(sbMock.tables.leads.find((l) => l.phone === "233244000001")?.stage).toBe("quoted");
    expect(sbMock.tables.leads.find((l) => l.phone === "233244000099")?.stage).toBe("won");
    expect(sbMock.tables.leads.find((l) => l.phone === "233201112222")?.tags).toEqual([
      "firestore",
      "customer",
      "newsletter",
    ]);
    expect(sbMock.tables.lead_activities.length).toBe(activitiesBeforeFull);
  });
});

describe("Cron route /api/cron/firestore-sync auth & validation", () => {
  it("enforces CRON_SECRET and validates collection query params", async () => {
    const { GET } = await import("@/app/api/cron/firestore-sync/route");

    const unconfigured = await GET(new Request("https://example.com/api/cron/firestore-sync"));
    expect(unconfigured.status).toBe(503);

    process.env.CRON_SECRET = "super-secret-cron-key";
    const unauthorized = await GET(
      new Request("https://example.com/api/cron/firestore-sync", {
        headers: { authorization: "Bearer wrong-key" },
      })
    );
    expect(unauthorized.status).toBe(401);

    const badCollection = await GET(
      new Request("https://example.com/api/cron/firestore-sync?collections=bogus", {
        headers: { authorization: "Bearer super-secret-cron-key" },
      })
    );
    expect(badCollection.status).toBe(400);

    // Valid auth without FIREBASE_SERVICE_ACCOUNT returns 503 cleanly
    const noFirebase = await GET(
      new Request("https://example.com/api/cron/firestore-sync?dry_run=true", {
        headers: { authorization: "Bearer super-secret-cron-key" },
      })
    );
    expect(noFirebase.status).toBe(503);
  });
});
