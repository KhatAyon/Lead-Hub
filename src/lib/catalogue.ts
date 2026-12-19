/**
 * Single typed price catalogue for The Honey Palace Africa Ltd.
 * Imported by BOTH `src/lib/knowledge.ts` (for Gemini prompts) and `src/lib/quotes.ts` /
 * the Pro-Forma quote UI so prices can never drift.
 *
 * All monetary amounts are stored as exact integer pesewas (1 GHS = 100 pesewas).
 */

export type CatalogueCategory = "retail" | "bulk" | "bundle";

export type CatalogueItem = {
  readonly sku: string;
  readonly name: string;
  readonly knowledgeLabel: string;
  readonly category: CatalogueCategory;
  readonly unitPricePesewas: number;
  readonly promoPricePesewas?: number;
  readonly note?: string;
};

export const CATALOGUE: readonly CatalogueItem[] = [
  {
    sku: "honey-250ml",
    name: "250ml Raw Honey",
    knowledgeLabel: "250ml",
    category: "retail",
    unitPricePesewas: 2500,
  },
  {
    sku: "honey-500ml",
    name: "500ml Raw Honey",
    knowledgeLabel: "500ml",
    category: "retail",
    unitPricePesewas: 4500,
  },
  {
    sku: "honey-380ml-hex",
    name: "380ml Hexagonal Jar",
    knowledgeLabel: "380ml hexagonal jar",
    category: "retail",
    unitPricePesewas: 6500,
  },
  {
    sku: "honey-500ml-glass",
    name: "Premium 500ml Glass Jar",
    knowledgeLabel: "premium 500ml glass jar",
    category: "retail",
    unitPricePesewas: 7000,
  },
  {
    sku: "honey-1l",
    name: "1L Raw Honey (Bestseller)",
    knowledgeLabel: "1L",
    category: "retail",
    unitPricePesewas: 8000,
    note: "bestseller",
  },
  {
    sku: "honey-sachet-box",
    name: "Honey Sachet Box",
    knowledgeLabel: "Honey Sachet Box",
    category: "retail",
    unitPricePesewas: 22500,
  },
  {
    sku: "honey-2-5l",
    name: "2.5L Gallon Raw Honey",
    knowledgeLabel: "2.5L gallon",
    category: "bulk",
    unitPricePesewas: 17000,
  },
  {
    sku: "honey-4-5l",
    name: "4.5L Gallon Raw Honey",
    knowledgeLabel: "4.5L gallon",
    category: "bulk",
    unitPricePesewas: 30000,
  },
  {
    sku: "honey-25l",
    name: "25L Jerrycan Raw Honey",
    knowledgeLabel: "25L jerrycan",
    category: "bulk",
    unitPricePesewas: 150000,
    promoPricePesewas: 138000,
  },
  {
    sku: "bundle-artisanal-duo",
    name: "Artisanal Duo Bundle",
    knowledgeLabel: "Artisanal Duo",
    category: "bundle",
    unitPricePesewas: 12150,
  },
  {
    sku: "bundle-family-value",
    name: "Family Value Pack",
    knowledgeLabel: "Family Value Pack",
    category: "bundle",
    unitPricePesewas: 26550,
  },
  {
    sku: "bundle-mega-family",
    name: "Mega Family Bundle",
    knowledgeLabel: "Mega Family Bundle",
    category: "bundle",
    unitPricePesewas: 53550,
  },
  {
    sku: "bundle-ultimate-reserve",
    name: "Ultimate Honey Reserve",
    knowledgeLabel: "Ultimate Honey Reserve",
    category: "bundle",
    unitPricePesewas: 65700,
  },
] as const;

export const CATALOGUE_BY_SKU: ReadonlyMap<string, CatalogueItem> = new Map(
  CATALOGUE.map((item) => [item.sku, item])
);

export function getCatalogueItem(sku: string): CatalogueItem | undefined {
  return CATALOGUE_BY_SKU.get(sku);
}

export type DeliveryMethod = "pickup" | "accra" | "nationwide" | "export";

export const DELIVERY_METHODS: readonly {
  readonly value: DeliveryMethod;
  readonly label: string;
  readonly eta: string;
}[] = [
  { value: "pickup", label: "Pickup — GreenField Estate, Amrahia", eta: "By appointment" },
  { value: "accra", label: "Greater Accra Delivery", eta: "Same-day / 24h" },
  { value: "nationwide", label: "Nationwide Delivery (16 regions)", eta: "1-3 days" },
  { value: "export", label: "Worldwide Export", eta: "Custom logistics" },
] as const;

/** Formats integer pesewas into exact GHS text without float rounding drift. */
export function formatPesewas(pesewas: number, opts?: { trimWholeDecimals?: boolean }): string {
  const safe = Math.trunc(Number.isFinite(pesewas) ? pesewas : 0);
  const negative = safe < 0;
  const abs = Math.abs(safe);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const formatted =
    opts?.trimWholeDecimals && frac === 0
      ? wholeStr
      : `${wholeStr}.${String(frac).padStart(2, "0")}`;
  return negative ? `-${formatted}` : formatted;
}

export function formatGhsPesewas(pesewas: number): string {
  return `GHS ${formatPesewas(pesewas)}`;
}

/**
 * Generates the verified price lines injected into `BRAND_KNOWLEDGE` directly from `CATALOGUE`.
 */
export function formatKnowledgePriceLines(): { retailLine: string; bundleLine: string } {
  const retailParts = CATALOGUE.filter((i) => i.category === "retail" || i.category === "bulk").map((i) => {
    const price = formatPesewas(i.unitPricePesewas, { trimWholeDecimals: true });
    const suffix = i.promoPricePesewas
      ? ` (promo ${formatPesewas(i.promoPricePesewas, { trimWholeDecimals: true })})`
      : i.note
        ? ` (${i.note})`
        : "";
    return `${i.knowledgeLabel} ${price}${suffix}`;
  });

  const bundleParts = CATALOGUE.filter((i) => i.category === "bundle").map((i) => {
    return `${i.knowledgeLabel} ${formatPesewas(i.unitPricePesewas)}`;
  });

  return {
    retailLine: `Retail prices (GHS): ${retailParts.join(" · ")}.`,
    bundleLine: `Bundles: ${bundleParts.join(" · ")} (10% off promo).`,
  };
}
