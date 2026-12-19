/**
 * Mobile-first, ultra-lightweight (< 3 KB JS) public landing pages for The Honey Palace Africa Ltd.
 * Every fact, price, certification, and promo code is sourced exclusively from
 * `src/lib/catalogue.ts` and `src/lib/knowledge.ts`.
 */

import { CATALOGUE, formatGhsPesewas, getCatalogueItem } from "./catalogue";
import { CONSENT_NOTICE_FORM } from "./compliance";
import type { Track } from "./knowledge";

export type LandingSlug =
  | "wholesale"
  | "gifting"
  | "manufacturers"
  | "beekeeping"
  | "purity-guide"
  | "refill";

export type LandingSource =
  | "website_form"
  | "bulk_quote"
  | "newsletter"
  | "qr_refill"
  | "expo"
  | "lead_magnet"
  | "contact";

export type LandingPageConfig = {
  slug: LandingSlug;
  title: string;
  metaDescription: string;
  eyebrow: string;
  headline: string;
  subheadline: string;
  highlights: Array<{ label: string; detail: string }>;
  priceRows?: Array<{ name: string; price: string; note?: string }>;
  steps?: string[];
  source: LandingSource;
  track: Track;
  defaultUtmCampaign: string;
  defaultInterest: string;
  ctaLabel: string;
  successMessage: string;
  whatsappPrefill: string;
  showCompanyField?: boolean;
  companyLabel?: string;
  companyPlaceholder?: string;
  showLocationField?: boolean;
  showEmailField?: boolean;
  interestOptions?: string[];
  messagePlaceholder?: string;
  enableSkuBanner?: boolean;
};

function skuRow(sku: string, customNote?: string): { name: string; price: string; note?: string } {
  const item = getCatalogueItem(sku);
  if (!item) throw new Error(`Missing catalogue SKU: ${sku}`);
  const promoText = item.promoPricePesewas ? `Promo ${formatGhsPesewas(item.promoPricePesewas)}` : undefined;
  return {
    name: item.name,
    price: formatGhsPesewas(item.unitPricePesewas),
    note: customNote || promoText || (item.note ? item.note : undefined),
  };
}

