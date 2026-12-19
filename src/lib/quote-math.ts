/**
 * Pesewa-exact integer arithmetic for Pro-Forma quotes.
 * Pure TypeScript (no Node-only imports) so client and server share the exact same calculations.
 */

import {
  formatGhsPesewas,
  formatPesewas,
  getCatalogueItem,
  type DeliveryMethod,
} from "./catalogue";

export type DiscountType = "none" | "percent" | "fixed";

export type QuoteLineInput = {
  sku: string;
  quantity: number;
  usePromoPrice?: boolean;
};

export type QuoteCalculationInput = {
  items: QuoteLineInput[];
  discountType?: DiscountType;
  /** Percentage (0-100, up to 2 decimal places) when discountType === "percent", or GHS amount when "fixed". */
  discountValue?: number | string;
  discountReason?: string | null;
  deliveryMethod?: DeliveryMethod;
  /** Delivery fee in GHS (e.g. "35.50" or 35.5); forced to 0 for pickup. */
  deliveryFeeGhs?: number | string;
};

export type CalculatedQuoteLine = {
  sku: string;
  name: string;
  quantity: number;
  unitPricePesewas: number;
  unitPriceGhs: number;
  usedPromoPrice: boolean;
  lineTotalPesewas: number;
  lineTotalGhs: number;
};

export type CalculatedQuote = {
  items: CalculatedQuoteLine[];
  subtotalPesewas: number;
  discountType: DiscountType;
  discountValue: number;
  discountPesewas: number;
  discountReason: string | null;
  netSubtotalPesewas: number;
  deliveryMethod: DeliveryMethod;
  deliveryFeePesewas: number;
  totalPesewas: number;
  subtotalGhs: number;
  discountGhs: number;
  deliveryFeeGhs: number;
  totalGhs: number;
};

/**
 * Parses a GHS amount (string or number) into exact integer pesewas without binary float errors.
 * Examples: "19.99" -> 1999, "265.5" -> 26550, 121.5 -> 12150, "0.1" -> 10.
 */
export function ghsToPesewas(value: number | string | null | undefined): number {
  if (value === null || value === undefined || value === "") return 0;
  const raw = typeof value === "number" ? (Number.isFinite(value) ? value.toFixed(4) : "") : String(value).trim();
  if (!raw) return 0;

  const cleaned = raw.replace(/,/g, "");
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
    throw new Error(`Invalid GHS amount: "${String(value).slice(0, 30)}"`);
  }
  if (cleaned.startsWith("-")) {
    throw new Error("GHS amount cannot be negative.");
  }

  const [wholePart, fracPart = ""] = cleaned.split(".");
  const whole = Number.parseInt(wholePart, 10);
  if (!Number.isSafeInteger(whole) || whole > 10_000_000) {
    throw new Error("GHS amount exceeds supported range.");
  }

  // Pad to 3 decimal digits to perform exact half-up rounding to the nearest pesewa
  const padded = fracPart.padEnd(3, "0");
  const firstTwo = Number.parseInt(padded.slice(0, 2), 10);
  const thirdDigit = Number.parseInt(padded.slice(2, 3), 10);
  const roundedFrac = firstTwo + (thirdDigit >= 5 ? 1 : 0);
  return whole * 100 + roundedFrac;
}

/** Converts integer pesewas to a 2-decimal JS number for JSON payloads. */
export function pesewasToGhsNumber(pesewas: number): number {
  const safe = Math.trunc(pesewas);
  return Number((safe / 100).toFixed(2));
}

/**
 * Parses a percentage value (0..100, up to 2 decimal places) into integer basis points (0..10000).
 * Example: 10% -> 1000 bps, 12.5% -> 1250 bps, 15% -> 1500 bps.
 */
export function percentToBasisPoints(value: number | string | null | undefined): number {
  if (value === null || value === undefined || value === "") return 0;
  const bps = ghsToPesewas(value); // exact * 100 integer scaling
  if (bps < 0 || bps > 10_000) {
    throw new Error("Discount percentage must be between 0% and 100%.");
  }
  return bps;
}

