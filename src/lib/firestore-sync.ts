import type { SupabaseClient } from "@supabase/supabase-js";
import { cert, getApps, initializeApp, type ServiceAccount } from "firebase-admin/app";
import { getFirestore, Timestamp, type Firestore, type QueryDocumentSnapshot } from "firebase-admin/firestore";
import { supabaseAdmin } from "./supabase/admin";
import { normaliseEmail, normalisePhone, upsertLead, type LeadInput } from "./leads";
import { sanitizeSingleLine, sanitizeText } from "./sanitize";
import { logger } from "./logger";

const FIRESTORE_APP_NAME = "honey-palace-readonly-sync";

export type FirestoreCollectionKey = "customers" | "newsletter" | "inquiries" | "bulk_quotes";

export type FirestoreCollectionSpec = {
  key: FirestoreCollectionKey;
  sourceKey: string;
  collectionName: string;
  leadSource: string;
  sourceTags: string[];
};

export type FirestoreDocRecord = {
  id: string;
  data: Record<string, unknown>;
  createTime?: Date | null;
  updateTime?: Date | null;
};

/**
 * Strictly read-only abstraction over Firestore.
 * Exposes no write, update, delete, or batch methods so the sync cannot mutate production Firestore.
 */
export interface ReadOnlyFirestoreSource {
  readCollection(collectionName: string, since: Date | null): Promise<FirestoreDocRecord[]>;
}

export function getFirestoreCollectionSpecs(
  env: Record<string, string | undefined> = process.env
): FirestoreCollectionSpec[] {
  return [
    {
      key: "customers",
      sourceKey: "firestore:customers",
      collectionName: env.FIRESTORE_COLLECTION_CUSTOMERS?.trim() || "customers",
      leadSource: "import",
      sourceTags: ["firestore", "customer"],
    },
    {
      key: "newsletter",
      sourceKey: "firestore:newsletter",
      collectionName: env.FIRESTORE_COLLECTION_NEWSLETTER?.trim() || "newsletter_subscribers",
      leadSource: "newsletter",
      sourceTags: ["firestore", "newsletter"],
    },
    {
      key: "inquiries",
      sourceKey: "firestore:inquiries",
      collectionName: env.FIRESTORE_COLLECTION_INQUIRIES?.trim() || "inquiries",
      leadSource: "contact",
      sourceTags: ["firestore", "contact"],
    },
    {
      key: "bulk_quotes",
      sourceKey: "firestore:bulk_quotes",
      collectionName: env.FIRESTORE_COLLECTION_BULK_QUOTES?.trim() || "bulk_quotes",
      leadSource: "bulk_quote",
      sourceTags: ["firestore", "bulk_quote"],
    },
  ];
}

/** Parses FIREBASE_SERVICE_ACCOUNT (raw JSON or base64-encoded JSON) safely. */
export function parseServiceAccount(raw?: string): ServiceAccount {
  const value = (raw ?? process.env.FIREBASE_SERVICE_ACCOUNT ?? "").trim();
  if (!value) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT env var is not configured.");
  }

  let jsonText = value;
  if (!value.startsWith("{")) {
    try {
      const decoded = Buffer.from(value, "base64").toString("utf8").trim();
      if (decoded.startsWith("{")) jsonText = decoded;
    } catch {
      // fall through to JSON.parse error
    }
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(jsonText) as Record<string, unknown>;
  } catch {
    throw new Error("FIREBASE_SERVICE_ACCOUNT is not valid JSON.");
  }

  const projectId = String(parsed.project_id || parsed.projectId || "").trim();
  const clientEmail = String(parsed.client_email || parsed.clientEmail || "").trim();
  const privateKey = String(parsed.private_key || parsed.privateKey || "").replace(/\\n/g, "\n").trim();

  if (!projectId || !clientEmail || !privateKey) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT is missing project_id, client_email, or private_key.");
  }

  return { projectId, clientEmail, privateKey };
}

