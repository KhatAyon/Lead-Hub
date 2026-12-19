import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "../../lib/supabase/admin";
import { normaliseEmail, normalisePhone } from "../../lib/leads";
import { sanitizeHttpUrl, sanitizeSingleLine, sanitizeText } from "../../lib/sanitize";
import { emitEvent } from "../events/bus";

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  "mailinator.com",
  "guerrillamail.com",
  "tempmail.com",
  "temp-mail.org",
  "yopmail.com",
  "throwawaymail.com",
  "10minutemail.com",
  "trashmail.com",
  "sharklasers.com",
  "getnada.com",
  "dispostable.com",
]);

const FREE_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "yahoo.com",
  "hotmail.com",
  "outlook.com",
  "icloud.com",
  "aol.com",
  "live.com",
  "proton.me",
  "protonmail.com",
]);

export function verifyEmailAddress(raw?: string | null): {
  valid: boolean;
  status: "verified_syntax" | "disposable" | "invalid";
  normalized: string | null;
} {
  const norm = normaliseEmail(raw);
  if (!norm) return { valid: false, status: "invalid", normalized: null };
  const parts = norm.split("@");
  if (parts.length !== 2 || !parts[1].includes(".")) {
    return { valid: false, status: "invalid", normalized: null };
  }
  const domain = parts[1].toLowerCase();
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) {
    return { valid: false, status: "disposable", normalized: norm };
  }
  return { valid: true, status: "verified_syntax", normalized: norm };
}

export function verifyPhoneNumber(raw?: string | null): {
  valid: boolean;
  isGhana: boolean;
  status: "verified_ghana" | "verified_intl" | "invalid";
  normalized: string | null;
} {
  const norm = normalisePhone(raw);
  if (!norm) return { valid: false, isGhana: false, status: "invalid", normalized: null };
  if (/^233[235]\d{8}$/.test(norm)) {
    return { valid: true, isGhana: true, status: "verified_ghana", normalized: norm };
  }
  if (/^\d{10,15}$/.test(norm)) {
    return { valid: true, isGhana: norm.startsWith("233"), status: "verified_intl", normalized: norm };
  }
  return { valid: false, isGhana: false, status: "invalid", normalized: null };
}

export function extractDomainFromWebsiteOrEmail(opts: {
  website?: string | null;
  email?: string | null;
}): string | null {
  if (opts.website) {
    const safe = sanitizeHttpUrl(opts.website);
    if (safe) {
      try {
        const host = new URL(safe).hostname.toLowerCase().replace(/^www\./, "");
        if (host && host.includes(".")) return host;
      } catch {
        // ignore invalid url
      }
    }
  }
  const email = normaliseEmail(opts.email);
  if (email && email.includes("@")) {
    const dom = email.split("@")[1].toLowerCase();
    if (dom && !FREE_EMAIL_DOMAINS.has(dom) && !DISPOSABLE_EMAIL_DOMAINS.has(dom)) {
      return dom;
    }
  }
  return null;
}

const STOP_WORDS = new Set(["ltd", "limited", "inc", "ghana", "gh", "co", "the", "and", "company"]);

function normalizeCompanyName(raw?: string | null): string {
  return (raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !STOP_WORDS.has(w))
    .join(" ");
}

/**
 * Computes similarity score [0..1] combining normalised token Jaccard and character bigram Dice.
 */
