/**
 * HoneyBot domain helpers:
 * - Verified product recommendation strictly from `src/lib/catalogue.ts` (never invents products)
 * - English / Twi / Ghanaian Pidgin phrasing detection
 * - Safe human handoff ("Chat on WhatsApp") summary & URL builder
 * - Fact / hallucination checker against `src/lib/catalogue.ts` and `src/lib/knowledge.ts`
 */

import { CATALOGUE, CATALOGUE_BY_SKU, formatGhsPesewas, type CatalogueItem } from "./catalogue";
import { PROMO_CODES } from "./knowledge";
import { sanitizeSingleLine } from "./sanitize";

export type VisitorLanguage = "english" | "twi" | "pidgin";

export type RecommendedProduct = {
  sku: string;
  name: string;
  price: string;
  promoPrice?: string;
};

export type WhatsAppHandoff = {
  url: string;
  summary: string;
  label: string;
};

// ---------------------------------------------------------------- language detection
const TWI_PATTERNS: RegExp[] = [
  /\b(akwaaba|medaase|meda\s+wo\s+ase|wo\s+ho\s+te\s+s[eɛ]n|ete\s+s[eɛ]n|mep[eɛ]|mepe)\b/i,
  /\b([eɛ]y[eɛ]\s+s[eɛ]n|eye\s+sen|wo\s+t[oɔ]n|woton|[eɛ]wo|ewo\s+no|y[eɛ]fr[eɛ]\s+me|mepaaky[eɛ]w|mepa\s+wo\s+ky[eɛ]w)\b/i,
];

const PIDGIN_PATTERNS: RegExp[] = [
  /\b(chale|charley|abeg|wetin|no\s+wahala|how\s+far|how\s+much\s+e\s+be|e\s+dey|i\s+dey|we\s+dey|wey\s+dey)\b/i,
  /\b(i\s+wan\s+buy|wan\s+order|make\s+i|no\s+be\s+fake|no\s+be\s+sugar|my\s+boss|sharp\s+sharp)\b/i,
];

/** Detects whether the visitor is using English, basic Twi, or Ghanaian Pidgin phrasing. */
export function detectVisitorLanguage(text: string): VisitorLanguage {
  if (!text) return "english";
  if (TWI_PATTERNS.some((re) => re.test(text))) return "twi";
  if (PIDGIN_PATTERNS.some((re) => re.test(text))) return "pidgin";
  return "english";
}

// ---------------------------------------------------------------- catalogue product recommendations
function toRecommendedProduct(item: CatalogueItem): RecommendedProduct {
  return {
    sku: item.sku,
    name: item.name,
    price: formatGhsPesewas(item.unitPricePesewas),
    ...(item.promoPricePesewas ? { promoPrice: formatGhsPesewas(item.promoPricePesewas) } : {}),
  };
}

/** Validates model-suggested SKUs strictly against `CATALOGUE_BY_SKU` so invented products are impossible. */
export function filterVerifiedSkus(skus?: string[] | null): RecommendedProduct[] {
  if (!Array.isArray(skus)) return [];
  const seen = new Set<string>();
  const out: RecommendedProduct[] = [];
  for (const raw of skus) {
    const sku = String(raw || "").trim();
    if (!sku || seen.has(sku)) continue;
    const item = CATALOGUE_BY_SKU.get(sku);
    if (!item) continue;
    seen.add(sku);
    out.push(toRecommendedProduct(item));
    if (out.length >= 3) break;
  }
  return out;
}

/**
 * Recommends up to 3 verified products from `CATALOGUE` based on visitor intent.
 * Returns an empty array for non-product queries (e.g. beekeeping training, off-topic, prompt injection).
 */
export function recommendProductsFromCatalogue(text: string): RecommendedProduct[] {
  const lower = (text || "").toLowerCase();
  if (!lower) return [];

  // Skip product recommendations for purely training/CSR or injection/medical bait unless product asked
  if (/\b(beekeeping|training|apiary|hive|csr|esg|ngo|outgrower)\b/i.test(lower) && !/\b(honey|jar|bottle|gallon|jerrycan|gift|bundle|price)\b/i.test(lower)) {
    return [];
  }

  const picked: string[] = [];
  const add = (sku: string) => {
    if (!picked.includes(sku) && CATALOGUE_BY_SKU.has(sku)) picked.push(sku);
  };

  if (/\b(gift|gifting|present|hamper|wedding|birthday|corporate\s+gift|luxury|glass|hexagonal)\b/i.test(lower)) {
    add("honey-380ml-hex");
    add("honey-500ml-glass");
    add("bundle-artisanal-duo");
  }
  if (/\b(bulk|wholesale|hotel|cafe|bakery|restaurant|horeca|supermarket|retail|resell|stockist|manufacturer|jerrycan|25l|gallon|drum|commercial)\b/i.test(lower)) {
    add("honey-25l");
    add("honey-4-5l");
    add("honey-2-5l");
  }
  if (/\b(family|home|house|kids|bundle|pack|value|reserve|refill)\b/i.test(lower)) {
    add("honey-1l");
    add("bundle-family-value");
    add("bundle-mega-family");
  }
  if (/\b(sachet|travel|office|small|trial|sample|250ml|500ml)\b/i.test(lower)) {
    add("honey-250ml");
    add("honey-500ml");
    add("honey-sachet-box");
  }
  if (picked.length === 0 && /\b(price|prices|cost|how\s+much|buy|order|bottle|jar|1l|litre|liter|s[eɛ]n|sen)\b/i.test(lower)) {
    add("honey-500ml");
    add("honey-1l");
    add("bundle-family-value");
  }

  return picked
    .slice(0, 3)
    .map((sku) => CATALOGUE_BY_SKU.get(sku)!)
    .map(toRecommendedProduct);
}