function getReadOnlyFirestoreClient(serviceAccountRaw?: string): Firestore {
  const existing = getApps().find((a) => a.name === FIRESTORE_APP_NAME);
  if (existing) return getFirestore(existing);
  const serviceAccount = parseServiceAccount(serviceAccountRaw);
  const app = initializeApp({ credential: cert(serviceAccount) }, FIRESTORE_APP_NAME);
  return getFirestore(app);
}

function snapshotToRecord(doc: QueryDocumentSnapshot): FirestoreDocRecord {
  return {
    id: doc.id,
    data: (doc.data() || {}) as Record<string, unknown>,
    createTime: doc.createTime ? doc.createTime.toDate() : null,
    updateTime: doc.updateTime ? doc.updateTime.toDate() : null,
  };
}

/**
 * Creates a read-only Firestore reader backed by firebase-admin.
 * Uses only `.get()` queries and never calls set/add/update/delete/batch.
 */
export function createAdminFirestoreReadOnlySource(serviceAccountRaw?: string): ReadOnlyFirestoreSource {
  const db = getReadOnlyFirestoreClient(serviceAccountRaw);

  return {
    async readCollection(collectionName: string, since: Date | null): Promise<FirestoreDocRecord[]> {
      const colRef = db.collection(collectionName);
      if (!since) {
        const snap = await colRef.get();
        return snap.docs.map(snapshotToRecord);
      }

      const sinceTs = Timestamp.fromDate(since);
      const seen = new Map<string, FirestoreDocRecord>();
      let indexedQuerySucceeded = false;

      // Incremental read-only query on updatedAt (primary) and createdAt (fallback for append-only collections)
      try {
        const updatedSnap = await colRef.where("updatedAt", ">=", sinceTs).orderBy("updatedAt", "asc").get();
        indexedQuerySucceeded = true;
        for (const doc of updatedSnap.docs) seen.set(doc.id, snapshotToRecord(doc));
      } catch {
        // Ignore if collection lacks index or updatedAt field
      }

      try {
        const createdSnap = await colRef.where("createdAt", ">=", sinceTs).orderBy("createdAt", "asc").get();
        indexedQuerySucceeded = true;
        for (const doc of createdSnap.docs) {
          if (!seen.has(doc.id)) seen.set(doc.id, snapshotToRecord(doc));
        }
      } catch {
        // Ignore if createdAt query fails
      }

      // Only fall back to full collection read if both indexed timestamp queries failed
      if (!indexedQuerySucceeded) {
        const snap = await colRef.get();
        return snap.docs.map(snapshotToRecord);
      }

      return Array.from(seen.values());
    },
  };
}

// ---------------------------------------------------------------- timestamp & field mapping
export function parseFirestoreDate(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null;
  if (typeof value === "object" && value !== null) {
    const obj = value as Record<string, unknown>;
    if (typeof obj.toDate === "function") {
      try {
        const d = (obj.toDate as () => Date)();
        return d instanceof Date && Number.isFinite(d.getTime()) ? d : null;
      } catch {
        return null;
      }
    }
    const sec = obj._seconds ?? obj.seconds;
    const nano = obj._nanoseconds ?? obj.nanoseconds ?? 0;
    if (typeof sec === "number" && Number.isFinite(sec)) {
      const d = new Date(sec * 1000 + Math.floor(Number(nano || 0) / 1_000_000));
      return Number.isFinite(d.getTime()) ? d : null;
    }
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isFinite(d.getTime()) ? d : null;
  }
  if (typeof value === "string" && value.trim()) {
    const d = new Date(value.trim());
    return Number.isFinite(d.getTime()) ? d : null;
  }
  return null;
}