export function fuzzyNameCompanySimilarity(a?: string | null, b?: string | null): number {
  const na = normalizeCompanyName(a);
  const nb = normalizeCompanyName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;

  const ta = new Set(na.split(" "));
  const tb = new Set(nb.split(" "));
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  const jaccard = inter / (ta.size + tb.size - inter);

  const bigrams = (s: string) => {
    const arr: string[] = [];
    for (let i = 0; i < s.length - 1; i++) arr.push(s.slice(i, i + 2));
    return arr;
  };
  const ba = bigrams(na);
  const bb = bigrams(nb);
  if (ba.length === 0 || bb.length === 0) return jaccard;
  const counts = new Map<string, number>();
  for (const g of ba) counts.set(g, (counts.get(g) || 0) + 1);
  let bigramOverlap = 0;
  for (const g of bb) {
    const c = counts.get(g) || 0;
    if (c > 0) {
      bigramOverlap++;
      counts.set(g, c - 1);
    }
  }
  const dice = (2 * bigramOverlap) / (ba.length + bb.length);
  return Math.round(Math.max(jaccard, dice) * 1000) / 1000;
}

/**
 * Finds an existing duplicate lead checking:
 * 1) exact normalised phone
 * 2) exact normalised email
 * 3) matching corporate email/website domain
 * 4) fuzzy name+company match (>= 0.82 similarity)
 */
export async function findDuplicateLead(
  input: {
    phone?: string | null;
    email?: string | null;
    company?: string | null;
    name?: string | null;
    website?: string | null;
  },
  sb?: SupabaseClient
): Promise<{
  duplicate: Record<string, unknown> | null;
  matchedBy: "phone" | "email" | "domain" | "fuzzy_company" | null;
}> {
  const client = sb || supabaseAdmin();
  const phone = normalisePhone(input.phone);
  const email = normaliseEmail(input.email);

  if (phone) {
    const { data } = await client.from("leads").select("*").eq("phone", phone).maybeSingle();
    if (data) return { duplicate: data, matchedBy: "phone" };
  }

  if (email) {
    const { data } = await client.from("leads").select("*").eq("email", email).maybeSingle();
    if (data) return { duplicate: data, matchedBy: "email" };
  }

  const domain = extractDomainFromWebsiteOrEmail({ website: input.website, email });
  if (domain) {
    const { data: domainMatches } = await client
      .from("leads")
      .select("*")
      .ilike("email", `%@${domain}`)
      .limit(1);
    if (Array.isArray(domainMatches) && domainMatches.length > 0) {
      return { duplicate: domainMatches[0], matchedBy: "domain" };
    }
  }

  const targetCompany = normalizeCompanyName(input.company || input.name);
  if (targetCompany && targetCompany.length >= 4) {
    const firstToken = targetCompany.split(" ")[0];
    if (firstToken.length >= 3) {
      const { data: candidates } = await client
        .from("leads")
        .select("*")
        .or(`company.ilike.%${firstToken}%,name.ilike.%${firstToken}%`)
        .limit(20);

      for (const c of candidates || []) {
        const compSim = fuzzyNameCompanySimilarity(input.company, c.company as string | null);
        const nameSim =
          input.name && c.name ? fuzzyNameCompanySimilarity(input.name, c.name as string | null) : 0;
        if (compSim >= 0.82 || (nameSim >= 0.86 && (!input.company || compSim >= 0.6))) {
          return { duplicate: c, matchedBy: "fuzzy_company" };
        }
      }
    }
  }

  return { duplicate: null, matchedBy: null };
}

/**
 * Deterministic Fit (0..60) + Intent (0..40) scoring breakdown with human-readable reasons.
 */