/**
 * Half-up integer division for percentage discounts:
 * discountPesewas = round_half_up((subtotalPesewas * basisPoints) / 10000).
 */
export function calculatePercentDiscountPesewas(subtotalPesewas: number, basisPoints: number): number {
  if (subtotalPesewas <= 0 || basisPoints <= 0) return 0;
  const numerator = BigInt(subtotalPesewas) * BigInt(basisPoints);
  const quotient = (numerator + 5000n) / 10_000n;
  const result = Number(quotient);
  return Math.min(subtotalPesewas, Math.max(0, result));
}

/**
 * Calculates pesewa-exact line totals, subtotal, discount, delivery fee, and grand total.
 * Enforces catalogue prices, positive integer quantities, and mandatory discount reason when discount > 0.
 */
export function calculateQuoteTotals(input: QuoteCalculationInput): CalculatedQuote {
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new Error("Add at least one item from the price catalogue.");
  }

  const lines: CalculatedQuoteLine[] = [];
  let subtotalPesewas = 0;

  for (const rawLine of input.items) {
    const item = getCatalogueItem(rawLine.sku);
    if (!item) {
      throw new Error(`Unknown catalogue SKU: ${String(rawLine.sku).slice(0, 60)}`);
    }
    const qty = Number(rawLine.quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > 10_000) {
      throw new Error(`Quantity for ${item.name} must be a whole number between 1 and 10,000.`);
    }

    const usedPromoPrice = Boolean(rawLine.usePromoPrice && item.promoPricePesewas !== undefined);
    const unitPricePesewas = usedPromoPrice && item.promoPricePesewas !== undefined
      ? item.promoPricePesewas
      : item.unitPricePesewas;

    const lineTotalPesewas = unitPricePesewas * qty;
    subtotalPesewas += lineTotalPesewas;

    lines.push({
      sku: item.sku,
      name: item.name,
      quantity: qty,
      unitPricePesewas,
      unitPriceGhs: pesewasToGhsNumber(unitPricePesewas),
      usedPromoPrice,
      lineTotalPesewas,
      lineTotalGhs: pesewasToGhsNumber(lineTotalPesewas),
    });
  }

  const discountType: DiscountType = input.discountType || "none";
  let discountPesewas = 0;
  let normalizedDiscountValue = 0;

  if (discountType === "percent") {
    const bps = percentToBasisPoints(input.discountValue);
    normalizedDiscountValue = pesewasToGhsNumber(bps);
    discountPesewas = calculatePercentDiscountPesewas(subtotalPesewas, bps);
  } else if (discountType === "fixed") {
    const fixedPesewas = ghsToPesewas(input.discountValue);
    if (fixedPesewas > subtotalPesewas) {
      throw new Error("Discount cannot exceed the item subtotal.");
    }
    normalizedDiscountValue = pesewasToGhsNumber(fixedPesewas);
    discountPesewas = fixedPesewas;
  }

  const trimmedReason = (input.discountReason || "").trim().slice(0, 300) || null;
  if (discountPesewas > 0 && !trimmedReason) {
    throw new Error("A discount reason is required whenever a discount is applied.");
  }

  const deliveryMethod: DeliveryMethod = input.deliveryMethod || "accra";
  const deliveryFeePesewas =
    deliveryMethod === "pickup" ? 0 : ghsToPesewas(input.deliveryFeeGhs);

  const netSubtotalPesewas = subtotalPesewas - discountPesewas;
  const totalPesewas = netSubtotalPesewas + deliveryFeePesewas;

  return {
    items: lines,
    subtotalPesewas,
    discountType,
    discountValue: normalizedDiscountValue,
    discountPesewas,
    discountReason: discountPesewas > 0 ? trimmedReason : null,
    netSubtotalPesewas,
    deliveryMethod,
    deliveryFeePesewas,
    totalPesewas,
    subtotalGhs: pesewasToGhsNumber(subtotalPesewas),
    discountGhs: pesewasToGhsNumber(discountPesewas),
    deliveryFeeGhs: pesewasToGhsNumber(deliveryFeePesewas),
    totalGhs: pesewasToGhsNumber(totalPesewas),
  };
}

export { formatGhsPesewas, formatPesewas };