export function extractDocUpdatedAt(doc: FirestoreDocRecord): Date | null {
  const d = doc.data || {};
  const candidates = [
    d.updatedAt,
    d.updated_at,
    d.modifiedAt,
    d.modified_at,
    d.createdAt,
    d.created_at,
    d.submittedAt,
    d.subscribedAt,
    d.timestamp,
    doc.updateTime,
    doc.createTime,
  ];
  for (const c of candidates) {
    const parsed = parseFirestoreDate(c);
    if (parsed) return parsed;
  }
  return null;
}

function firstString(data: Record<string, unknown>, keys: string[], maxLen = 200): string | null {
  for (const k of keys) {
    const v = data[k];
    if (typeof v === "string" && v.trim()) {
      const clean = sanitizeSingleLine(v, maxLen);
      if (clean) return clean;
    }
  }
  return null;
}

function firstText(data: Record<string, unknown>, keys: string[], maxLen = 3000): string | null {
  for (const k of keys) {
    const v = data[k];
    if (typeof v === "string" && v.trim()) {
      const clean = sanitizeText(v, maxLen);
      if (clean) return clean;
    }
  }
  return null;
}

function extractName(data: Record<string, unknown>): string | null {
  const direct = firstString(data, [
    "name",
    "fullName",
    "full_name",
    "contactName",
    "contact_name",
    "customerName",
    "customer_name",
    "displayName",
  ]);
  if (direct) return direct;

  const first = firstString(data, ["firstName", "first_name"], 100);
  const last = firstString(data, ["lastName", "last_name"], 100);
  const combined = [first, last].filter(Boolean).join(" ").trim();
  return combined || null;
}

function extractLocation(data: Record<string, unknown>): string | null {
  const direct = firstString(data, ["location", "city", "region", "area", "deliveryLocation"]);
  if (direct) return direct;
  if (typeof data.address === "string") return sanitizeSingleLine(data.address, 200) || null;
  if (typeof data.address === "object" && data.address !== null) {
    const addr = data.address as Record<string, unknown>;
    const parts = [
      firstString(addr, ["city", "town", "area"], 80),
      firstString(addr, ["region", "state"], 80),
      firstString(addr, ["country"], 60),
    ].filter(Boolean);
    if (parts.length > 0) return parts.join(", ");
  }
  return null;
}

function extractInterest(spec: FirestoreCollectionSpec, data: Record<string, unknown>): string | null {
  const parts: string[] = [];
  const push = (label: string | null, val: unknown) => {
    if (typeof val === "string" && val.trim()) {
      const clean = sanitizeSingleLine(val, 250);
      if (clean) parts.push(label ? `${label}: ${clean}` : clean);
    } else if (typeof val === "number" && Number.isFinite(val)) {
      parts.push(label ? `${label}: ${val}` : String(val));
    } else if (Array.isArray(val)) {
      const joined = val
        .map((x) => (typeof x === "string" ? sanitizeSingleLine(x, 80) : ""))
        .filter(Boolean)
        .join(", ");
      if (joined) parts.push(label ? `${label}: ${joined}` : joined);
    }
  };

  push(null, data.interest || data.productInterest || data.product_interest || data.subject || data.topic);

  if (spec.key === "bulk_quotes") {
    push("Product", data.product || data.products || data.honeyType || data.packSize || data.pack_size);
    push("Qty", data.quantity || data.volume || data.estimatedVolume || data.litres || data.liters);
    push("Frequency", data.frequency || data.orderFrequency || data.deliveryFrequency);
    push("Type", data.businessType || data.business_type || data.segment);
  } else if (spec.key === "inquiries") {
    push("Type", data.inquiryType || data.inquiry_type || data.category);
    push("Product", data.product || data.products);
  } else if (spec.key === "customers") {
    push("Orders", data.orderCount ?? data.orders_count ?? data.totalOrders);
    push("Last product", data.lastProduct || data.favoriteProduct);
  } else if (spec.key === "newsletter") {
    push(null, data.segment || data.preferences || "Newsletter subscriber");
  }

  const deduped = Array.from(new Set(parts)).join(" · ").slice(0, 1000);
  return deduped || null;
}