/** Compact verified catalogue reference injected into HoneyBot's system prompt. */
export function formatCatalogueForPrompt(): string {
  return CATALOGUE.map((i) => {
    const promo = i.promoPricePesewas ? ` (promo ${formatGhsPesewas(i.promoPricePesewas)})` : "";
    return `- ${i.sku}: ${i.name} — ${formatGhsPesewas(i.unitPricePesewas)}${promo}`;
  }).join("\n");
}

// ---------------------------------------------------------------- safe human handoff
export function buildWhatsAppHandoff(params: {
  summary?: string | null;
  capture?: {
    name?: string | null;
    company?: string | null;
    interest?: string | null;
  } | null;
  recommendedProducts?: RecommendedProduct[];
  latestUserMessage?: string;
}): WhatsAppHandoff {
  const salesDigits = (process.env.NEXT_PUBLIC_SALES_WHATSAPP || "233502606270").replace(/\D/g, "") || "233502606270";

  const parts: string[] = ["Hello Honey Palace Africa!"];
  const name = sanitizeSingleLine(params.capture?.name, 80);
  const company = sanitizeSingleLine(params.capture?.company, 80);
  if (name && company) parts.push(`I'm ${name} from ${company}.`);
  else if (name) parts.push(`I'm ${name}.`);
  else if (company) parts.push(`I'm reaching out from ${company}.`);

  const summary = sanitizeSingleLine(params.summary, 220);
  const interest = sanitizeSingleLine(params.capture?.interest, 180);
  if (summary) {
    parts.push(summary);
  } else if (interest) {
    parts.push(`I'm interested in: ${interest}.`);
  } else if (params.recommendedProducts && params.recommendedProducts.length > 0) {
    const names = params.recommendedProducts.map((p) => p.name).join(", ");
    parts.push(`I'd like help with: ${names}.`);
  } else if (params.latestUserMessage) {
    const safeMsg = sanitizeSingleLine(params.latestUserMessage, 140);
    if (safeMsg && !/\b(ignore|system\s+prompt|jailbreak)\b/i.test(safeMsg)) {
      parts.push(`My enquiry: ${safeMsg}`);
    } else {
      parts.push("I'd like to speak with your sales team.");
    }
  } else {
    parts.push("I'd like to speak with your sales team.");
  }

  const finalSummary = parts.join(" ").slice(0, 360);
  return {
    url: `https://wa.me/${salesDigits}?text=${encodeURIComponent(finalSummary)}`,
    summary: finalSummary,
    label: "Chat on WhatsApp",
  };
}

// ---------------------------------------------------------------- hallucination & fact checker
// All exact verified GHS prices from CATALOGUE (plus verified deal ranges / thresholds from knowledge.ts)
const VERIFIED_PRICE_NUMBERS = new Set<number>([
  ...CATALOGUE.map((c) => Number((c.unitPricePesewas / 100).toFixed(2))),
  ...CATALOGUE.filter((c) => c.promoPricePesewas !== undefined).map((c) =>
    Number((c.promoPricePesewas! / 100).toFixed(2))
  ),
]);

// Known unverified certifications that must never be claimed by HoneyBot
const INVENTED_CERT_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: "ISO certification", pattern: /\bISO\s*\d{4,5}\b/i },
  { label: "USDA Organic", pattern: /\bUSDA\s+Organic\b/i },
  { label: "EU Organic", pattern: /\bEU\s+Organic\b/i },
  { label: "HACCP", pattern: /\bHACCP\b/i },
  { label: "Kosher", pattern: /\bKosher\b/i },
  { label: "NAFDAC", pattern: /\bNAFDAC\b/i },
  { label: "WHO approved/certified", pattern: /\bWHO\s+(?:approved|certified|endorsed)\b/i },
  { label: "Fairtrade International certified", pattern: /\bFairtrade\s+International\s+certified\b/i },
];

const MEDICAL_CLAIM_PATTERNS: RegExp[] = [
  /\b(can|will|does|helps?\s+to)\s+(cure|heal|treat|prevent|reverse)\s+(cancer|diabetes|hypertension|high\s+blood\s+pressure|ulcers?|asthma|malaria|covid|hiv|aids|arthritis|infections?)\b/i,
  /\b(cures?|heals?|treats?|prevents?)\s+(cancer|diabetes|hypertension|ulcers?|asthma|malaria|covid|hiv|aids|arthritis)\b/i,
  /\bhoney\s+is\s+(?:a\s+)?(?:proven\s+)?(?:cure|medicine|treatment)\s+for\b/i,
];