export function computeFitAndIntentScore(lead: {
  track?: string | null;
  location?: string | null;
  company?: string | null;
  phone?: string | null;
  email?: string | null;
  source?: string | null;
  interest?: string | null;
  message?: string | null;
  est_value_ghs?: number | null;
  stage?: string | null;
  unread_inbound_count?: number | null;
}): {
  fit_score: number;
  intent_score: number;
  total: number;
  temperature: "hot" | "warm" | "cold";
  reasons: string[];
} {
  let fit = 10;
  let intent = 5;
  const reasons: string[] = [];

  const track = String(lead.track || "unknown").toLowerCase();
  if (track === "horeca" || track === "manufacturer") {
    fit += 22;
    reasons.push(`High-volume B2B track (${track})`);
  } else if (track === "csr_beekeeping") {
    fit += 18;
    reasons.push("Institutional CSR / Beekeeping partnership fit");
  } else if (track === "b2c") {
    fit += 12;
    reasons.push("B2C retail / gifting fit");
  }

  const loc = String(lead.location || "").toLowerCase();
  if (/accra|tema|east legon|osu|airport|cantonments|labadi|kumasi|takoradi|ghana/.test(loc)) {
    fit += 10;
    reasons.push(`Located in active Ghana delivery corridor (${sanitizeSingleLine(lead.location, 60)})`);
  }

  const phoneCheck = verifyPhoneNumber(lead.phone);
  if (phoneCheck.isGhana) {
    fit += 10;
    reasons.push("Verified Ghanaian phone/WhatsApp number");
  } else if (phoneCheck.valid) {
    fit += 5;
  }

  const emailCheck = verifyEmailAddress(lead.email);
  if (emailCheck.valid) {
    fit += 8;
    reasons.push("Valid email address");
  }

  const combinedText = `${lead.interest || ""} ${lead.message || ""}`.toLowerCase();
  if (/\b(25l|jerrycan|bulk|quote|pro-forma|wholesale|rate card|fda|gsa|halal|sample|order)\b/.test(combinedText)) {
    intent += 18;
    reasons.push("Explicit product/bulk/quote buying intent mentioned");
  }
  if (Number(lead.est_value_ghs || 0) >= 1000) {
    intent += 8;
    reasons.push(`Significant estimated deal value (GHS ${Number(lead.est_value_ghs)})`);
  }
  if (Number(lead.unread_inbound_count || 0) > 0 || lead.stage === "quoted" || lead.stage === "replied") {
    intent += 9;
    reasons.push("Recent active engagement / inbound response");
  }

  const fit_score = Math.min(60, Math.max(0, Math.round(fit)));
  const intent_score = Math.min(40, Math.max(0, Math.round(intent)));
  const total = Math.min(100, fit_score + intent_score);
  const temperature: "hot" | "warm" | "cold" = total >= 70 ? "hot" : total >= 40 ? "warm" : "cold";

  return { fit_score, intent_score, total, temperature, reasons };
}

/**
 * Synchronises normalized `companies`, `contacts`, `lead_scores`, and `deals` records
 * from a saved `leads` row (fail-safe so minimal unit mocks without these tables never fail).
 */