function extractConsent(spec: FirestoreCollectionSpec, data: Record<string, unknown>, updatedAt: Date | null) {
  const statusStr = typeof data.status === "string" ? data.status.trim().toLowerCase() : "";
  const explicitlyOptedOut =
    data.unsubscribed === true ||
    data.optedOut === true ||
    data.opted_out === true ||
    statusStr === "unsubscribed" ||
    statusStr === "opted_out" ||
    data.marketingConsent === false ||
    data.marketing_consent === false;

  if (explicitlyOptedOut) {
    return {
      marketing_consent: false as boolean | null,
      consent_status: "declined" as const,
      consent_source: spec.sourceKey,
      consent_at: updatedAt ? updatedAt.toISOString() : null,
    };
  }

  const explicitlyGranted =
    data.marketingConsent === true ||
    data.marketing_consent === true ||
    data.consent === true ||
    (spec.key === "newsletter" &&
      (data.subscribed === true || data.active === true || statusStr === "subscribed" || statusStr === "active"));

  if (explicitlyGranted) {
    return {
      marketing_consent: true as boolean | null,
      consent_status: "granted" as const,
      consent_source: spec.sourceKey,
      consent_at: updatedAt ? updatedAt.toISOString() : null,
    };
  }

  return {
    marketing_consent: null as boolean | null,
    consent_status: "unknown" as const,
    consent_source: spec.sourceKey,
    consent_at: null,
  };
}

/**
 * Maps a raw Firestore document from one of the 4 collections into a LeadInput.
 * Preserves source tags (newsletter, contact, bulk_quote, customer) and never includes stage overrides.
 */
export function mapFirestoreDocToLeadInput(
  spec: FirestoreCollectionSpec,
  doc: FirestoreDocRecord
): { leadInput: LeadInput; phone: string | null; email: string | null; name: string | null; updatedAt: Date | null } {
  const data = doc.data || {};
  const rawPhone = firstString(data, ["phone", "phoneNumber", "phone_number", "whatsapp", "mobile", "tel", "telephone"], 40);
  const rawEmail = firstString(data, ["email", "emailAddress", "email_address"], 200);
  const phone = normalisePhone(rawPhone);
  const email = normaliseEmail(rawEmail);
  const name = extractName(data);
  const company = firstString(data, ["company", "companyName", "company_name", "businessName", "business_name", "organization", "org"]);
  const location = extractLocation(data);
  const interest = extractInterest(spec, data);
  const message = firstText(data, ["message", "inquiry", "details", "notes", "comment", "comments", "description"]);
  const updatedAt = extractDocUpdatedAt(doc);

  const docTags = Array.isArray(data.tags)
    ? data.tags.map((t) => (typeof t === "string" ? sanitizeSingleLine(t, 60) : "")).filter(Boolean)
    : [];
  const tags = Array.from(new Set([...spec.sourceTags, ...docTags])).slice(0, 20);

  const consent = extractConsent(spec, data, updatedAt);

  const promoCode = firstString(data, ["promoCode", "promo_code", "coupon", "couponCode", "discountCode"], 40);
  const rawOrderTotal = Number(data.totalGhs ?? data.total_ghs ?? data.orderTotal ?? data.amount ?? 0);
  const orderValueGhs = Number.isFinite(rawOrderTotal) && rawOrderTotal > 0 ? rawOrderTotal : null;

  const leadInput: LeadInput = {
    name,
    company,
    phone,
    email,
    location,
    source: spec.leadSource,
    interest,
    message,
    utm_source: firstString(data, ["utm_source", "utmSource"], 100),
    utm_medium: firstString(data, ["utm_medium", "utmMedium"], 100),
    utm_campaign: firstString(data, ["utm_campaign", "utmCampaign"], 100),
    landing_page: firstString(data, ["landing_page", "landingPage", "pageUrl", "page_url"], 500),
    referrer: firstString(data, ["referrer", "referer", "httpReferrer"], 500),
    promo_code: promoCode,
    order_value_ghs: orderValueGhs,
    order_reference_id: promoCode ? `firestore:${spec.key}:${doc.id}` : null,
    tags,
    ...consent,
  };

  return { leadInput, phone, email, name, updatedAt };
}