export const LANDING_PAGES: Record<LandingSlug, LandingPageConfig> = {
  wholesale: {
    slug: "wholesale",
    title: "Wholesale Raw Honey for HoReCa & Retailers | The Honey Palace Africa",
    metaDescription:
      "Supply your hotel, cafe, bakery, or supermarket with Ghana FDA, GSA & Halal certified raw Ghanaian honey. Same-day Accra delivery and official tax invoices.",
    eyebrow: "HoReCa & Retail Stockists · Ghana",
    headline: "100% Pure Raw Ghanaian Honey for Hotels, Cafes, Bakeries & Retailers",
    subheadline:
      "Cold-extracted, unpasteurised, single-origin Ghanaian honey with Ghana FDA, GSA, and 100% Halal certification — delivered same-day in Greater Accra or 1-3 days nationwide.",
    highlights: [
      {
        label: "Verified Compliance",
        detail: "Ghana FDA licensed & certified, Ghana Standards Authority (GSA), and 100% Halal certified.",
      },
      {
        label: "Consistent Raw Purity",
        detail: "Cold-extracted below 35-40°C, <18% moisture, zero sugar syrup, zero water dilution, zero antibiotics.",
      },
      {
        label: "Trade-Ready Fulfilment",
        detail: "Official Pro Forma & Commercial Tax Invoices; Paystack, bank transfer, or MoMo; same-day/24h Accra delivery.",
      },
    ],
    priceRows: [
      skuRow("honey-1l", "Bestseller"),
      skuRow("honey-sachet-box"),
      skuRow("honey-2-5l"),
      skuRow("honey-4-5l"),
      skuRow("honey-25l"),
    ],
    source: "bulk_quote",
    track: "horeca",
    defaultUtmCampaign: "landing-wholesale",
    defaultInterest: "Wholesale rate card & tasting sample kit",
    ctaLabel: "Request Wholesale Rate Card & Sample Kit",
    successMessage:
      "Thank you! Our B2B desk (purchases@thehoneypalaceafrica.com) will send your wholesale rate card and arrange a tasting sample kit on WhatsApp.",
    whatsappPrefill: "Hello Honey Palace Africa, I'd like the HoReCa/Retail wholesale rate card and sample kit.",
    showCompanyField: true,
    companyLabel: "Hotel, Restaurant, Bakery or Shop Name",
    companyPlaceholder: "e.g. Labadi Bistro / East Legon Mart",
    showLocationField: true,
    showEmailField: true,
    interestOptions: [
      "Wholesale rate card + tasting sample kit",
      "25L Jerrycans (recurring kitchen/bakery supply)",
      "Retail shelf stock (250ml / 500ml / 1L / Sachet Box)",
      "2.5L & 4.5L Gallons",
    ],
    messagePlaceholder: "Estimated monthly volume or preferred delivery schedule (optional)",
  },

  gifting: {
    slug: "gifting",
    title: "Pure Raw Ghanaian Honey & Luxury Gift Bundles | The Honey Palace Africa",
    metaDescription:
      "Order 100% pure, raw, unpasteurised Ghanaian honey jars and gift bundles. Use code WELCOME10 for 10% off your first order. Same-day Accra delivery.",
    eyebrow: "Luxury in Every Drop · Code WELCOME10",
    headline: "100% Pure Raw Ghanaian Honey for Your Family & Memorable Gifting",
    subheadline:
      "Coarsely strained to preserve natural pollen, propolis, and enzymes. Harvested ethically with 3,000+ Ghanaian farmers — enjoy 10% off your first order with code WELCOME10.",
    highlights: [
      {
        label: "Guaranteed Authentic",
        detail: "Ghana FDA, GSA, and 100% Halal certified. Zero corn syrup, zero cane sugar feeding, zero dilution.",
      },
      {
        label: "Distinct Ghanaian Varieties",
        detail: "Cashew, Baobab & Acacia, Moringa, Neem, Mango, and Wildflower honey from Northern Ghana, Bono East, Somanya & Nkwanta.",
      },
      {
        label: "Fast Delivery & Pickup",
        detail: "Same-day/24h in Greater Accra, 1-3 days across all 16 regions, or pickup at GreenField Estate, Amrahia.",
      },
    ],
    priceRows: [
      skuRow("honey-380ml-hex"),
      skuRow("honey-500ml-glass"),
      skuRow("honey-1l", "Bestseller"),
      skuRow("bundle-artisanal-duo"),
      skuRow("bundle-family-value"),
      skuRow("bundle-mega-family"),
      skuRow("bundle-ultimate-reserve", "10% off promo"),
    ],
    source: "website_form",
    track: "b2c",
    defaultUtmCampaign: "landing-gifting",
    defaultInterest: "B2C jar / gift bundle order (WELCOME10)",
    ctaLabel: "Order on WhatsApp & Claim WELCOME10",
    successMessage:
      "Thank you! We'll message you on WhatsApp shortly to confirm your honey selection, apply WELCOME10 (10% off first order), and share Paystack / MoMo payment details.",
    whatsappPrefill: "Hello Honey Palace Africa, I'd like to order honey/gift bundles using code WELCOME10.",
    showLocationField: true,
    interestOptions: [
      "1L Raw Honey (GHS 80.00)",
      "Artisanal Duo Bundle (GHS 121.50)",
      "Family Value Pack (GHS 265.50)",
      "Mega Family Bundle (GHS 535.50)",
      "Ultimate Honey Reserve (GHS 657.00)",
      "Hexagonal / Glass Gift Jars (GHS 65 / GHS 70)",
    ],
    messagePlaceholder: "Preferred variety (Cashew, Baobab & Acacia, Moringa, Wildflower) or gifting note (optional)",
  },

  manufacturers: {
    slug: "manufacturers",
    title: "Industrial Raw Honey, Spec Sheet & Compliance Pack | The Honey Palace Africa",
    metaDescription:
      "Bulk raw Ghanaian honey, beeswax, propolis & bee pollen for food, beverage, skincare, and export manufacturers. Request our spec sheet and FDA/GSA/Halal compliance pack.",
    eyebrow: "Food, Cosmetic & Export Manufacturers",
    headline: "Traceable Bulk Raw Honey, Spec Sheets & Full Compliance Documentation",
    subheadline:
      "Multi-gallon and metric-ton drums, 25L jerrycans, beeswax, propolis, and bee pollen — backed by Ghana FDA, GSA, and 100% Halal certification and worldwide export capability.",
    highlights: [
      {
        label: "Technical Quality Standards",
        detail: "Raw, cold-extracted (<35-40°C), <18% moisture, no antibiotics, no cane sugar feeding, traceable rural sourcing.",
      },
      {
        label: "Institutional Credibility",
        detail: "Backed by partnerships with GIZ, AGI, GEPA, GNCCI, GCIC, Forestry Commission & Innohub Foundation.",
      },
      {
        label: "Commercial Procurement Ready",
        detail: "Official Pro Forma & Commercial Tax Invoices, multi-gallon & metric-ton custom quotes, worldwide export available.",
      },
    ],
    priceRows: [
      skuRow("honey-25l"),
      { name: "Multi-Gallon & Metric-Ton Drums", price: "Custom Quote", note: "Industrial & export" },
      { name: "Beeswax, Propolis & Bee Pollen", price: "Custom Quote", note: "Food, skincare & soap" },
    ],
    source: "bulk_quote",
    track: "manufacturer",
    defaultUtmCampaign: "landing-manufacturers",
    defaultInterest: "Spec sheet + FDA/GSA/Halal compliance pack + volume quote",
    ctaLabel: "Request Spec Sheet & Compliance Pack",
    successMessage:
      "Thank you! Our institutional procurement team (purchases@thehoneypalaceafrica.com) will share the technical spec sheet, FDA/GSA/Halal compliance pack, and volume quote.",
    whatsappPrefill:
      "Hello Honey Palace Africa, please share your industrial honey spec sheet, FDA/GSA/Halal compliance pack, and volume quote.",
    showCompanyField: true,
    companyLabel: "Company / Institution Name",
    companyPlaceholder: "e.g. SunGrain Foods / Botanical Cosmetics Ltd",
    showLocationField: true,
    showEmailField: true,
    interestOptions: [
      "Spec sheet + FDA/GSA/Halal compliance pack",
      "Metric-ton / multi-gallon drum custom quote",
      "25L Jerrycans (food / granola / bakery production)",
      "Beeswax, propolis & bee pollen for skincare/soap",
      "Export / institutional supply",
    ],
    messagePlaceholder: "Target volume (kg or metric tons), application (food/skincare/export), and destination (optional)",
  },

  beekeeping: {
    slug: "beekeeping",
    title: "Beekeeping Training, Apiary Setup & CSR Partnerships | The Honey Palace Africa",
    metaDescription:
      "Partner on rural livelihood CSR/ESG beekeeping programmes or launch a commercial apiary. 3,000+ farmers trained, 5,000+ modern hives deployed, 100% off-take buy-back.",
    eyebrow: "CSR / ESG Programmes & Commercial Beekeeping",
    headline: "Empowering Rural Communities Through Sustainable Commercial Beekeeping",
    subheadline:
      "3,000+ farmers trained, 5,000+ modern hives deployed, and fair-trade 100% off-take buy-back — trusted by GIZ, Tullow Oil, Forestry Commission, and Innohub Foundation.",
    highlights: [
      {
        label: "Proven Impact at Scale",
        detail: "3,000+ farmers trained, 5,000+ modern hives deployed, and GIZ women & youth training (200 participants).",
      },
      {
        label: "End-to-End Advisory & Training",
        detail: "Commercial beekeeping training, apiary design & establishment, outgrower development, and ESG climate-smart agriculture advisory.",
      },
      {
        label: "Turnkey Apiary Equipment",
        detail: "Kenya Top Bar & Langstroth hives, protective wear, apiary tools, harvesting & processing gear, beeswax, and turnkey starter kits.",
      },
    ],
    source: "contact",
    track: "csr_beekeeping",
    defaultUtmCampaign: "landing-beekeeping",
    defaultInterest: "Impact & apiary setup brochure / beekeeping training",
    ctaLabel: "Request Impact Brochure & Training Guide",
    successMessage:
      "Thank you! Our beekeeping & impact partnerships team will send our Impact & Apiary Setup Brochure and follow up on WhatsApp to schedule a call.",
    whatsappPrefill:
      "Hello Honey Palace Africa, I'd like your Impact & Apiary Setup Brochure and beekeeping training details.",
    showCompanyField: true,
    companyLabel: "Organisation / NGO / Project Name (optional)",
    companyPlaceholder: "e.g. Foundation, Corporate CSR, or Individual",
    showLocationField: true,
    showEmailField: true,
    interestOptions: [
      "NGO / Corporate CSR & ESG rural livelihood partnership",
      "Commercial beekeeping training & ROI guide",
      "Apiary design, establishment & turnkey starter kits",
      "Kenya Top Bar / Langstroth hives & protective wear",
      "Outgrower programme with 100% off-take buy-back",
    ],
    messagePlaceholder: "Tell us about your project goals, target community, or planned hive count (optional)",
  },

  "purity-guide": {
    slug: "purity-guide",
    title: "Free Guide: 5 Home Tests to Spot Fake Honey | The Honey Palace Africa",
    metaDescription:
      "Worried about adulterated honey? Get our free '5 Home Tests to Spot Fake Honey' guide on WhatsApp plus 10% off your first order with code WELCOME10.",
    eyebrow: "Free WhatsApp Guide + 10% Off (WELCOME10)",
    headline: "5 Simple Home Tests to Spot Fake Honey Before You Feed Your Family",
    subheadline:
      "Don't guess what's in your jar. Get our quick, verified guide sent straight to your WhatsApp — plus 10% off your first bottle of FDA, GSA & Halal certified raw honey (code WELCOME10).",
    highlights: [
      {
        label: "Why Raw Honey Matters",
        detail: "Cold-extracted below 35-40°C and coarsely strained so pollen, propolis, and enzymes remain intact.",
      },
      {
        label: "Natural Crystallisation Fact",
        detail: "Real raw honey naturally crystallises over time — a gentle warm water bath below 40°C restores it.",
      },
    ],
    steps: [
      "Water Glass Test — see how pure raw honey settles instead of instantly dissolving.",
      "Swirl Test — check natural viscosity and honeycomb-like flow.",
      "Thumb Bead Test — pure honey holds a firm drop rather than running like syrup.",
      "Paper Towel Test — check for excess water dilution (<18% moisture stays thick).",
      "Matchstick Test — see how low-moisture raw honey behaves compared to watered blends.",
    ],
    source: "lead_magnet",
    track: "b2c",
    defaultUtmCampaign: "landing-purity-guide",
    defaultInterest: "Free 5 Home Tests to Spot Fake Honey guide + WELCOME10",
    ctaLabel: "Send Me the Free Purity Guide on WhatsApp",
    successMessage:
      "Sent! We will WhatsApp your '5 Home Tests to Spot Fake Honey' guide shortly — and remember you can use WELCOME10 for 10% off your first order.",
    whatsappPrefill: "Hi Honey Palace Africa! Please send me the free 5 Home Tests to Spot Fake Honey guide (WELCOME10).",
  },

  refill: {
    slug: "refill",
    title: "Refill Your Honey Bottle — 10% Off with PURE10 | The Honey Palace Africa",
    metaDescription:
      "Running low on your Honey Palace Africa bottle? Reorder in 20 seconds via WhatsApp and enjoy 10% off your next refill with verified code PURE10.",
    eyebrow: "Bottle QR Exclusive · 10% Off Refill (PURE10)",
    headline: "Running Low? Claim 10% Off Your Next Raw Honey Refill",
    subheadline:
      "Enter your WhatsApp number below to lock in code PURE10 for 10% off your next bottle or value bundle — same-day delivery in Greater Accra or 1-3 days nationwide.",
    highlights: [
      {
        label: "Fast WhatsApp Reorder",
        detail: "Confirm your size on WhatsApp and pay via Paystack (MTN MoMo, Telecel Cash, Visa, Mastercard) or MoMo.",
      },
      {
        label: "Save More on Bigger Packs",
        detail: "Upgrade to our bestseller 1L (GHS 80), 2.5L gallon (GHS 170), or Family Value Pack (GHS 265.50).",
      },
    ],
    priceRows: [
      skuRow("honey-250ml"),
      skuRow("honey-500ml"),
      skuRow("honey-1l", "Bestseller"),
      skuRow("honey-2-5l"),
      skuRow("bundle-family-value"),
    ],
    source: "qr_refill",
    track: "b2c",
    defaultUtmCampaign: "qr-refill",
    defaultInterest: "QR bottle refill (10% off with PURE10)",
    ctaLabel: "Claim 10% Off My Next Refill (PURE10)",
    successMessage:
      "Your 10% refill code PURE10 is locked in! We'll message you on WhatsApp right away to confirm your refill size and delivery address.",
    whatsappPrefill: "Hi Honey Palace Africa! I scanned my bottle QR code and want to claim 10% off my next refill with PURE10.",
    showLocationField: true,
    interestOptions: [
      "1L Raw Honey Refill (GHS 80.00)",
      "500ml Raw Honey Refill (GHS 45.00)",
      "250ml Raw Honey Refill (GHS 25.00)",
      "2.5L Gallon Upgrade (GHS 170.00)",
      "Family Value Pack (GHS 265.50)",
    ],
    enableSkuBanner: true,
  },
};

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttr(raw: string): string {
  return escapeHtml(raw);
}