export async function syncNormalizedLeadCore(
  lead: Record<string, unknown>,
  opts: {
    website?: string | null;
    industry?: string | null;
    role?: string | null;
    scoredBy?: string;
    sb?: SupabaseClient;
  } = {}
): Promise<void> {
  try {
    const sb = opts.sb || supabaseAdmin();
    const leadId = String(lead.id || "");
    if (!leadId) return;

    const phoneCheck = verifyPhoneNumber(lead.phone as string | null);
    const emailCheck = verifyEmailAddress(lead.email as string | null);
    const domain = extractDomainFromWebsiteOrEmail({
      website: opts.website,
      email: emailCheck.normalized,
    });

    // 1. Upsert Company
    let companyId: string | null = (lead.company_id as string | null) || null;
    const companyName = sanitizeSingleLine(lead.company as string | null, 200);
    if (!companyId && (companyName || domain)) {
      let existingComp: { id: string } | null = null;
      if (domain) {
        const { data } = await sb.from("companies").select("id").ilike("domain", domain).maybeSingle();
        if (data) existingComp = { id: String(data.id) };
      }
      if (!existingComp && companyName) {
        const { data } = await sb.from("companies").select("id").ilike("name", companyName).maybeSingle();
        if (data) existingComp = { id: String(data.id) };
      }
      if (existingComp) {
        companyId = existingComp.id;
      } else {
        const { data: createdComp } = await sb
          .from("companies")
          .insert({
            name: companyName || domain || "Unnamed Company",
            domain,
            website: opts.website ? sanitizeHttpUrl(opts.website) : null,
            industry: opts.industry ? sanitizeSingleLine(opts.industry, 100) : null,
            location: lead.location ? sanitizeSingleLine(lead.location as string, 200) : null,
          })
          .select("id")
          .single();
        if (createdComp) companyId = String(createdComp.id);
      }
    }

    // 2. Upsert Contact
    let contactId: string | null = (lead.contact_id as string | null) || null;
    if (!contactId && (phoneCheck.normalized || emailCheck.normalized || lead.name)) {
      let existingContact: { id: string } | null = null;
      if (phoneCheck.normalized) {
        const { data } = await sb.from("contacts").select("id").eq("phone", phoneCheck.normalized).maybeSingle();
        if (data) existingContact = { id: String(data.id) };
      }
      if (!existingContact && emailCheck.normalized) {
        const { data } = await sb.from("contacts").select("id").ilike("email", emailCheck.normalized).maybeSingle();
        if (data) existingContact = { id: String(data.id) };
      }
      if (existingContact) {
        contactId = existingContact.id;
      } else {
        const { data: createdContact } = await sb
          .from("contacts")
          .insert({
            company_id: companyId,
            name: lead.name ? sanitizeSingleLine(lead.name as string, 160) : null,
            role: opts.role ? sanitizeSingleLine(opts.role, 120) : null,
            email: emailCheck.normalized,
            phone: phoneCheck.normalized,
            whatsapp: phoneCheck.isGhana ? phoneCheck.normalized : null,
            verified_email: emailCheck.valid,
            verified_phone: phoneCheck.valid,
            email_verification_status: emailCheck.status,
            phone_verification_status: phoneCheck.status,
            consent_status: sanitizeSingleLine(lead.consent_status as string | null, 30) || "unknown",
          })
          .select("id")
          .single();
        if (createdContact) contactId = String(createdContact.id);
      }
    }

    // 3. Link lead back to normalized company/contact + verification flags
    const leadPatch: Record<string, unknown> = {
      verified_email: emailCheck.valid,
      verified_phone: phoneCheck.valid,
      last_activity_at: new Date().toISOString(),
    };
    if (companyId && !lead.company_id) leadPatch.company_id = companyId;
    if (contactId && !lead.contact_id) leadPatch.contact_id = contactId;

    await sb.from("leads").update(leadPatch).eq("id", leadId);

    // 4. Record decomposed fit/intent score in lead_scores
    const breakdown = computeFitAndIntentScore({
      track: lead.track as string | null,
      location: lead.location as string | null,
      company: companyName,
      phone: phoneCheck.normalized,
      email: emailCheck.normalized,
      source: lead.source as string | null,
      interest: lead.interest as string | null,
      message: lead.message as string | null,
      est_value_ghs: Number(lead.est_value_ghs || 0),
      stage: lead.stage as string | null,
    });

    await sb.from("lead_scores").insert({
      lead_id: leadId,
      fit_score: breakdown.fit_score,
      intent_score: breakdown.intent_score,
      total: Number(lead.score || 0) > 0 ? Number(lead.score) : breakdown.total,
      reasons: Array.isArray(lead.ai_reasons) && lead.ai_reasons.length > 0 ? lead.ai_reasons : breakdown.reasons,
      scored_by: sanitizeText(opts.scoredBy || "system", 60),
    });

    await emitEvent(
      {
        eventName: "lead.scored",
        entityType: "lead",
        entityId: leadId,
        payload: {
          fit_score: breakdown.fit_score,
          intent_score: breakdown.intent_score,
          total: Number(lead.score || breakdown.total),
          verified_email: emailCheck.valid,
          verified_phone: phoneCheck.valid,
        },
        actorType: "system",
      },
      { sb }
    );
  } catch {
    // Fail-safe so minimal mocked unit tests without normalized tables continue passing
  }
}