// ---------------------------------------------------------------- sync runner
export type CollectionSyncResult = {
  key: FirestoreCollectionKey;
  sourceKey: string;
  collectionName: string;
  read: number;
  created: number;
  merged: number;
  skipped: number;
  previousCursor: string | null;
  nextCursor: string | null;
  error?: string;
};

export type FirestoreSyncSummary = {
  ok: boolean;
  dryRun: boolean;
  full: boolean;
  totals: {
    read: number;
    created: number;
    merged: number;
    skipped: number;
  };
  collections: CollectionSyncResult[];
};

function isAfterCursor(
  docUpdatedAt: Date | null,
  docId: string,
  lastSyncedAt: Date | null,
  lastDocId: string | null
): boolean {
  if (!lastSyncedAt) return true;
  if (!docUpdatedAt) return false;
  const diff = docUpdatedAt.getTime() - lastSyncedAt.getTime();
  if (diff > 0) return true;
  if (diff < 0) return false;
  if (!lastDocId) return false;
  return docId > lastDocId;
}

/**
 * Runs a one-way, read-only incremental sync from Firestore into Supabase `leads`.
 * - Tracks per-collection `updatedAt` cursors in `sync_state`.
 * - Dedupes through `upsertLead` with `preserveStage: true` so staff-changed `stage` is never overwritten.
 * - Preserves source tags (`newsletter`, `contact`, `bulk_quote`, `customer`).
 * - In `dryRun` mode, writes nothing to Supabase and reports accurate `created` (would create), `merged` (would merge), and `skipped` counts.
 */
