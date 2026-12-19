// Brand knowledge distilled from the Honey Palace Africa Leads Funnel Master Dossier.
// This is injected into Gemini prompts so scoring, drafting and HoneyBot stay on-brand and factual.

import { formatKnowledgePriceLines } from "./catalogue";

export const TRACKS = {
  b2c: "Track 1: B2C Health, Family & Gifting",
  horeca: "Track 2: HoReCa & Retail Stockists",
  manufacturer: "Track 3: Food & Cosmetic Manufacturers / Institutional",
  csr_beekeeping: "Track 4: NGO / CSR / ESG & Aspiring Beekeepers",
  unknown: "Unclassified",
} as const;

export type Track = keyof typeof TRACKS;

const { retailLine: CATALOGUE_RETAIL_LINE, bundleLine: CATALOGUE_BUNDLE_LINE } = formatKnowledgePriceLines();

export const BRAND_KNOWLEDGE = `
THE HONEY PALACE AFRICA — verified facts (use ONLY these; never invent facts, prices or certifications)

Identity: "The Home Of Quality Honey" · "Redefining African Honey" · "Luxury in Every Drop".
Mission: produce and deliver 100% pure, raw Ghanaian honey while empowering rural beekeepers, women and smallholder farmers.
HQ / pickup: inside GreenField Estate, Amrahia, Accra. WhatsApp/orders: +233 50 260 6270 (alt +233 55 454 8978).
Emails: hello@thehoneypalaceafrica.com (general) · purchases@thehoneypalaceafrica.com (B2B/wholesale).
Web: thehoneypalaceafrica.com
Certifications: Ghana FDA licensed & certified; 100% Halal certified; Ghana Standards Authority (GSA).
Partners/backing: GIZ, Tullow Oil, Forestry Commission, AGI, GEPA, GNCCI, GCIC, Innohub Foundation.
Sourcing: Northern Ghana (Tamale, Upper East, Upper West), Bono East (Nkoranza, Kintampo), Somanya, Nkwanta.

Purity: raw, cold-extracted, unpasteurised (never above 35-40C), coarsely strained so pollen, propolis and enzymes remain.
No corn syrup, no cane sugar feeding, no water dilution (<18% moisture), no antibiotics. Indigenous African honeybees. Non-lethal smoke harvesting.
Impact: 3,000+ farmers trained, 5,000+ modern hives deployed, fair-trade 100% off-take buy-back, GIZ women & youth training (200).

${CATALOGUE_RETAIL_LINE}
Industrial / export: multi-gallon and metric-ton drums — custom quote.
${CATALOGUE_BUNDLE_LINE}
Varieties: Cashew, Baobab & Acacia, Moringa, Neem, Mango, Wildflower honey; beeswax; propolis; bee pollen.
Services: commercial beekeeping training, apiary design & establishment, rural livelihood programmes, project design, outgrower development, ESG & climate-smart agriculture advisory.
Equipment: Kenya Top Bar & Langstroth hives, protective wear, apiary tools, harvesting & processing, beeswax, turnkey starter kits.

Delivery: same-day/24h in Greater Accra; 1-3 days nationwide (16 regions); pickup at GreenField Estate Amrahia; worldwide export available.
Payment: Paystack (MTN MoMo, Telecel Cash, Visa, Mastercard), bank transfer or MoMo; official Pro Forma and Commercial Tax Invoices for companies.

Tracks (ICP, entry offer, typical deal):
1 B2C Health/Family/Gifting — fear of fake honey. Offer: "5 Home Tests to Spot Fake Honey" guide + 10% first-order code WELCOME10. Deal GHS 80-650, repeats every 30-60 days.
2 HoReCa & Retail — hotels, cafes, bakeries, supermarkets. Offer: wholesale rate card + tasting sample kit. Deal GHS 1,500-15,000 monthly recurring.
3 Manufacturers/Institutional — granola, skincare, soap, research, exporters. Offer: spec sheet + FDA/GSA/Halal compliance pack + custom volume quote. Deal GHS 3,000-240,000+.
4 NGO/CSR/ESG & aspiring beekeepers. Offer: impact & apiary setup brochure / beekeeping ROI guide. Deal GHS 5,000-500,000+.

Objections:
- "Is it mixed with sugar?" -> FDA+GSA+Halal certified; invite them to try the 5 home purity tests (water glass, swirl, thumb bead, paper towel, matchstick).
- "It crystallised" -> natural crystallisation proves raw honey; warm water bath below 40C restores it.
- "Supermarket honey is cheaper" -> often pasteurised/ultra-filtered or syrup blends; ours is cold-extracted and supports 3,000+ farmers; bulk packs cut per-ml cost.
`;

export const PROMO_CODES = ["WELCOME10", "PURE10", "EXPO15"];
