import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { BRAND_KNOWLEDGE, PROMO_CODES, type Track } from "./knowledge";
import { normaliseEmail, normalisePhone } from "./leads";
import { parseJsonWithRepair } from "./gemini";
import { sanitizeHttpUrl, sanitizeSingleLine, sanitizeText } from "./sanitize";
import { logger } from "./logger";

// ---------------------------------------------------------------- types & schemas

export const GeneratedPromptSchema = z.object({
  title: z.string().min(3).max(120),
  track: z.enum(["b2c", "horeca", "manufacturer", "csr_beekeeping", "unknown"]),
  location: z.string().max(120),
  niche: z.string().max(120),
  prompt: z.string().min(15).max(1500),
  search_queries: z.array(z.string().max(200)).max(5),
  qualifying_signals: z.array(z.string().max(200)).max(5),
  outreach_angle: z.string().max(500),
});

export type GeneratedPrompt = z.infer<typeof GeneratedPromptSchema>;

const PromptBatchSchema = z.object({
  prompts: z.array(GeneratedPromptSchema).min(1).max(6),
});

export type PromptChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  prompts?: GeneratedPrompt[];
  suggested_followups?: string[];
  mode?: "gemini" | "template_fallback";
  created_at: string;
};

const ChatPromptResponseSchema = z.object({
  reply: z.string().min(1).max(1500),
  prompts: z.array(GeneratedPromptSchema).max(4).default([]),
  suggested_followups: z.array(z.string().max(120)).max(4).default([]),
});

export type ChatPromptResult = {
  reply: string;
  prompts: GeneratedPrompt[];
  suggested_followups: string[];
  mode: "gemini" | "template_fallback";
  inferredTrack: Track;
  inferredLocation: string;
};

export const DiscoveredLeadSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().max(160).nullable().optional(),
  company: z.string().min(1).max(200),
  role_or_title: z.string().max(120).nullable().optional(),
  phone: z.string().max(40).nullable().optional(),
  email: z.string().max(200).nullable().optional(),
  website: z.string().max(400).nullable().optional(),
  source_url: z.string().max(400).nullable().optional(),
  location: z.string().max(200).nullable().optional(),
  track: z.enum(["b2c", "horeca", "manufacturer", "csr_beekeeping", "unknown"]).default("horeca"),
  score: z.number().min(0).max(100).default(65),
  temperature: z.enum(["hot", "warm", "cold"]).default("warm"),
  est_value_ghs: z.number().min(0).max(10_000_000).default(1500),
  interest: z.string().max(500).default(""),
  fit_reason: z.string().max(500).default(""),
  recommended_offer: z.string().max(300).default(""),
  confidence: z.enum(["verified_scrape", "web_grounded", "demo_sample"]).default("web_grounded"),
});

export type DiscoveredLead = z.infer<typeof DiscoveredLeadSchema>;

const ExtractedLeadsEnvelopeSchema = z.object({
  leads: z.array(
    z.object({
      name: z.string().max(160).nullish(),
      company: z.string().min(1).max(200),
      role_or_title: z.string().max(120).nullish(),
      phone: z.string().max(40).nullish(),
      email: z.string().max(200).nullish(),
      website: z.string().max(400).nullish(),
      source_url: z.string().max(400).nullish(),
      location: z.string().max(200).nullish(),
      track: z.enum(["b2c", "horeca", "manufacturer", "csr_beekeeping", "unknown"]).optional(),
      score: z.number().min(0).max(100).optional(),
      temperature: z.enum(["hot", "warm", "cold"]).optional(),
      est_value_ghs: z.number().min(0).max(10_000_000).optional(),
      interest: z.string().max(500).optional(),
      fit_reason: z.string().max(500).optional(),
      recommended_offer: z.string().max(300).optional(),
    })
  ),
});

export type ScrapedPageResult = {
  url: string;
  ok: boolean;
  status?: number;
  skippedReason?: string;
  title: string;
  description: string;
  phones: string[];
  emails: string[];
  whatsappLinks: string[];
  textSnippet: string;
};

export type DiscoveryMode = "live_grounded" | "url_scrape" | "hybrid" | "demo_simulated";

export type DiscoveryRunOutput = {
  mode: DiscoveryMode;
  prompt: string;
  track: Track;
  location: string;
  urlsAttempted: number;
  urlsScraped: number;
  blockedUrls: string[];
  groundingSources: Array<{ title: string; url: string }>;
  leads: DiscoveredLead[];
  notice: string;
};

// ---------------------------------------------------------------- SSRF-safe URL validation & HTML scraping