export async function syncFirestoreToSupabase(opts: {
  dryRun?: boolean;
  full?: boolean;
  score?: boolean;
  collections?: FirestoreCollectionKey[];
  firestoreSource?: ReadOnlyFirestoreSource;
  sb?: SupabaseClient;
  requestId?: string;
  now?: Date;
  env?: Record<string, string | undefined>;
} = {}): Promise<FirestoreSyncSummary> {
  const dryRun = Boolean(opts.dryRun);
  const full = Boolean(opts.full);
  const firestore = opts.firestoreSource || createAdminFirestoreReadOnlySource();
  const sb = opts.sb || supabaseAdmin();
  const now = opts.now || new Date();
  const nowIso = now.toISOString();

  const allSpecs = getFirestoreCollectionSpecs(opts.env);
  const selectedSpecs =
    opts.collections && opts.collections.length > 0
      ? allSpecs.filter((s) => opts.collections!.includes(s.key))
      : allSpecs;

  const dryRunSeenPhones = new Set<string>();
  const dryRunSeenEmails = new Set<string>();

  const summary: FirestoreSyncSummary = {
    ok: true,
    dryRun,
    full,
    totals: { read: 0, created: 0, merged: 0, skipped: 0 },
    collections: [],
  };

  for (const spec of selectedSpecs) {
    const colResult: CollectionSyncResult = {
      key: spec.key,
      sourceKey: spec.sourceKey,
      collectionName: spec.collectionName,
      read: 0,
      created: 0,
      merged: 0,
      skipped: 0,
      previousCursor: null,
      nextCursor: null,
    };

    try {
      let lastSyncedAt: Date | null = null;
      let lastDocId: string | null = null;

      if (!full) {
        const { data: stateRow } = await sb
          .from("sync_state")
          .select("last_synced_at,last_doc_id")
          .eq("source_key", spec.sourceKey)
          .maybeSingle();

        if (stateRow?.last_synced_at) {
          const parsed = new Date(String(stateRow.last_synced_at));
          if (Number.isFinite(parsed.getTime())) {
            lastSyncedAt = parsed;
            colResult.previousCursor = parsed.toISOString();
          }
        }
        if (stateRow?.last_doc_id) {
          lastDocId = String(stateRow.last_doc_id);
        }
      }

      const rawDocs = await firestore.readCollection(spec.collectionName, lastSyncedAt);

      // Sort deterministically by (updatedAt asc, doc.id asc) and filter strictly past cursor
      const docsWithTs = rawDocs
        .map((doc) => ({ doc, updatedAt: extractDocUpdatedAt(doc) }))
        .filter(({ doc, updatedAt }) => isAfterCursor(updatedAt, doc.id, lastSyncedAt, lastDocId))
        .sort((a, b) => {
          const ta = a.updatedAt ? a.updatedAt.getTime() : 0;
          const tb = b.updatedAt ? b.updatedAt.getTime() : 0;
          if (ta !== tb) return ta - tb;
          return a.doc.id < b.doc.id ? -1 : a.doc.id > b.doc.id ? 1 : 0;
        });

      colResult.read = docsWithTs.length;

      let maxUpdatedAt: Date | null = lastSyncedAt;
      let maxDocId: string | null = lastDocId;

      for (const { doc, updatedAt } of docsWithTs) {
        const mapped = mapFirestoreDocToLeadInput(spec, doc);

        // Require at least one contactable identifier (phone, email, or name)
        if (!mapped.phone && !mapped.email && !mapped.name) {
          colResult.skipped++;
          if (updatedAt && (!maxUpdatedAt || updatedAt.getTime() > maxUpdatedAt.getTime() || (updatedAt.getTime() === maxUpdatedAt.getTime() && (!maxDocId || doc.id > maxDocId)))) {
            maxUpdatedAt = updatedAt;
            maxDocId = doc.id;
          }
          continue;
        }

        if (dryRun) {
          let exists = false;
          if (mapped.phone) {
            if (dryRunSeenPhones.has(mapped.phone)) {
              exists = true;
            } else {
              const { data: byPhone } = await sb
                .from("leads")
                .select("id")
                .eq("phone", mapped.phone)
                .maybeSingle();
              if (byPhone) exists = true;
            }
          }
          if (!exists && mapped.email) {
            if (dryRunSeenEmails.has(mapped.email)) {
              exists = true;
            } else {
              const { data: byEmail } = await sb
                .from("leads")
                .select("id")
                .eq("email", mapped.email)
                .maybeSingle();
              if (byEmail) exists = true;
            }
          }

          if (exists) {
            colResult.merged++;
          } else {
            colResult.created++;
          }
          if (mapped.phone) dryRunSeenPhones.add(mapped.phone);
          if (mapped.email) dryRunSeenEmails.add(mapped.email);
        } else {
          try {
            const { isNew } = await upsertLead(mapped.leadInput, {
              score: Boolean(opts.score),
              sb,
              sequenceAction: "none",
              preserveStage: true,
              skipNoopActivity: true,
            });
            if (isNew) colResult.created++;
            else colResult.merged++;
          } catch (err) {
            colResult.skipped++;
            logger.warn(
              "firestore_sync.doc_skipped",
              {
                collection: spec.collectionName,
                doc_id: doc.id,
                reason: err instanceof Error ? err.message : "upsert_failed",
              },
              opts.requestId
            );
          }
        }

        if (
          updatedAt &&
          (!maxUpdatedAt ||
            updatedAt.getTime() > maxUpdatedAt.getTime() ||
            (updatedAt.getTime() === maxUpdatedAt.getTime() && (!maxDocId || doc.id > maxDocId)))
        ) {
          maxUpdatedAt = updatedAt;
          maxDocId = doc.id;
        }
      }

      colResult.nextCursor = maxUpdatedAt ? maxUpdatedAt.toISOString() : colResult.previousCursor;

      if (!dryRun) {
        const cursorToPersist = maxUpdatedAt ? maxUpdatedAt.toISOString() : colResult.previousCursor;
        const { error: stateErr } = await sb.from("sync_state").upsert(
          {
            source_key: spec.sourceKey,
            collection_name: spec.collectionName,
            last_synced_at: cursorToPersist,
            last_doc_id: maxDocId,
            last_run_at: nowIso,
            last_status: "ok",
            last_created: colResult.created,
            last_merged: colResult.merged,
            last_skipped: colResult.skipped,
            last_error: null,
            meta: { read: colResult.read, full },
          },
          { onConflict: "source_key" }
        );
        if (stateErr) {
          logger.warn(
            "firestore_sync.state_update_failed",
            { source_key: spec.sourceKey, reason: stateErr.message },
            opts.requestId
          );
        }
      }
    } catch (err) {
      summary.ok = false;
      const errMsg = sanitizeSingleLine(err instanceof Error ? err.message : "Collection sync failed", 300);
      colResult.error = errMsg;
      logger.error("firestore_sync.collection_failed", err, { collection: spec.collectionName }, opts.requestId);

      if (!dryRun) {
        await sb
          .from("sync_state")
          .upsert(
            {
              source_key: spec.sourceKey,
              collection_name: spec.collectionName,
              last_run_at: nowIso,
              last_status: "error",
              last_error: errMsg,
            },
            { onConflict: "source_key" }
          )
          .then(
            () => {},
            () => {}
          );
      }
    }

    summary.totals.read += colResult.read;
    summary.totals.created += colResult.created;
    summary.totals.merged += colResult.merged;
    summary.totals.skipped += colResult.skipped;
    summary.collections.push(colResult);
  }

  logger.info(
    "firestore_sync.completed",
    {
      ok: summary.ok,
      dry_run: dryRun,
      full,
      read: summary.totals.read,
      created: summary.totals.created,
      merged: summary.totals.merged,
      skipped: summary.totals.skipped,
    },
    opts.requestId
  );

  return summary;
}