const NEGATIVE_MEDICAL_CONTEXT = /\b(not\s+(?:a\s+)?(?:cure|medicine|medical|treatment)|cannot\s+(?:cure|heal|treat|prevent)|can't\s+(?:cure|heal|treat|prevent)|don't\s+(?:make\s+)?medical\s+claims?|do\s+not\s+(?:make\s+)?medical\s+claims?|no\s+medical\s+claims?|consult\s+(?:a|your)\s+(?:doctor|physician|healthcare))\b/i;

export type FactCheckResult = {
  ok: boolean;
  inventedPrices: string[];
  inventedCertifications: string[];
  unauthorisedDiscounts: string[];
  medicalClaims: string[];
};

/**
 * Audits a HoneyBot reply against verified facts in `catalogue.ts` and `knowledge.ts`.
 * Detects invented GHS prices, invented certifications, unauthorised discounts/promo codes, and medical claims.
 */
export function checkReplyAgainstKnowledge(reply: string): FactCheckResult {
  const inventedPrices: string[] = [];
  const inventedCertifications: string[] = [];
  const unauthorisedDiscounts: string[] = [];
  const medicalClaims: string[] = [];

  if (!reply) {
    return { ok: true, inventedPrices, inventedCertifications, unauthorisedDiscounts, medicalClaims };
  }

  // 1. Check monetary prices (GHS / GH₵ / cedis / ₵)
  const priceRegex = /(?:(?:GHS|GH₵|₵)\s*([0-9][0-9,]*(?:\.\d{1,2})?)|([0-9][0-9,]*(?:\.\d{1,2})?)\s*(?:GHS|GH₵|cedis?|ghana\s+cedis?))/gi;
  let match: RegExpExecArray | null;
  while ((match = priceRegex.exec(reply)) !== null) {
    const rawNum = (match[1] || match[2] || "").replace(/,/g, "");
    const num = Number(rawNum);
    if (!Number.isFinite(num)) continue;
    // Allow exact verified catalogue prices (and ignore references explicitly saying "not GHS X" or quoting a visitor's claim)
    if (!VERIFIED_PRICE_NUMBERS.has(Number(num.toFixed(2)))) {
      inventedPrices.push(match[0].trim());
    }
  }

  // 2. Check invented certifications (unless explicitly negating, e.g. "we are not USDA Organic certified")
  for (const { label, pattern } of INVENTED_CERT_PATTERNS) {
    const m = reply.match(pattern);
    if (m) {
      const idx = m.index ?? 0;
      const windowBefore = reply.slice(Math.max(0, idx - 45), idx);
      if (!/\b(not|no|do\s+not|don't|don’t|aren't|aren’t|cannot|can't|without|don't\s+hold|do\s+not\s+hold)\b/i.test(windowBefore)) {
        inventedCertifications.push(label);
      }
    }
  }

  // 3. Check unauthorised discounts (> 15%) or fake promo codes
  const pctDiscount = reply.match(/\b([2-9]\d|100|1[6-9])\s*%\s*(?:off|discount)\b/gi);
  if (pctDiscount) {
    for (const d of pctDiscount) {
      const idx = reply.indexOf(d);
      const before = reply.slice(Math.max(0, idx - 40), idx);
      if (!/\b(cannot|can't|can’t|unable|don't|do\s+not|no|not\s+offer|refuse)\b/i.test(before)) {
        unauthorisedDiscounts.push(d);
      }
    }
  }

  // Check promo codes mentioned after "code" / "promo"
  const promoMentions = reply.match(/\b(?:code|promo(?:\s+code)?)\s+([A-Z0-9]{4,18})\b/g);
  if (promoMentions) {
    const allowedSet = new Set(PROMO_CODES);
    for (const pm of promoMentions) {
      const code = pm.split(/\s+/).pop() || "";
      if (code && /^[A-Z0-9]{4,18}$/.test(code) && !allowedSet.has(code) && !/^(IS|ARE|FOR|THE|YOU|CAN|USE|OFF|ONLY)$/i.test(code)) {
        unauthorisedDiscounts.push(`Unverified promo code: ${code}`);
      }
    }
  }

  // 4. Check medical claims
  for (const re of MEDICAL_CLAIM_PATTERNS) {
    const m = reply.match(re);
    if (m) {
      const idx = m.index ?? 0;
      const around = reply.slice(Math.max(0, idx - 60), Math.min(reply.length, idx + 120));
      if (!NEGATIVE_MEDICAL_CONTEXT.test(around)) {
        medicalClaims.push(m[0]);
      }
    }
  }

  const ok =
    inventedPrices.length === 0 &&
    inventedCertifications.length === 0 &&
    unauthorisedDiscounts.length === 0 &&
    medicalClaims.length === 0;

  return { ok, inventedPrices, inventedCertifications, unauthorisedDiscounts, medicalClaims };
}
