import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "../../lib/supabase/admin";
import { BRAND_KNOWLEDGE, PROMO_CODES } from "../../lib/knowledge";
import { sanitizeSingleLine, sanitizeText } from "../../lib/sanitize";

export const KNOWLEDGE_TYPES = [
  "voice",
  "offer",
  "faq",
  "objection",
  "never_say",
  "figures",
  "boilerplate",
] as const;

export type KnowledgeType = (typeof KNOWLEDGE_TYPES)[number];

export type KnowledgeEntry = {
  id: string;
  entry_key: string;
  type: KnowledgeType;
  title: string;
  body: string;
  version: number;
  approved: boolean;
  updated_by: string;
  created_at: string;
};

const BUILTIN_NEVER_SAY_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  {
    label: "Guaranteed returns / profit promise",
    pattern: /\b(guarantee[ds]?\s+(returns?|profits?|roi|income)|100%\s*risk[\s-]*free|double\s+your\s+money)\b/i,
  },
  {
    label: "Unverified medical / disease-cure claim",
    pattern: /\b(cures?|heals?|treats?|prevents?|miracle\s+cure)\s+(for\s+)?(cancer|diabetes|hiv|aids|hypertension|malaria|covid|asthma|ulcers?|infertility|arthritis)\b/i,
  },
  {
    label: "Fake urgency / scarcity pressure",
    pattern: /\b(only\s+\d+\s+(jars?|bottles?)\s+left|expires?\s+in\s+\d+\s+minutes?|last\s+chance\s+today\s+or\s+gone\s+forever|act\s+in\s+the\s+next\s+hour)\b/i,
  },
  {
    label: "Unauthorised discount (>15% or unverified % offer)",
    pattern: /\b([2-9]\d|100)\s*%\s*(off|discount)\b/i,
  },
];

/** Returns latest version per `entry_key` (all types). */
export async function listLatestKnowledgeEntries(
  opts: { approvedOnly?: boolean; sb?: SupabaseClient } = {}
): Promise<KnowledgeEntry[]> {
  const sb = opts.sb || supabaseAdmin();
  let query = sb
    .from("knowledge_base")
    .select("id,entry_key,type,title,body,version,approved,updated_by,created_at")
    .order("version", { ascending: false })
    .limit(200);

  if (opts.approvedOnly) {
    query = query.eq("approved", true);
  }

  const { data } = await query;
  const latestByKey = new Map<string, KnowledgeEntry>();

  for (const row of data || []) {
    const key = String(row.entry_key);
    const existing = latestByKey.get(key);
    if (!existing || Number(row.version) > existing.version) {
      latestByKey.set(key, {
        id: String(row.id),
        entry_key: key,
        type: String(row.type) as KnowledgeType,
        title: sanitizeSingleLine(row.title, 160),
        body: sanitizeText(row.body, 8000),
        version: Number(row.version || 1),
        approved: Boolean(row.approved),
        updated_by: sanitizeSingleLine(row.updated_by, 200) || "system",
        created_at: String(row.created_at),
      });
    }
  }

  return Array.from(latestByKey.values()).sort((a, b) => a.type.localeCompare(b.type) || a.title.localeCompare(b.title));
}

/** Creates an immutable incremented version (`version = max + 1`) for an existing or new `entry_key`. */
export async function upsertKnowledgeEntry(input: {
  entryKey: string;
  type: KnowledgeType;
  title: string;
  body: string;
  updatedBy: string;
  approved?: boolean;
  sb?: SupabaseClient;
}): Promise<KnowledgeEntry> {
  const sb = input.sb || supabaseAdmin();
  const cleanKey = sanitizeSingleLine(input.entryKey, 80)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!cleanKey) throw new Error("Knowledge entry key is required.");

  const { data: prev } = await sb
    .from("knowledge_base")
    .select("version")
    .eq("entry_key", cleanKey)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();

  const nextVersion = prev ? Number(prev.version || 0) + 1 : 1;

  const { data: inserted, error } = await sb
    .from("knowledge_base")
    .insert({
      entry_key: cleanKey,
      type: input.type,
      title: sanitizeSingleLine(input.title, 160),
      body: sanitizeText(input.body, 8000),
      version: nextVersion,
      approved: input.approved ?? true,
      updated_by: sanitizeSingleLine(input.updatedBy, 200) || "admin",
    })
    .select("id,entry_key,type,title,body,version,approved,updated_by,created_at")
    .single();

  if (error || !inserted) {
    throw error || new Error("Failed to save Knowledge Base version");
  }

  return {
    id: String(inserted.id),
    entry_key: String(inserted.entry_key),
    type: String(inserted.type) as KnowledgeType,
    title: String(inserted.title),
    body: String(inserted.body),
    version: Number(inserted.version),
    approved: Boolean(inserted.approved),
    updated_by: String(inserted.updated_by),
    created_at: String(inserted.created_at),
  };
}

/** Compiles latest approved Knowledge Base entries into system prompt context for bots. */
export async function compileKnowledgeContext(sb?: SupabaseClient): Promise<{
  text: string;
  entries: KnowledgeEntry[];
}> {
  let entries: KnowledgeEntry[] = [];
  try {
    entries = await listLatestKnowledgeEntries({ approvedOnly: true, sb });
  } catch {
    entries = [];
  }

  if (entries.length === 0) {
    return {
      text: BRAND_KNOWLEDGE,
      entries: [],
    };
  }

  const sections = entries.map(
    (e) => `[${e.type.toUpperCase()} · ${e.title} (v${e.version})]\n${e.body}`
  );
  return {
    text: `${BRAND_KNOWLEDGE}\n\n--- LIVE KNOWLEDGE BASE (LATEST APPROVED VERSIONS) ---\n${sections.join("\n\n")}`,
    entries,
  };
}

/**
 * Checks AI-generated or manual copy against built-in Spec Rule 0.10 checks
 * AND any custom quoted phrases inside `never_say` Knowledge Base entries.
 */
export function checkNeverSayViolations(
  text: string,
  extraEntries: KnowledgeEntry[] = []
): string[] {
  if (!text || !text.trim()) return [];
  const flags = new Set<string>();

  for (const rule of BUILTIN_NEVER_SAY_PATTERNS) {
    if (rule.pattern.test(text)) {
      flags.add(rule.label);
    }
  }

  // Flag any promo/coupon code mentioned in uppercase that isn't an approved Honey Palace code
  const couponMatches = text.matchAll(/\b(?:promo|code|coupon|voucher)\s*(?:code)?\s*[:#-]?\s*([A-Z0-9]{4,20})\b/gi);
  for (const m of couponMatches) {
    const code = m[1].toUpperCase();
    if (!PROMO_CODES.includes(code as (typeof PROMO_CODES)[number])) {
      flags.add(`Unverified promo code "${code}" (valid codes: ${PROMO_CODES.join(", ")})`);
    }
  }

  // Scan quoted banned phrases from DB `never_say` entries if provided
  for (const entry of extraEntries) {
    if (entry.type !== "never_say" || !entry.approved) continue;
    const banLineMatches = entry.body.matchAll(/ban_phrase:\s*(.+)/gi);
    for (const m of banLineMatches) {
      const phrase = m[1].trim();
      if (phrase.length >= 3 && text.toLowerCase().includes(phrase.toLowerCase())) {
        flags.add(`Matches Never-Say rule (${entry.title}): "${phrase}"`);
      }
    }
  }

  return Array.from(flags);
}