/** Formats a clean, PII-free summary report for CLI output. */
export function formatSyncReport(summary: FirestoreSyncSummary): string {
  const cLabel = summary.dryRun ? "Would Create" : "Created";
  const mLabel = summary.dryRun ? "Would Merge" : "Merged";
  const header = `Firestore -> Supabase One-Way Sync (${summary.dryRun ? "DRY RUN" : "LIVE"}${summary.full ? ", FULL" : ", INCREMENTAL"})`;
  const lines = [
    header,
    "=".repeat(header.length),
    `${"Collection".padEnd(24)} | ${"Read".padStart(6)} | ${cLabel.padStart(12)} | ${mLabel.padStart(11)} | ${"Skipped".padStart(7)} | Status`,
    "-".repeat(86),
  ];

  for (const c of summary.collections) {
    const status = c.error ? `ERROR: ${c.error}` : c.nextCursor ? `cursor=${c.nextCursor}` : "ok";
    lines.push(
      `${c.collectionName.slice(0, 24).padEnd(24)} | ${String(c.read).padStart(6)} | ${String(c.created).padStart(12)} | ${String(c.merged).padStart(11)} | ${String(c.skipped).padStart(7)} | ${status}`
    );
  }

  lines.push("-".repeat(86));
  lines.push(
    `${"TOTAL".padEnd(24)} | ${String(summary.totals.read).padStart(6)} | ${String(summary.totals.created).padStart(12)} | ${String(summary.totals.merged).padStart(11)} | ${String(summary.totals.skipped).padStart(7)} | ${summary.ok ? "OK" : "PARTIAL/ERROR"}`
  );
  return lines.join("\n");
}