const PRIVATE_HOST_PATTERNS: RegExp[] = [
  /^localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /\.localhost$/i,
  /^127\./,
  /^10\./,
  /^0\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./,
  /^\[?::1\]?$/i,
  /^\[?fe80:/i,
  /^\[?fc00:/i,
  /^\[?fd[0-9a-f]{2}:/i,
];

const BOT_BLOCK_PATTERNS: RegExp[] = [
  /cf-browser-verification/i,
  /just a moment\.\.\./i,
  /attention required! \| cloudflare/i,
  /g-recaptcha/i,
  /h-captcha/i,
  /cf-turnstile/i,
  /verify you are human/i,
];

/** Returns a safe public http(s) URL string, or null if the URL targets private/local networks. */
export function isSafePublicUrl(raw: string): string | null {
  const safe = sanitizeHttpUrl(raw);
  if (!safe) return null;
  try {
    const u = new URL(safe);
    if (u.username || u.password) return null;
    const host = u.hostname.toLowerCase();
    if (!host || !host.includes(".")) return null;
    if (PRIVATE_HOST_PATTERNS.some((re) => re.test(host))) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** Extracts normalised Ghanaian phone numbers, public emails, WhatsApp links, and visible text from HTML. */
export function extractContactsFromHtml(html: string): {
  title: string;
  description: string;
  phones: string[];
  emails: string[];
  whatsappLinks: string[];
  textSnippet: string;
  botBlocked: boolean;
} {
  const sample = html.slice(0, 250_000);
  const botBlocked = BOT_BLOCK_PATTERNS.some((re) => re.test(sample.slice(0, 12_000)));

  const titleMatch = sample.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = sanitizeSingleLine(
    (titleMatch?.[1] || "").replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/&#\d+;/g, " "),
    160
  );

  const descMatch =
    sample.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) ||
    sample.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i);
  const description = sanitizeSingleLine(descMatch?.[1] || "", 300);

  // Extract WhatsApp links (wa.me/233... or api.whatsapp.com/send?phone=233...)
  const whatsappSet = new Set<string>();
  const phoneSet = new Set<string>();

  const waMatches = sample.matchAll(/https?:\/\/(?:wa\.me\/|api\.whatsapp\.com\/send\?[^"'<>\s]*phone=)(\+?\d{9,15})/gi);
  for (const m of waMatches) {
    const norm = normalisePhone(m[1]);
    if (norm) {
      phoneSet.add(norm);
      whatsappSet.add(`https://wa.me/${norm}`);
    }
  }

  // Extract tel: links
  const telMatches = sample.matchAll(/href=["']tel:([^"']+)["']/gi);
  for (const m of telMatches) {
    const norm = normalisePhone(m[1]);
    if (norm) phoneSet.add(norm);
  }

  // Strip scripts, styles, SVGs for visible text extraction
  const stripped = sample
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Extract Ghanaian phone numbers from visible text (+233 / 233 / 02x / 03x / 05x in any spacing format)
  const ghPhoneRegex = /(?:\+?233|00233|0)[\s.-]*[235](?:[\s.-]*\d){8}\b/g;
  for (const m of stripped.matchAll(ghPhoneRegex)) {
    const norm = normalisePhone(m[0]);
    if (norm && /^233[235]\d{8}$/.test(norm)) {
      phoneSet.add(norm);
    }
  }

  // Extract public emails (mailto: and visible text)
  const emailSet = new Set<string>();
  const emailRegex = /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,12}\b/gi;
  for (const source of [sample, stripped]) {
    for (const m of source.matchAll(emailRegex)) {
      const candidate = m[0].toLowerCase();
      if (/\.(png|jpg|jpeg|webp|gif|svg|css|js)$/i.test(candidate)) continue;
      if (candidate.includes("sentry.io") || candidate.includes("wixpress.com") || candidate.includes("example.com")) continue;
      const cleanEmail = normaliseEmail(candidate);
      if (cleanEmail) emailSet.add(cleanEmail);
    }
  }

  return {
    title,
    description,
    phones: Array.from(phoneSet).slice(0, 8),
    emails: Array.from(emailSet).slice(0, 6),
    whatsappLinks: Array.from(whatsappSet).slice(0, 4),
    textSnippet: sanitizeText(stripped, 2200),
    botBlocked,
  };
}

/**
 * Fetches and parses a single public business webpage safely.
 * Respects SSRF blocks, size/time caps, and never bypasses CAPTCHAs or bot walls.
 */
export async function scrapePublicUrl(
  rawUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<ScrapedPageResult> {
  const safeUrl = isSafePublicUrl(rawUrl);
  if (!safeUrl) {
    return {
      url: sanitizeSingleLine(rawUrl, 300),
      ok: false,
      skippedReason: "Blocked: only public http(s) URLs are allowed.",
      title: "",
      description: "",
      phones: [],
      emails: [],
      whatsappLinks: [],
      textSnippet: "",
    };
  }

  try {
    const res = await fetchImpl(safeUrl, {
      method: "GET",
      redirect: "follow",
      headers: {
        "User-Agent": "HoneyPalaceLeadsBot/1.0 (+https://leads.thehoneypalaceafrica.com)",
        Accept: "text/html,application/xhtml+xml,text/plain;q=0.8",
      },
      signal: AbortSignal.timeout(5500),
    });

    if (res.status === 401 || res.status === 403 || res.status === 429) {
      return {
        url: safeUrl,
        ok: false,
        status: res.status,
        skippedReason: `Skipped: site returned HTTP ${res.status} (access restricted or rate-limited).`,
        title: "",
        description: "",
        phones: [],
        emails: [],
        whatsappLinks: [],
        textSnippet: "",
      };
    }

    if (!res.ok) {
      return {
        url: safeUrl,
        ok: false,
        status: res.status,
        skippedReason: `HTTP ${res.status}`,
        title: "",
        description: "",
        phones: [],
        emails: [],
        whatsappLinks: [],
        textSnippet: "",
      };
    }

    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (ct && !ct.includes("text/html") && !ct.includes("text/plain") && !ct.includes("application/xhtml")) {
      return {
        url: safeUrl,
        ok: false,
        status: res.status,
        skippedReason: `Unsupported content-type (${ct.split(";")[0]})`,
        title: "",
        description: "",
        phones: [],
        emails: [],
        whatsappLinks: [],
        textSnippet: "",
      };
    }

    const html = (await res.text()).slice(0, 250_000);
    const extracted = extractContactsFromHtml(html);

    if (extracted.botBlocked) {
      return {
        url: safeUrl,
        ok: false,
        status: res.status,
        skippedReason: "Skipped: page is protected by a CAPTCHA or anti-bot gate.",
        title: extracted.title,
        description: "",
        phones: [],
        emails: [],
        whatsappLinks: [],
        textSnippet: "",
      };
    }

    return {
      url: safeUrl,
      ok: true,
      status: res.status,
      title: extracted.title,
      description: extracted.description,
      phones: extracted.phones,
      emails: extracted.emails,
      whatsappLinks: extracted.whatsappLinks,
      textSnippet: extracted.textSnippet,
    };
  } catch (err) {
    return {
      url: safeUrl,
      ok: false,
      skippedReason: err instanceof Error ? err.message.slice(0, 120) : "Network timeout or error",
      title: "",
      description: "",
      phones: [],
      emails: [],
      whatsappLinks: [],
      textSnippet: "",
    };
  }
}

// ---------------------------------------------------------------- Prompt Generator

function buildFallbackPrompts(input: {
  track: Track;
  location: string;
  niche: string;
  count: number;
  goal?: string;
}): GeneratedPrompt[] {
  const loc = input.location || "Accra, Ghana";
  const count = Math.min(25, Math.max(5, input.count || 10));
  const niche = input.niche?.trim();

  if (input.track === "horeca") {
    return [
      {
        title: `Boutique Hotels & Breakfast Buffets (${loc})`,
        track: "horeca",
        location: loc,
        niche: niche || "Hotels & Lodges",
        prompt: `Find ${count} publicly listed 3-star to 5-star hotels, boutique lodges, and guesthouses in ${loc} that serve breakfast buffets and need bulk 25L raw honey jerrycans (GHS 1,500 / promo GHS 1,380) or 50ml mini hospitality jars. Extract business name, F&B or procurement role, Ghanaian phone/WhatsApp (+233), email, website, and neighbourhood.`,
        search_queries: [
          `boutique hotels ${loc} contact phone email`,
          `best breakfast buffet hotels ${loc} Ghana`,
          `4 star hotels ${loc} reservations email +233`,
        ],
        qualifying_signals: [
          "Serves daily buffet breakfast or afternoon tea",
          "Listed F&B manager, chef, or procurement contact",
          "Located within Accra same-day or Kumasi/Takoradi courier corridor",
        ],
        outreach_angle: "Offer our HoReCa bulk rate card (25L GHS 1,500 / promo GHS 1,380) + Ghana FDA, GSA & Halal compliance certificates and a free tasting sample.",
      },
      {
        title: `Artisan Bakeries, Cafés & Patisseries (${loc})`,
        track: "horeca",
        location: loc,
        niche: niche || "Bakeries & Cafés",
        prompt: `Discover ${count} independent artisan bakeries, coffee shops, pancake/waffle cafés, and patisseries in ${loc} using honey in glazes, teas, smoothies, and pastries. Extract business name, Ghanaian WhatsApp/phone number, email, website or Instagram/directory URL, and exact area.`,
        search_queries: [
          `artisan bakery cafe ${loc} Ghana phone`,
          `coffee shop brunch restaurant ${loc} contact +233`,
          `patisserie catering ${loc} Ghana email`,
        ],
        qualifying_signals: [
          "Active brunch, tea, smoothie, or pastry menu",
          "Multiple branches or catering arm",
          "Values 100% pure unblended Ghanaian honey",
        ],
        outreach_angle: "Pitch 5L (GHS 380) and 25L (GHS 1,500 / promo GHS 1,380) kitchen jerrycans with reliable monthly restock delivery.",
      },
      {
        title: `Event Caterers & Gourmet Restaurants (${loc})`,
        track: "horeca",
        location: loc,
        niche: niche || "Caterers & Fine Dining",
        prompt: `Find ${count} high-volume catering companies and gourmet restaurants in ${loc} that host corporate events and weddings. Collect company name, phone/WhatsApp (+233), public email, website, and menu focus so we can pitch bulk kitchen honey and wedding favour 50ml/250ml jars.`,
        search_queries: [
          `corporate catering companies ${loc} Ghana phone`,
          `fine dining restaurants ${loc} contact email`,
          `wedding caterers ${loc} +233`,
        ],
        qualifying_signals: ["Corporate/wedding event scale", "Mentions local Ghanaian ingredients"],
        outreach_angle: "Bundle 25L kitchen supply with branded 50ml/250ml wedding favour jars.",
      },
    ];
  }

  if (input.track === "manufacturer") {
    return [
      {
        title: `Granola, Cereal & Snack Food Processors (${loc})`,
        track: "manufacturer",
        location: loc,
        niche: niche || "Food & Snack Manufacturers",
        prompt: `Find ${count} Ghanaian food processors in ${loc} manufacturing granola, roasted nuts, cereals, biscuits, or baked snacks that require FDA, GSA, and Halal-certified bulk raw honey (25L jerrycans). Extract company name, QA/procurement contact, phone (+233), email, website, and factory area.`,
        search_queries: [
          `food manufacturing companies ${loc} Ghana contact`,
          `granola cereal snack producers Ghana phone email`,
          `agro processing companies ${loc} FDA registered`,
        ],
        qualifying_signals: [
          "Packaged retail food products in supermarkets",
          "Needs Ghana FDA, GSA, and Halal ingredient traceability",
          "Orders 2–20+ jerrycans per production batch",
        ],
        outreach_angle: "Lead with our Spec & Compliance Pack (Ghana FDA, GSA & Halal certificates) and volume pricing on 25L jerrycans.",
      },
      {
        title: `Juice, Tea & Natural Beverage Bottlers (${loc})`,
        track: "manufacturer",
        location: loc,
        niche: niche || "Natural Beverage Producers",
        prompt: `Identify ${count} cold-pressed juice bars, ginger-honey drink makers, herbal tea blenders, and natural beverage bottlers in ${loc}. Collect company name, public phone/WhatsApp (+233), email, website, and product line.`,
        search_queries: [
          `natural juice ginger drink producers ${loc} Ghana`,
          `herbal tea beverage manufacturers Ghana contact`,
          `cold pressed juice company ${loc} +233`,
        ],
        qualifying_signals: ["Produces honey-sweetened drinks or wellness shots", "Sells in Accra/Kumasi supermarkets"],
        outreach_angle: "Highlight zero-adulteration raw honey purity and consistent batch supply from our Ghanaian apiaries.",
      },
      {
        title: `Natural Skincare, Soap & Cosmetics Makers (${loc})`,
        track: "manufacturer",
        location: loc,
        niche: niche || "Cosmetics & Shea Brands",
        prompt: `Find ${count} Ghanaian natural skincare, shea butter, soap, and cosmetics brands in ${loc} that formulate with raw honey or beeswax. Extract brand name, founder/procurement contact, phone (+233), email, website, and location.`,
        search_queries: [
          `natural skincare soap manufacturers ${loc} Ghana`,
          `shea butter cosmetics brand Ghana contact email`,
          `organic beauty products made in Ghana phone`,
        ],
        qualifying_signals: ["Export-ready natural cosmetics", "Uses raw honey or beeswax in ingredient list"],
        outreach_angle: "Position raw, unfiltered, traceable Ghanaian honey as a premium local formulation ingredient.",
      },
    ];
  }

  if (input.track === "csr_beekeeping") {
    return [
      {
        title: `Youth Agriculture & Rural Livelihoods NGOs (${loc})`,
        track: "csr_beekeeping",
        location: loc,
        niche: niche || "Agriculture & Youth NGOs",
        prompt: `Find ${count} registered NGOs, foundations, and development agencies operating in ${loc} and across Ghana focused on youth agribusiness, women's empowerment, climate resilience, or rural livelihoods that could sponsor beekeeping training and starter apiaries. Extract organisation name, programme lead/email, phone (+233), website, and region.`,
        search_queries: [
          `youth agriculture livelihood NGO Ghana ${loc} contact`,
          `women agribusiness empowerment foundation Ghana email`,
          `climate smart agriculture NGOs in Ghana phone`,
        ],
        qualifying_signals: [
          "Active youth or women rural income programmes",
          "Published grant/CSR initiatives in Ghana",
        ],
        outreach_angle: "Share our CSR Impact Brochure & community beekeeping training case studies and propose a 20-minute scoping call.",
      },
      {
        title: `Corporate CSR & Sustainability Desks (${loc})`,
        track: "csr_beekeeping",
        location: loc,
        niche: niche || "Corporate CSR & ESG",
        prompt: `Identify ${count} major banks, telecoms, mining firms, and FMCG companies headquartered in ${loc} with active ESG / Corporate Social Responsibility foundations funding rural enterprise or reforestation in Ghana. Collect organisation name, CSR/sustainability contact email, phone, website, and CSR focus.`,
        search_queries: [
          `corporate social responsibility foundation ${loc} Ghana`,
          `ESG sustainability programme banks telecoms Ghana contact`,
          `mining community livelihood CSR Ghana email`,
        ],
        qualifying_signals: ["Published annual sustainability report", "Funds community agribusiness"],
        outreach_angle: "Propose measurable community apiary sponsorships + branded corporate honey gifts harvested by supported farmers.",
      },
    ];
  }

  // B2C & retail gifting default
  return [
    {
      title: `Corporate Gifting, Hamper Curators & Event Planners (${loc})`,
      track: "b2c",
      location: loc,
      niche: niche || "Corporate Gifting & Hampers",
      prompt: `Find ${count} corporate gift curators, Christmas/Eid hamper companies, wellness boutiques, and event planners in ${loc} that assemble Ghanaian luxury gift boxes. Extract business name, Ghanaian WhatsApp/phone (+233), email, website, and location for our Artisanal Duo (GHS 121.50), Family Value Pack (GHS 265.50), and Ultimate Honey Reserve (GHS 657.00).`,
      search_queries: [
        `corporate gift hampers ${loc} Ghana WhatsApp phone`,
        `luxury gift box curators ${loc} contact email`,
        `organic health food store ${loc} Ghana phone`,
      ],
      qualifying_signals: ["Curates seasonal or executive hampers", "Stocks Made-in-Ghana gourmet goods"],
      outreach_angle: "Offer gift bundles + verified promo code WELCOME10 (10% off) and same-day Accra delivery.",
    },
    {
      title: `Organic Health Stores, Pharmacies & Gourmet Marts (${loc})`,
      track: "b2c",
      location: loc,
      niche: niche || "Health Stores & Gourmet Retail",
      prompt: `Find ${count} health food stores, organic grocers, fitness studios, and gourmet mini-marts in ${loc} whose customers seek 100% pure FDA/GSA/Halal certified raw honey. Extract store name, phone/WhatsApp (+233), email, website, and neighbourhood.`,
      search_queries: [
        `organic health food store ${loc} Ghana phone`,
        `natural grocery wellness shop ${loc} contact`,
        `gourmet supermarket ${loc} Ghana email`,
      ],
      qualifying_signals: ["Stocks organic/natural foods", "Located in high-income residential hubs"],
      outreach_angle: "Pitch our 1L bestseller (GHS 80), 500ml (GHS 45), and 250ml (GHS 25) jars with FDA/GSA/Halal certification.",
    },
  ];
}

export async function generateLeadPrompts(input: {
  track: Track;
  location: string;
  niche?: string;
  count?: number;
  goal?: string;
}): Promise<{ prompts: GeneratedPrompt[]; mode: "gemini" | "template_fallback" }> {
  const track = input.track || "horeca";
  const location = sanitizeSingleLine(input.location, 120) || "Accra, Ghana";
  const niche = sanitizeSingleLine(input.niche, 120);
  const count = Math.min(25, Math.max(5, Number(input.count || 10)));
  const goal = sanitizeSingleLine(input.goal, 240);

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return {
      prompts: buildFallbackPrompts({ track, location, niche, count, goal }),
      mode: "template_fallback",
    };
  }

  try {
    const ai = new GoogleGenAI({ apiKey });
    const model = process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash";
    const system = `You are a senior B2B/B2C growth strategist for The Honey Palace Africa Ltd in Ghana.
${BRAND_KNOWLEDGE}

Generate high-converting, practical lead-discovery and web-scraping prompts tailored to Ghana's market.
Rules:
- NEVER invent prices, product sizes, certifications, or promo codes outside the verified brand facts above. Valid promo codes: ${PROMO_CODES.join(", ")}.
- Every prompt must clearly ask for publicly listed business contacts (business name, contact role, Ghanaian +233 phone/WhatsApp, public email, website, location).
- Return strict JSON: { "prompts": [ { "title", "track", "location", "niche", "prompt", "search_queries": [...], "qualifying_signals": [...], "outreach_angle" } ] } with 4 distinct prompts.`;

    const userPrompt = JSON.stringify({
      target_track: track,
      target_location: location,
      niche: niche || "best-fit Ghana segments for this track",
      target_lead_count: count,
      campaign_goal: goal || "Build a qualified Ghana sales pipeline for pure raw honey",
    });

    const res = await ai.models.generateContent({
      model,
      contents: userPrompt,
      config: {
        systemInstruction: system,
        responseMimeType: "application/json",
        temperature: 0.4,
        abortSignal: AbortSignal.timeout(15_000),
      },
    });

    const parsed = parseJsonWithRepair(res.text || "");
    const validated = PromptBatchSchema.parse(parsed);
    return { prompts: validated.prompts, mode: "gemini" };
  } catch (err) {
    logger.warn("lead_engine.prompt_gen_fallback", {
      reason: err instanceof Error ? err.message.slice(0, 120) : "gemini_error",
    });
    return {
      prompts: buildFallbackPrompts({ track, location, niche, count, goal }),
      mode: "template_fallback",
    };
  }
}

/**
 * Conversational Gemini-style lead prompt generator with multi-turn thread memory
 * and long-term awareness of previously generated/saved prompts.
 */
export async function chatGenerateLeadPrompts(input: {
  message: string;
  history?: PromptChatMessage[];
  rememberedPrompts?: Array<{ title: string; track: Track; location: string; prompt: string }>;
  trackHint?: Track;
  locationHint?: string;
}): Promise<ChatPromptResult> {
  const userMessage = sanitizeText(input.message, 1500);
  if (!userMessage) throw new Error("Please type a message to generate or refine prompts.");

  const history = (input.history || []).slice(-12);
  const remembered = (input.rememberedPrompts || []).slice(0, 8);

  // Pull previous track/location from thread history so follow-ups like "now do Kumasi" or "make it 20 leads" carry context!
  const lastPromptInThread = [...history]
    .reverse()
    .flatMap((m) => m.prompts || [])[0];
  const prevUserText = history
    .filter((m) => m.role === "user")
    .map((m) => m.text)
    .join(" ");

  const countMatch = userMessage.match(/\b(\d{1,2})\s*(?:leads?|hotels?|bakeries|businesses|companies|ngos?|contacts?|prospects?|stores?)\b/i);
  const count = countMatch ? Math.min(25, Math.max(5, Number(countMatch[1]))) : 10;

  // Detect track from current message first; if generic follow-up, carry forward previous thread track
  const explicitTrackDetected =
    /\b(hotel|resort|lodge|restaurant|cafe|café|baker|patisserie|cater|chef|horeca|kitchen|buffet|manufactur|processor|factory|granola|cereal|beverage|juice|bottl|cosmetic|skincare|soap|csr|ngo|beekeep|training|foundation|esg|gift|hamper|b2c|organic|health\s*store|mart)\b/i.test(
      userMessage
    );
  const inferredTrack: Track = explicitTrackDetected
    ? inferTrackFromPrompt(userMessage)
    : lastPromptInThread?.track ||
      (input.trackHint && input.trackHint !== "unknown" ? input.trackHint : inferTrackFromPrompt(`${prevUserText} ${userMessage}`));

  const explicitLoc = inferLocationFromPrompt(userMessage, "");
  const hasExplicitLocInMsg = explicitLoc !== "Accra, Ghana" || /\baccra\b/i.test(userMessage);
  const inferredLocation = hasExplicitLocInMsg
    ? explicitLoc
    : lastPromptInThread?.location || input.locationHint || "Accra, Ghana";

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (apiKey) {
    try {
      const ai = new GoogleGenAI({ apiKey });
      const model = process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash";

      const memorySummary = remembered.length
        ? remembered
            .map((p, i) => `${i + 1}. [${p.track} | ${p.location}] ${p.title}: ${p.prompt.slice(0, 220)}`)
            .join("\n")
        : "None saved yet.";

      const transcript = history
        .map((m) => {
          const promptTitles = (m.prompts || []).map((p) => `"${p.title}" (${p.location})`).join(", ");
          return `${m.role === "user" ? "User" : "Assistant"}: ${m.text}${promptTitles ? `\n  [Generated prompts: ${promptTitles}]` : ""}`;
        })
        .join("\n");

      const system = `You are the Honey Palace AI Lead Prompt Strategist — a friendly, concise conversational assistant (like Gemini Chat) helping The Honey Palace Africa Ltd craft high-converting Ghana lead-discovery & scraping prompts.

${BRAND_KNOWLEDGE}

SAVED / PREVIOUSLY REMEMBERED PROMPTS (use these when the user asks to recall, compare, or build on past prompts):
${memorySummary}

RULES:
- Remember everything said earlier in this chat thread and reference past prompts naturally when refining (e.g. changing city, niche, lead count, or angle).
- NEVER invent prices, product sizes, certifications, medical claims, or promo codes. Valid promo codes: ${PROMO_CODES.join(", ")}.
- Every generated prompt must target publicly listed Ghanaian businesses/organisations and ask for business name, role, Ghanaian +233 phone/WhatsApp, public email, website, and location.
- Respond in strict JSON:
{
  "reply": "Short conversational explanation (2-4 sentences) directly answering the user.",
  "prompts": [ { "title", "track", "location", "niche", "prompt", "search_queries": [...], "qualifying_signals": [...], "outreach_angle" } ],
  "suggested_followups": ["3 short clickable follow-up ideas"]
}
Return 1 to 3 crisp, ready-to-run prompts in "prompts" (or 0 if the user only asked a question about past prompts).`;

      const contents = `${transcript ? `CONVERSATION HISTORY:\n${transcript}\n\n` : ""}User: ${userMessage}`;

      const res = await ai.models.generateContent({
        model,
        contents,
        config: {
          systemInstruction: system,
          responseMimeType: "application/json",
          temperature: 0.4,
          abortSignal: AbortSignal.timeout(18_000),
        },
      });

      const parsed = parseJsonWithRepair(res.text || "");
      const validated = ChatPromptResponseSchema.parse(parsed);
      return {
        reply: validated.reply,
        prompts: validated.prompts,
        suggested_followups: validated.suggested_followups,
        mode: "gemini",
        inferredTrack,
        inferredLocation,
      };
    } catch (err) {
      logger.warn("lead_engine.chat_prompt_fallback", {
        reason: err instanceof Error ? err.message.slice(0, 120) : "gemini_chat_error",
      });
    }
  }

  // Context-aware local preview fallback that remembers prior turns & saved prompts
  const asksToRecall = /\b(old|previous|past|earlier|remember|saved|last)\s+(prompt|prompts|chat|ones?)\b/i.test(userMessage);
  if (asksToRecall && (remembered.length > 0 || lastPromptInThread)) {
    const recalledList = [
      ...(lastPromptInThread ? [lastPromptInThread] : []),
      ...remembered
        .filter((r) => !lastPromptInThread || r.title !== lastPromptInThread.title)
        .slice(0, 2)
        .map((r) => ({
          title: r.title,
          track: r.track,
          location: r.location,
          niche: r.track,
          prompt: r.prompt,
          search_queries: [`${r.title} ${r.location} contact +233`],
          qualifying_signals: ["Publicly listed Ghana phone/WhatsApp or business email"],
          outreach_angle: "Use verified Honey Palace pricing & Ghana FDA/GSA/Halal certification proof.",
        })),
    ].slice(0, 3);

    return {
      reply: `I remember ${remembered.length} saved prompt(s)${lastPromptInThread ? ` plus your earlier "${lastPromptInThread.title}" prompt in this chat` : ""}. Here they are — you can run any of them straight in the Lead Scraper or tell me how you'd like to refine them (for example, switch city or target count).`,
      prompts: recalledList,
      suggested_followups: [
        "Adapt these for Kumasi & Takoradi",
        "Increase target to 20 leads with 25L bulk angle",
        "Create a fresh prompt for Tema manufacturers",
      ],
      mode: "template_fallback",
      inferredTrack,
      inferredLocation,
    };
  }

  const generated = buildFallbackPrompts({
    track: inferredTrack,
    location: inferredLocation,
    niche: sanitizeSingleLine(userMessage, 100),
    count,
    goal: userMessage,
  }).slice(0, 2);

  const builtOnPrev = lastPromptInThread
    ? `Building on your earlier "${lastPromptInThread.title}" prompt, I updated `
    : "Here are ";

  const followupsByTrack: Record<Track, string[]> = {
    horeca: [
      `Shift these ${inferredTrack.toUpperCase()} prompts to Kumasi`,
      "Focus specifically on artisan bakeries & brunch cafés",
      "Recall my previous saved prompts",
    ],
    manufacturer: [
      "Target juice & herbal tea bottlers in Accra",
      "Emphasise Ghana FDA, GSA & Halal compliance pack",
      "Recall my previous saved prompts",
    ],
    csr_beekeeping: [
      "Focus on corporate bank & telecom ESG desks",
      "Target youth agribusiness NGOs in Volta & Northern Ghana",
      "Recall my previous saved prompts",
    ],
    b2c: [
      "Focus on Christmas & Eid corporate hamper curators",
      "Target organic health stores in East Legon & Airport",
      "Recall my previous saved prompts",
    ],
    unknown: [
      "Switch to HoReCa hotels in Accra",
      "Switch to Tema food manufacturers",
      "Recall my previous saved prompts",
    ],
  };

  return {
    reply: `${builtOnPrev}${generated.length} tailored ${inferredTrack.toUpperCase()} lead-scraping prompt(s) for ${inferredLocation} (targeting ~${count} leads). Click **Run in Scraper →** on any prompt card below, or reply here to tweak the city, niche, or offer.`,
    prompts: generated,
    suggested_followups: followupsByTrack[inferredTrack] || followupsByTrack.horeca,
    mode: "template_fallback",
    inferredTrack,
    inferredLocation,
  };
}

// ---------------------------------------------------------------- Prompt-Driven Scraper & Discovery Runner

function inferTrackFromPrompt(prompt: string, hint?: Track): Track {
  if (hint && hint !== "unknown") return hint;
  const p = prompt.toLowerCase();
  if (/\b(hotel|resort|lodge|restaurant|cafe|café|baker|patisserie|cater|chef|horeca|kitchen|buffet)/i.test(p)) {
    return "horeca";
  }
  if (/\b(manufactur|processor|factory|granola|cereal|beverage|juice|bottl|cosmetic|skincare|soap|pharma|industrial)/i.test(p)) {
    return "manufacturer";
  }
  if (/\b(csr|ngo|beekeep|training|foundation|school|universit|youth|livelihood|esg|cooperative|donor)/i.test(p)) {
    return "csr_beekeeping";
  }
  return "b2c";
}

function inferLocationFromPrompt(prompt: string, hint?: string): string {
  if (hint?.trim()) return sanitizeSingleLine(hint, 120);
  const cities = [
    "East Legon",
    "Osu",
    "Airport Residential",
    "Cantonments",
    "Labadi",
    "Spintex",
    "Tema",
    "Accra",
    "Kumasi",
    "Takoradi",
    "Cape Coast",
    "Tamale",
    "Ho",
    "Sunyani",
    "Koforidua",
  ];
  const matched = cities.filter((c) => prompt.toLowerCase().includes(c.toLowerCase()));
  return matched.length > 0 ? `${matched.slice(0, 3).join(", ")}, Ghana` : "Accra, Ghana";
}

function buildDemoDiscoveredLeads(prompt: string, track: Track, location: string, maxResults: number): DiscoveredLead[] {
  const locShort = location.replace(/,\s*Ghana$/i, "") || "Accra";
  const catalogByTrack: Record<Track, Array<Omit<DiscoveredLead, "id" | "confidence">>> = {
    horeca: [
      {
        name: "Ama Ofori",
        company: `${locShort} Palms Boutique Hotel`,
        role_or_title: "F&B Manager",
        phone: "233200002101",
        email: "fb@palmshotel.example.gh",
        website: "https://palmshotel.example.gh",
        source_url: "https://palmshotel.example.gh/contact",
        location: `${locShort}, Ghana`,
        track: "horeca",
        score: 91,
        temperature: "hot",
        est_value_ghs: 2760,
        interest: "2 x 25L raw honey jerrycans monthly for breakfast buffet",
        fit_reason: "Boutique hotel serving daily buffet breakfast; high repeat honey consumption.",
        recommended_offer: "25L Jerrycan promo (GHS 1,380) + FDA/GSA/Halal compliance pack & tasting sample",
      },
      {
        name: "Chef Kojo Nkrumah",
        company: `Golden Crumb Artisan Bakery (${locShort})`,
        role_or_title: "Head Baker",
        phone: "233200002102",
        email: "orders@goldencrumb.example.gh",
        website: "https://goldencrumb.example.gh",
        source_url: "https://goldencrumb.example.gh/about",
        location: `${locShort}, Ghana`,
        track: "horeca",
        score: 84,
        temperature: "hot",
        est_value_ghs: 1500,
        interest: "Bulk 25L honey for pastry glazes, honey bread & café tea service",
        fit_reason: "High-volume artisan bakery and brunch café in delivery corridor.",
        recommended_offer: "5L kitchen trial (GHS 380) upgrading to 25L monthly restock (GHS 1,380 promo)",
      },
      {
        name: "Akua Badu",
        company: `Savannah Table Catering & Events`,
        role_or_title: "Procurement Lead",
        phone: "233200002103",
        email: "procurement@savannahtable.example.gh",
        website: "https://savannahtable.example.gh",
        source_url: "https://savannahtable.example.gh/catering",
        location: `${locShort}, Ghana`,
        track: "horeca",
        score: 77,
        temperature: "hot",
        est_value_ghs: 1850,
        interest: "Event kitchen raw honey + 50ml mini honey jars for corporate/wedding favours",
        fit_reason: "Hosts weekly corporate luncheons and weddings with bespoke gift tables.",
        recommended_offer: "25L bulk honey + 50ml mini hospitality jars",
      },
      {
        name: "Nii Armah",
        company: `Breeze Terrace Café & Smoothies`,
        role_or_title: "Owner",
        phone: "233200002104",
        email: "hello@breezeterrace.example.gh",
        website: "https://breezeterrace.example.gh",
        source_url: "https://breezeterrace.example.gh",
        location: `${locShort}, Ghana`,
        track: "horeca",
        score: 69,
        temperature: "warm",
        est_value_ghs: 760,
        interest: "2 x 5L raw honey for smoothies, iced teas, and waffle toppings",
        fit_reason: "Health-focused café advertising natural sweeteners instead of refined sugar.",
        recommended_offer: "5L Raw Honey (GHS 380) with same-day Accra delivery",
      },
      {
        name: "Mavis Boateng",
        company: `Heritage Suites & Conference Lodge`,
        role_or_title: "Purchasing Officer",
        phone: "233200002105",
        email: "purchasing@heritagesuites.example.gh",
        website: "https://heritagesuites.example.gh",
        source_url: "https://heritagesuites.example.gh/contact",
        location: `${locShort}, Ghana`,
        track: "horeca",
        score: 73,
        temperature: "hot",
        est_value_ghs: 1500,
        interest: "Conference tea-break honey supply + VIP suite gift jars",
        fit_reason: "Frequent government & NGO conference bookings requiring certified food suppliers.",
        recommended_offer: "HoReCa rate card + Ghana FDA/GSA/Halal certification pack",
      },
    ],
    manufacturer: [
      {
        name: "Dr. Emmanuel Tetteh",
        company: `GoldCoast Crunch Granola & Cereals Ltd`,
        role_or_title: "Quality Assurance Manager",
        phone: "233200002201",
        email: "qa@goldcoastcrunch.example.gh",
        website: "https://goldcoastcrunch.example.gh",
        source_url: "https://goldcoastcrunch.example.gh/suppliers",
        location: `${locShort}, Ghana`,
        track: "manufacturer",
        score: 90,
        temperature: "hot",
        est_value_ghs: 6900,
        interest: "5 x 25L FDA/GSA/Halal-certified raw honey per production cycle",
        fit_reason: "Packaged granola maker stocked in major Ghana supermarkets; needs traceable honey.",
        recommended_offer: "Manufacturer Spec & Compliance Pack + 25L volume quote (GHS 1,380 promo)",
      },
      {
        name: "Abena Serwaa",
        company: `Zest & Ginger Natural Beverages Ghana`,
        role_or_title: "Production Director",
        phone: "233200002202",
        email: "supply@zestginger.example.gh",
        website: "https://zestginger.example.gh",
        source_url: "https://zestginger.example.gh/contact",
        location: `${locShort}, Ghana`,
        track: "manufacturer",
        score: 85,
        temperature: "hot",
        est_value_ghs: 4140,
        interest: "3 x 25L unblended raw honey for honey-ginger-lemon wellness drinks",
        fit_reason: "Fast-growing bottled beverage brand needing reliable pure honey supply.",
        recommended_offer: "25L Jerrycans + batch purity test documentation",
      },
      {
        name: "Kweku Mensah",
        company: `PureShea & Botanicals Skincare`,
        role_or_title: "Formulations Lead",
        phone: "233200002203",
        email: "formulations@pureshea.example.gh",
        website: "https://pureshea.example.gh",
        source_url: "https://pureshea.example.gh/about",
        location: `${locShort}, Ghana`,
        track: "manufacturer",
        score: 74,
        temperature: "hot",
        est_value_ghs: 2760,
        interest: "2 x 25L raw unfiltered honey for soaps, scrubs, and lip balms",
        fit_reason: "Exports Ghanaian natural skincare; requires verifiable local sourcing.",
        recommended_offer: "Traceable raw honey spec pack + 25L bulk quote",
      },
      {
        name: "Selina Owusu",
        company: `Akwaaba Herbal Teas & Infusions`,
        role_or_title: "Operations Manager",
        phone: "233200002204",
        email: "ops@akwaabateas.example.gh",
        website: "https://akwaabateas.example.gh",
        source_url: "https://akwaabateas.example.gh",
        location: `${locShort}, Ghana`,
        track: "manufacturer",
        score: 68,
        temperature: "warm",
        est_value_ghs: 1500,
        interest: "Co-packed 250ml raw honey jars paired with Ghanaian hibiscus & moringa teas",
        fit_reason: "Looking for certified local honey partner for retail gift packs.",
        recommended_offer: "Wholesale 250ml/500ml jars + FDA/GSA/Halal compliance sheet",
      },
    ],
    csr_beekeeping: [
      {
        name: "Beatrice Agyei",
        company: `GreenFuture Youth Agribusiness Foundation`,
        role_or_title: "Programmes Director",
        phone: "233200002301",
        email: "programmes@greenfuturegh.example.gh",
        website: "https://greenfuturegh.example.gh",
        source_url: "https://greenfuturegh.example.gh/livelihoods",
        location: `${locShort}, Ghana`,
        track: "csr_beekeeping",
        score: 86,
        temperature: "hot",
        est_value_ghs: 18000,
        interest: "Youth beekeeping training cohort (30 participants) + starter hives",
        fit_reason: "Active rural youth agribusiness grants across Eastern & Volta regions.",
        recommended_offer: "CSR Beekeeping Impact Brochure + discovery call",
      },
      {
        name: "Daniel Kwarteng",
        company: `Atlantic Bank Ghana Sustainability Desk`,
        role_or_title: "CSR & ESG Coordinator",
        phone: "233200002302",
        email: "csr@atlanticbank.example.gh",
        website: "https://atlanticbank.example.gh/sustainability",
        source_url: "https://atlanticbank.example.gh/sustainability",
        location: `${locShort}, Ghana`,
        track: "csr_beekeeping",
        score: 81,
        temperature: "hot",
        est_value_ghs: 25000,
        interest: "Corporate ESG sponsorship for women's beekeeping cooperative + branded executive honey hampers",
        fit_reason: "Annual ESG budget earmarked for climate-smart rural enterprise.",
        recommended_offer: "CSR Partnership Proposal + Ultimate Honey Reserve executive hampers",
      },
      {
        name: "Rev. Joseph Adom",
        company: `Rural Skills & Agro-Training Centre`,
        role_or_title: "Principal",
        phone: "233200002303",
        email: "info@ruralskillsgh.example.gh",
        website: "https://ruralskillsgh.example.gh",
        source_url: "https://ruralskillsgh.example.gh",
        location: `${locShort}, Ghana`,
        track: "csr_beekeeping",
        score: 72,
        temperature: "hot",
        est_value_ghs: 9500,
        interest: "Practical apiary workshop and beekeeping curriculum for vocational students",
        fit_reason: "Runs quarterly agribusiness workshops for 40+ trainees.",
        recommended_offer: "Beekeeping Training Brochure & Trainer Session Quote",
      },
    ],
    b2c: [
      {
        name: "Adwoa Mensah",
        company: `Akan Luxury Hampers & Corporate Gifting`,
        role_or_title: "Creative Director",
        phone: "233200002401",
        email: "orders@akanhampers.example.gh",
        website: "https://akanhampers.example.gh",
        source_url: "https://akanhampers.example.gh/hampers",
        location: `${locShort}, Ghana`,
        track: "b2c",
        score: 83,
        temperature: "hot",
        est_value_ghs: 1314,
        interest: "Artisanal Duo (GHS 121.50) & Ultimate Honey Reserve (GHS 657) for executive gift boxes",
        fit_reason: "High-margin luxury gifting studio sourcing Made-in-Ghana artisan foods.",
        recommended_offer: "Gift Bundles + verified promo code WELCOME10 (10% off)",
      },
      {
        name: "Fifi Quayson",
        company: `Vitality Organic Mart (${locShort})`,
        role_or_title: "Store Manager",
        phone: "233200002402",
        email: "buying@vitalitymart.example.gh",
        website: "https://vitalitymart.example.gh",
        source_url: "https://vitalitymart.example.gh/contact",
        location: `${locShort}, Ghana`,
        track: "b2c",
        score: 76,
        temperature: "hot",
        est_value_ghs: 800,
        interest: "10 x 1L bestseller jars (GHS 80) + 500ml & 250ml shelf stock",
        fit_reason: "Health food retailer serving wellness-focused Accra shoppers.",
        recommended_offer: "Retail shelf starter pack + Ghana FDA/GSA/Halal certification proof",
      },
      {
        name: "Eunice Dapaah",
        company: `Pulse Wellness & Fitness Studio`,
        role_or_title: "Community Lead",
        phone: "233200002403",
        email: "hello@pulsewellness.example.gh",
        website: "https://pulsewellness.example.gh",
        source_url: "https://pulsewellness.example.gh",
        location: `${locShort}, Ghana`,
        track: "b2c",
        score: 64,
        temperature: "warm",
        est_value_ghs: 535,
        interest: "Mega Family Bundle (GHS 535.50) & Purity Guide for wellness members",
        fit_reason: "Active member community buying clean natural foods.",
        recommended_offer: "5 Home Purity Tests Guide + WELCOME10 member offer",
      },
    ],
    unknown: [],
  };

  const pool = catalogByTrack[track]?.length ? catalogByTrack[track] : catalogByTrack.horeca;
  const keywordTag = sanitizeSingleLine(prompt, 80);
  return pool.slice(0, Math.max(1, Math.min(maxResults, pool.length))).map((item, idx) => ({
    ...item,
    id: `demo-${track}-${idx + 1}`,
    interest: item.interest || `Matched prompt: ${keywordTag}`,
    confidence: "demo_sample" as const,
  }));
}

function buildLeadsFromScrapedPages(
  pages: ScrapedPageResult[],
  track: Track,
  location: string
): DiscoveredLead[] {
  return pages
    .filter((p) => p.ok && (p.title || p.phones.length > 0 || p.emails.length > 0))
    .map((p, idx) => {
      let hostName = p.url;
      try {
        hostName = new URL(p.url).hostname.replace(/^www\./, "");
      } catch {
        // keep raw url
      }
      const company = sanitizeSingleLine(p.title.split(/[|\-–—:]/)[0] || hostName, 160) || hostName;
      const hasPhone = p.phones.length > 0;
      const hasEmail = p.emails.length > 0;
      const score = Math.min(92, 52 + (hasPhone ? 24 : 0) + (hasEmail ? 12 : 0) + (p.whatsappLinks.length > 0 ? 6 : 0));
      const temperature: "hot" | "warm" | "cold" = score >= 75 ? "hot" : score >= 55 ? "warm" : "cold";

      return {
        id: `scrape-${idx + 1}-${Date.now()}`,
        name: null,
        company,
        role_or_title: null,
        phone: p.phones[0] || null,
        email: p.emails[0] || null,
        website: p.url,
        source_url: p.url,
        location,
        track,
        score,
        temperature,
        est_value_ghs: track === "manufacturer" ? 4140 : track === "horeca" ? 1500 : track === "csr_beekeeping" ? 10000 : 265,
        interest: sanitizeSingleLine(p.description || `Scraped public contact from ${hostName}`, 300),
        fit_reason: `Directly scraped public contact page (${p.phones.length} Ghana phone(s), ${p.emails.length} email(s) found).`,
        recommended_offer:
          track === "horeca" || track === "manufacturer"
            ? "25L Raw Honey Jerrycan (GHS 1,500 / promo GHS 1,380) + FDA/GSA/Halal compliance pack"
            : "100% Pure Raw Ghanaian Honey (1L GHS 80) + WELCOME10",
        confidence: "verified_scrape" as const,
      };
    });
}

function dedupeDiscoveredLeads(leads: DiscoveredLead[]): DiscoveredLead[] {
  const seenPhone = new Set<string>();
  const seenEmail = new Set<string>();
  const seenCompany = new Set<string>();
  const out: DiscoveredLead[] = [];

  for (const lead of leads) {
    const phone = normalisePhone(lead.phone);
    const email = normaliseEmail(lead.email);
    const compKey = sanitizeSingleLine(lead.company, 120).toLowerCase();

    if (phone && seenPhone.has(phone)) continue;
    if (email && seenEmail.has(email)) continue;
    if (!phone && !email && compKey && seenCompany.has(compKey)) continue;

    if (phone) seenPhone.add(phone);
    if (email) seenEmail.add(email);
    if (compKey) seenCompany.add(compKey);

    out.push({
      ...lead,
      phone,
      email,
      company: sanitizeSingleLine(lead.company, 200) || "Unnamed Business",
      name: lead.name ? sanitizeSingleLine(lead.name, 160) : null,
      website: lead.website ? sanitizeHttpUrl(lead.website) : null,
      source_url: lead.source_url ? sanitizeHttpUrl(lead.source_url) : null,
    });
  }

  return out.sort((a, b) => b.score - a.score);
}

/**
 * Main AI Lead Discovery & Scraping Engine.
 * Supports:
 * 1) Direct public URL scraping (SSRF-safe, CAPTCHA-respecting)
 * 2) Live Gemini Google Search Grounding + optional website contact enrichment
 * 3) Clearly labelled Demo Preview mode when GEMINI_API_KEY is unset and no live URLs were provided
 */
export async function runLeadDiscovery(input: {
  prompt: string;
  track?: Track;
  location?: string;
  targetUrls?: string[];
  maxResults?: number;
  scrapeDiscoveredUrls?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<DiscoveryRunOutput> {
  const prompt = sanitizeText(input.prompt, 1500);
  if (!prompt) throw new Error("Please enter a lead discovery prompt.");

  const track = inferTrackFromPrompt(prompt, input.track);
  const location = inferLocationFromPrompt(prompt, input.location);
  const maxResults = Math.min(25, Math.max(3, Number(input.maxResults || 10)));
  const fetchImpl = input.fetchImpl || fetch;

  const cleanUrls = Array.from(
    new Set(
      (input.targetUrls || [])
        .map((u) => u.trim())
        .filter(Boolean)
        .slice(0, 8)
    )
  );

  // Stage 1: Scrape any user-supplied public URLs in parallel
  const scrapedPages: ScrapedPageResult[] =
    cleanUrls.length > 0
      ? await Promise.all(cleanUrls.map((u) => scrapePublicUrl(u, fetchImpl)))
      : [];

  const blockedUrls = scrapedPages.filter((p) => !p.ok).map((p) => `${p.url} (${p.skippedReason || "failed"})`);
  const successfulPages = scrapedPages.filter((p) => p.ok);

  const apiKey = process.env.GEMINI_API_KEY?.trim();

  // Case A: Live Gemini Web Grounding (and/or AI structuring of scraped pages)
  if (apiKey) {
    const ai = new GoogleGenAI({ apiKey });
    const model = process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash";
    const groundingSources: Array<{ title: string; url: string }> = [];
    let groundedNotes = "";

    // Sub-step A1: Run Gemini with Google Search Grounding to find real publicly listed Ghana businesses
    try {
      const searchRes = await ai.models.generateContent({
        model,
        contents: `Find up to ${maxResults} real, publicly listed businesses or organisations matching this brief for The Honey Palace Africa Ltd (${location}):
${prompt}

For each real business you find via web search, list: business name, website URL, public Ghana phone/WhatsApp number if listed, public contact email if listed, area/city in Ghana, and why they would buy raw honey or beekeeping training. Do NOT invent phone numbers or emails that are not publicly listed.`,
        config: {
          tools: [{ googleSearch: {} }],
          temperature: 0.2,
          abortSignal: AbortSignal.timeout(25_000),
        },
      });

      groundedNotes = searchRes.text || "";
      const meta = (searchRes as unknown as {
        candidates?: Array<{
          groundingMetadata?: {
            groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
          };
        }>;
      }).candidates?.[0]?.groundingMetadata;

      for (const chunk of meta?.groundingChunks || []) {
        const uri = chunk.web?.uri ? isSafePublicUrl(chunk.web.uri) : null;
        if (uri && !groundingSources.some((g) => g.url === uri)) {
          groundingSources.push({
            title: sanitizeSingleLine(chunk.web?.title || uri, 140),
            url: uri,
          });
        }
      }
    } catch (err) {
      logger.warn("lead_engine.grounded_search_failed", {
        reason: err instanceof Error ? err.message.slice(0, 120) : "search_error",
      });
    }

    // Sub-step A2: Optionally scrape up to 5 grounded business websites to extract verified Ghanaian phones/emails
    let extraScraped: ScrapedPageResult[] = [];
    if (input.scrapeDiscoveredUrls !== false && groundingSources.length > 0) {
      const candidateUrls = groundingSources
        .map((g) => g.url)
        .filter((u) => !cleanUrls.includes(u))
        .slice(0, 5);
      if (candidateUrls.length > 0) {
        extraScraped = await Promise.all(candidateUrls.map((u) => scrapePublicUrl(u, fetchImpl)));
      }
    }

    const allScraped = [...successfulPages, ...extraScraped.filter((p) => p.ok)];
    const allBlocked = [
      ...blockedUrls,
      ...extraScraped.filter((p) => !p.ok).map((p) => `${p.url} (${p.skippedReason || "failed"})`),
    ];

    // Sub-step A3: Structure & score all grounded + scraped evidence into strict JSON
    try {
      const scrapedContext = allScraped.map((p) => ({
        url: p.url,
        title: p.title,
        description: p.description,
        phones_found: p.phones,
        emails_found: p.emails,
        whatsapp_links: p.whatsappLinks,
        snippet: p.textSnippet.slice(0, 1200),
      }));

      const extractPrompt = `Prompt brief: ${prompt}
Target track hint: ${track}
Target location: ${location}
Max leads: ${maxResults}

--- SCRAPED PUBLIC PAGES ---
${JSON.stringify(scrapedContext, null, 2)}

--- WEB SEARCH FINDINGS ---
${groundedNotes.slice(0, 8000)}

Extract up to ${maxResults} real, deduplicated leads strictly from the evidence above.
CRITICAL RULES:
- NEVER fabricate or guess a phone number or email address. Leave phone or email null if not present in the evidence above.
- Format Ghanaian phone numbers as 233XXXXXXXXX when present.
- Score each lead 0-100 based on fit for The Honey Palace Africa Ltd (${BRAND_KNOWLEDGE.slice(0, 500)}).
- Never invent prices, certifications, or discounts outside verified facts (valid promos: ${PROMO_CODES.join(", ")}).
- Return strict JSON: { "leads": [ { "company", "name", "role_or_title", "phone", "email", "website", "source_url", "location", "track", "score", "temperature", "est_value_ghs", "interest", "fit_reason", "recommended_offer" } ] }`;

      const structRes = await ai.models.generateContent({
        model,
        contents: extractPrompt,
        config: {
          responseMimeType: "application/json",
          temperature: 0.1,
          abortSignal: AbortSignal.timeout(20_000),
        },
      });

      const parsed = parseJsonWithRepair(structRes.text || "");
      const validated = ExtractedLeadsEnvelopeSchema.parse(parsed);

      const scrapedUrlSet = new Set(allScraped.map((p) => p.url));
      const normalised: DiscoveredLead[] = validated.leads.slice(0, maxResults).map((l, idx) => {
        const sUrl = l.source_url || l.website || null;
        const fromScrape = Boolean(sUrl && scrapedUrlSet.has(sUrl));
        const score = Math.round(Number(l.score ?? 65));
        const temperature = l.temperature || (score >= 75 ? "hot" : score >= 45 ? "warm" : "cold");
        return {
          id: `ai-${idx + 1}-${Date.now()}`,
          name: l.name || null,
          company: l.company,
          role_or_title: l.role_or_title || null,
          phone: l.phone || null,
          email: l.email || null,
          website: l.website || null,
          source_url: sUrl,
          location: l.location || location,
          track: l.track || track,
          score,
          temperature,
          est_value_ghs: Number(l.est_value_ghs ?? 1500),
          interest: l.interest || "",
          fit_reason: l.fit_reason || "",
          recommended_offer: l.recommended_offer || "",
          confidence: fromScrape ? "verified_scrape" : "web_grounded",
        };
      });

      const deduped = dedupeDiscoveredLeads(normalised);
      const mode: DiscoveryMode =
        allScraped.length > 0 && groundingSources.length > 0
          ? "hybrid"
          : allScraped.length > 0
            ? "url_scrape"
            : "live_grounded";

      return {
        mode,
        prompt,
        track,
        location,
        urlsAttempted: cleanUrls.length + extraScraped.length,
        urlsScraped: allScraped.length,
        blockedUrls: allBlocked,
        groundingSources,
        leads: deduped,
        notice:
          deduped.length > 0
            ? `Found ${deduped.length} lead(s) via ${mode === "hybrid" ? "live Google Search grounding + public website scraping" : mode === "url_scrape" ? "direct public URL scraping" : "live Google Search grounding"}.`
            : "Search completed, but no publicly listed matching businesses with extractable details were returned. Try broadening the location or adding directory URLs.",
      };
    } catch (err) {
      logger.warn("lead_engine.structure_failed", {
        reason: err instanceof Error ? err.message.slice(0, 120) : "extract_error",
      });
    }
  }

  // Case B: Direct URL scrape succeeded without Gemini key
  if (successfulPages.length > 0) {
    const leads = dedupeDiscoveredLeads(buildLeadsFromScrapedPages(successfulPages, track, location));
    return {
      mode: "url_scrape",
      prompt,
      track,
      location,
      urlsAttempted: cleanUrls.length,
      urlsScraped: successfulPages.length,
      blockedUrls,
      groundingSources: successfulPages.map((p) => ({ title: p.title || p.url, url: p.url })),
      leads,
      notice: `Scraped ${successfulPages.length} public page(s) directly and extracted ${leads.length} lead(s). Add GEMINI_API_KEY in .env.local for live AI web discovery and deep scoring.`,
    };
  }

  // Case C: Local Demo / Preview mode (GEMINI_API_KEY unset and no live URLs scraped)
  const demoLeads = dedupeDiscoveredLeads(buildDemoDiscoveredLeads(prompt, track, location, maxResults));
  return {
    mode: "demo_simulated",
    prompt,
    track,
    location,
    urlsAttempted: cleanUrls.length,
    urlsScraped: 0,
    blockedUrls,
    groundingSources: [],
    leads: demoLeads,
    notice:
      "Preview mode: showing realistic Ghana demo prospects matching your prompt (synthetic 23320000XXXX numbers). Add GEMINI_API_KEY to .env.local or paste live public business URLs to run live web discovery and scraping.",
  };
}