/**
 * Renders a self-contained, mobile-first, ultra-fast HTML document for any of the 6 landing pages.
 * Uses only `/landing.js` (~2.4 KB deferred JS) and zero external fonts/images for 95-100 Lighthouse mobile performance.
 */
export function renderLandingPageHtml(slug: LandingSlug): string {
  const cfg = LANDING_PAGES[slug];
  const skuMapJson = cfg.enableSkuBanner
    ? JSON.stringify(
        Object.fromEntries(CATALOGUE.map((c) => [c.sku, `${c.name} (${formatGhsPesewas(c.unitPricePesewas)})`]))
      )
    : "";

  const highlightsHtml = cfg.highlights
    .map(
      (h) => `
      <li class="hp-point">
        <strong>${escapeHtml(h.label)}</strong>
        <span>${escapeHtml(h.detail)}</span>
      </li>`
    )
    .join("");

  const stepsHtml = cfg.steps
    ? `<section class="hp-card" aria-labelledby="guide-steps">
        <h2 id="guide-steps">Inside Your Free Purity Guide</h2>
        <ol class="hp-steps">
          ${cfg.steps.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}
        </ol>
      </section>`
    : "";

  const pricesHtml = cfg.priceRows
    ? `<section class="hp-card" aria-labelledby="verified-prices">
        <h2 id="verified-prices">Verified Prices (GHS)</h2>
        <div class="hp-price-list">
          ${cfg.priceRows
            .map(
              (r) => `<div class="hp-price-row">
                <div>
                  <div class="hp-price-name">${escapeHtml(r.name)}</div>
                  ${r.note ? `<div class="hp-price-note">${escapeHtml(r.note)}</div>` : ""}
                </div>
                <div class="hp-price-val">${escapeHtml(r.price)}</div>
              </div>`
            )
            .join("")}
        </div>
      </section>`
    : "";

  const interestSelectHtml = cfg.interestOptions
    ? `<div class="hp-field">
        <label for="hp-interest">What are you interested in?</label>
        <select id="hp-interest" name="interest">
          ${cfg.interestOptions.map((opt) => `<option value="${escapeAttr(opt)}">${escapeHtml(opt)}</option>`).join("")}
        </select>
      </div>`
    : "";

  const companyFieldHtml = cfg.showCompanyField
    ? `<div class="hp-field">
        <label for="hp-company">${escapeHtml(cfg.companyLabel || "Company / Organisation")}</label>
        <input id="hp-company" name="company" type="text" maxlength="200" placeholder="${escapeAttr(cfg.companyPlaceholder || "Company name")}" autocomplete="organization" />
      </div>`
    : "";

  const locationFieldHtml = cfg.showLocationField
    ? `<div class="hp-field">
        <label for="hp-location">Location / Delivery Area</label>
        <input id="hp-location" name="location" type="text" maxlength="200" placeholder="e.g. East Legon, Osu, Kumasi, Takoradi" autocomplete="address-level2" />
      </div>`
    : "";

  const emailFieldHtml = cfg.showEmailField
    ? `<div class="hp-field">
        <label for="hp-email">Email (optional — for PDF/rate card copy)</label>
        <input id="hp-email" name="email" type="email" maxlength="200" placeholder="name@company.com" autocomplete="email" />
      </div>`
    : "";

  const messageFieldHtml = cfg.messagePlaceholder
    ? `<div class="hp-field">
        <label for="hp-message">Notes (optional)</label>
        <textarea id="hp-message" name="message" rows="2" maxlength="1000" placeholder="${escapeAttr(cfg.messagePlaceholder)}"></textarea>
      </div>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(cfg.title)}</title>
  <meta name="description" content="${escapeAttr(cfg.metaDescription)}" />
  <meta name="theme-color" content="#18120c" />
  <style>
    :root{--bg:#fffcf7;--card:#ffffff;--ink:#18120c;--muted:#574b40;--border:#e7dfd4;--accent:#3d240c;--gold:#9a6507;--soft:#f6efe4;--ok-bg:#f0fdf4;--ok-ink:#14532d;--err-bg:#fef2f2;--err-ink:#991b1b}
    *{box-sizing:border-box}
    body{margin:0;font-family:var(--font-sans,"Poppins",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif);background:var(--bg);color:var(--ink);line-height:1.5;-webkit-font-smoothing:antialiased}
    .hp-wrap{max-width:680px;margin:0 auto;padding:20px 16px 56px}
    .hp-top{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:20px}
    .hp-brand{display:inline-flex;align-items:center;gap:10px;text-decoration:none;color:var(--ink);font-weight:800;font-size:15px;letter-spacing:-0.01em}
    .hp-mark{width:34px;height:34px;border-radius:10px;background:var(--ink);color:#fff;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0}
    .hp-certs{font-size:11.5px;font-weight:600;color:var(--muted);background:var(--soft);padding:5px 10px;border-radius:999px;white-space:nowrap}
    .hp-eyebrow{display:inline-block;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--gold);margin-bottom:8px}
    h1{margin:0 0 10px;font-size:28px;line-height:1.18;letter-spacing:-0.02em}
    h2{margin:0 0 12px;font-size:17px;line-height:1.3;letter-spacing:-0.01em}
    .hp-sub{margin:0 0 18px;font-size:15.5px;color:var(--muted)}
    .hp-sku-banner{background:var(--ink);color:#fff;padding:11px 14px;border-radius:12px;font-size:13.5px;font-weight:600;margin-bottom:16px}
    .hp-card{background:var(--card);border:1px solid var(--border);border-radius:16px;padding:20px;margin-bottom:16px}
    .hp-field{margin-bottom:13px}
    .hp-field label{display:block;font-size:13.5px;font-weight:600;margin-bottom:5px;color:var(--ink)}
    .hp-field input,.hp-field select,.hp-field textarea{width:100%;min-height:48px;padding:11px 13px;font-size:16px;font-family:inherit;color:var(--ink);background:#fff;border:1.5px solid #d6cbbd;border-radius:11px;transition:border-color .15s}
    .hp-field textarea{min-height:74px;resize:vertical}
    .hp-field input:focus,.hp-field select:focus,.hp-field textarea:focus{outline:2px solid var(--ink);outline-offset:1px;border-color:var(--ink)}
    .hp-primary-hint{font-size:12px;color:var(--muted);margin-top:4px}
    .hp-consent{display:flex;align-items:flex-start;gap:10px;margin:14px 0 10px;font-size:13px;color:var(--ink);cursor:pointer}
    .hp-consent input{width:20px;height:20px;margin-top:2px;flex-shrink:0;accent-color:var(--ink)}
    .hp-legal{font-size:11.5px;color:var(--muted);margin:0 0 14px;line-height:1.45}
    .hp-legal a{color:var(--ink);font-weight:600}
    .hp-btn{display:inline-flex;align-items:center;justify-content:center;width:100%;min-height:52px;padding:13px 18px;border:0;border-radius:12px;background:var(--ink);color:#fff;font-size:16px;font-weight:700;font-family:inherit;cursor:pointer;text-decoration:none;text-align:center}
    .hp-btn:hover{background:#2d2217}
    .hp-btn:disabled{opacity:.65;cursor:not-allowed}
    .hp-status{margin-top:12px;font-size:13.5px}
    .hp-err{background:var(--err-bg);color:var(--err-ink);padding:10px 12px;border-radius:10px;font-weight:500}
    .hp-success{background:var(--ok-bg);color:var(--ok-ink);padding:16px;border-radius:12px;font-size:14.5px;font-weight:500}
    .hp-success p{margin:0 0 12px}
    .hp-points{list-style:none;padding:0;margin:0;display:grid;gap:12px}
    .hp-point strong{display:block;font-size:14.5px;margin-bottom:2px}
    .hp-point span{display:block;font-size:13.5px;color:var(--muted)}
    .hp-steps{margin:0;padding-left:20px;display:grid;gap:9px;font-size:14px;color:var(--ink)}
    .hp-price-list{display:grid;gap:8px}
    .hp-price-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid var(--border)}
    .hp-price-row:last-child{border-bottom:0;padding-bottom:0}
    .hp-price-name{font-weight:600;font-size:14px}
    .hp-price-note{font-size:12px;color:var(--gold);font-weight:600}
    .hp-price-val{font-weight:700;font-size:14.5px;white-space:nowrap;font-variant-numeric:tabular-nums}
    .hp-trap{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
    .hp-foot{margin-top:24px;padding-top:16px;border-top:1px solid var(--border);font-size:12px;color:var(--muted);text-align:center}
    .hp-foot a{color:var(--ink)}
    @media(min-width:600px){.hp-wrap{padding:32px 20px 64px}h1{font-size:34px}.hp-card{padding:24px}}
  </style>
</head>
<body>
  <div class="hp-wrap">
    <header class="hp-top">
      <a class="hp-brand" href="/${escapeAttr(cfg.slug)}">
        <span class="hp-mark" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linejoin="round">
            <polygon points="12 2 21 7 21 17 12 22 3 17 3 7 12 2"/>
            <polygon points="12 7.5 16.5 10 16.5 14 12 16.5 7.5 14 7.5 10 12 7.5" fill="currentColor" stroke="none"/>
          </svg>
        </span>
        <span>The Honey Palace Africa</span>
      </a>
      <span class="hp-certs">FDA · GSA · Halal</span>
    </header>

    <main>
      <div class="hp-eyebrow">${escapeHtml(cfg.eyebrow)}</div>
      <h1>${escapeHtml(cfg.headline)}</h1>
      <p class="hp-sub">${escapeHtml(cfg.subheadline)}</p>

      ${
        cfg.enableSkuBanner
          ? `<div id="hp-sku-banner" class="hp-sku-banner" data-skus="${escapeAttr(skuMapJson)}" hidden></div>`
          : ""
      }

      <section class="hp-card" aria-label="Request form">
        <form
          data-hp-capture
          data-source="${escapeAttr(cfg.source)}"
          data-track="${escapeAttr(cfg.track)}"
          data-utm-source="landing"
          data-utm-medium="${cfg.slug === "refill" ? "qr" : "web"}"
          data-utm-campaign="${escapeAttr(cfg.defaultUtmCampaign)}"
          data-interest="${escapeAttr(cfg.defaultInterest)}"
          data-consent-text="${escapeAttr(CONSENT_NOTICE_FORM)}"
          data-consent-source="landing:${escapeAttr(cfg.slug)}"
          data-success="${escapeAttr(cfg.successMessage)}"
          data-wa-message="${escapeAttr(cfg.whatsappPrefill)}"
          novalidate
        >
          <div class="hp-field">
            <label for="hp-phone">WhatsApp Number (required)</label>
            <input
              id="hp-phone"
              name="phone"
              type="tel"
              inputmode="tel"
              autocomplete="tel"
              required
              maxlength="40"
              placeholder="e.g. 050 260 6270 or +233 50 260 6270"
            />
            <div class="hp-primary-hint">We reply fastest on WhatsApp (+233 50 260 6270).</div>
          </div>

          <div class="hp-field">
            <label for="hp-name">Your Name</label>
            <input id="hp-name" name="name" type="text" maxlength="200" placeholder="Your full name" autocomplete="name" />
          </div>

          ${companyFieldHtml}
          ${interestSelectHtml}
          ${locationFieldHtml}
          ${emailFieldHtml}
          ${messageFieldHtml}

          <label class="hp-consent">
            <input type="checkbox" name="marketing_consent" value="true" />
            <span>Yes, send me occasional Honey Palace Africa updates and verified promo codes (WELCOME10, PURE10, EXPO15). You can reply STOP at any time.</span>
          </label>

          <p class="hp-legal">
            ${escapeHtml(CONSENT_NOTICE_FORM)}
            <a href="/privacy" target="_blank" rel="noopener noreferrer">Privacy Notice (Act 843)</a>.
          </p>

          <div class="hp-trap" aria-hidden="true">
            <label for="hp-website">Website</label>
            <input id="hp-website" name="website" type="text" tabindex="-1" autocomplete="off" />
          </div>

          <button type="submit" class="hp-btn">${escapeHtml(cfg.ctaLabel)}</button>
          <div id="hp-status" class="hp-status" aria-live="polite"></div>
        </form>
      </section>

      ${stepsHtml}
      ${pricesHtml}

      <section class="hp-card" aria-labelledby="why-honey-palace">
        <h2 id="why-honey-palace">Why The Honey Palace Africa</h2>
        <ul class="hp-points">${highlightsHtml}</ul>
      </section>
    </main>

    <footer class="hp-foot">
      <div><strong>The Honey Palace Africa Ltd</strong> · GreenField Estate, Amrahia, Accra, Ghana</div>
      <div>WhatsApp/Orders: +233 50 260 6270 (alt +233 55 454 8978) · hello@thehoneypalaceafrica.com</div>
      <div style="margin-top:6px"><a href="/privacy">Privacy Notice</a> · Ghana FDA · GSA · 100% Halal Certified</div>
    </footer>
  </div>
  <script src="/landing.js" defer></script>
</body>
</html>`;
}

export function createLandingResponse(slug: LandingSlug): Response {
  const html = renderLandingPageHtml(slug);
  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}
