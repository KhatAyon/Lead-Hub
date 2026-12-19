import { createHmac, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "./supabase/admin";
import { DELIVERY_METHODS, formatGhsPesewas, formatPesewas, type DeliveryMethod } from "./catalogue";
import {
  calculateQuoteTotals,
  pesewasToGhsNumber,
  type CalculatedQuote,
  type QuoteCalculationInput,
} from "./quote-math";
import { sanitizeHttpUrl, sanitizeSingleLine, sanitizeText } from "./sanitize";
import { logger } from "./logger";
import { extractPromoCodes, linkPromoCodesToLead } from "./attribution";

export * from "./quote-math";

export type ErpQuoteWebhookPayload = {
  quote_number: string;
  currency: "GHS";
  issued_at: string;
  valid_until: string;
  lead: {
    id: string;
    name: string | null;
    company: string | null;
    phone: string | null;
    email: string | null;
    location: string | null;
    track: string;
  };
  items: Array<{
    sku: string;
    name: string;
    quantity: number;
    unit_price_pesewas: number;
    unit_price_ghs: number;
    used_promo_price: boolean;
    line_total_pesewas: number;
    line_total_ghs: number;
  }>;
  subtotal_pesewas: number;
  subtotal_ghs: number;
  discount_type: string;
  discount_value: number;
  discount_pesewas: number;
  discount_ghs: number;
  discount_reason: string | null;
  delivery_method: DeliveryMethod;
  delivery_address: string | null;
  delivery_fee_pesewas: number;
  delivery_fee_ghs: number;
  total_pesewas: number;
  total_ghs: number;
  cover_note: string | null;
  created_by: string | null;
};

export type CreateProFormaResult = {
  id: string;
  quoteNumber: string;
  erpQuoteId: string | null;
  paystackUrl: string | null;
  mode: "erp_webhook" | "html_fallback";
  calculated: CalculatedQuote;
  coverNote: string | null;
  validUntil: string;
  printableHtml: string;
};

export function isErpWebhookConfigured(): boolean {
  return Boolean(process.env.ERP_QUOTE_WEBHOOK_URL?.trim());
}

export function generateQuoteNumber(now: Date = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  const suffix = randomBytes(2).toString("hex").toUpperCase();
  return `HP-PF-${y}${m}${d}-${suffix}`;
}

export function signErpWebhookBody(rawBody: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody, "utf8").digest("hex")}`;
}

function escapeHtml(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function deliveryLabel(method: string): string {
  const found = DELIVERY_METHODS.find((m) => m.value === method);
  return found ? `${found.label} (${found.eta})` : method;
}

/**
 * Produces a self-contained, PDF-ready printable HTML pro-forma invoice.
 * Used as fallback when ERP_QUOTE_WEBHOOK_URL is not configured (and always available for printing).
 */
export function renderPrintableQuoteHtml(params: {
  quoteNumber: string;
  erpQuoteId?: string | null;
  paystackUrl?: string | null;
  issuedAt: string;
  validUntil: string;
  lead: {
    name?: string | null;
    company?: string | null;
    phone?: string | null;
    email?: string | null;
    location?: string | null;
  };
  calculated: CalculatedQuote;
  deliveryAddress?: string | null;
  coverNote?: string | null;
}): string {
  const { quoteNumber, erpQuoteId, paystackUrl, issuedAt, validUntil, lead, calculated, deliveryAddress, coverNote } =
    params;

  const fmtDate = (iso: string) => {
    const d = new Date(iso);
    return Number.isFinite(d.getTime())
      ? d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" })
      : iso;
  };

  const rowsHtml = calculated.items
    .map(
      (item, idx) => `
      <tr>
        <td class="num">${idx + 1}</td>
        <td>
          <div class="item-name">${escapeHtml(item.name)}</div>
          <div class="item-sku">${escapeHtml(item.sku)}${item.usedPromoPrice ? " · Promo rate" : ""}</div>
        </td>
        <td class="num">${item.quantity}</td>
        <td class="num">GHS ${escapeHtml(formatPesewas(item.unitPricePesewas))}</td>
        <td class="num strong">GHS ${escapeHtml(formatPesewas(item.lineTotalPesewas))}</td>
      </tr>`
    )
    .join("");

  const safePaystack = sanitizeHttpUrl(paystackUrl);
  const discountLine =
    calculated.discountPesewas > 0
      ? `<tr>
          <td colspan="4" class="summary-label">
            Discount${calculated.discountType === "percent" ? ` (${calculated.discountValue}%)` : ""}${
              calculated.discountReason ? ` — ${escapeHtml(calculated.discountReason)}` : ""
            }
          </td>
          <td class="num">-GHS ${escapeHtml(formatPesewas(calculated.discountPesewas))}</td>
        </tr>`
      : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Pro-Forma Invoice ${escapeHtml(quoteNumber)} — The Honey Palace Africa Ltd</title>
  <style>
    :root { --ink: #111111; --muted: #52525b; --border: #e4e4e7; --bg: #fafafa; --accent: #3d240c; --gold: #c98a1a; }
    * { box-sizing: border-box; }
    body { font-family: "Poppins", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: var(--ink); background: #f4f4f5; margin: 0; padding: 24px; line-height: 1.5; }
    .toolbar { max-width: 820px; margin: 0 auto 14px; display: flex; justify-content: space-between; align-items: center; gap: 10px; }
    .btn { background: #000; color: #fff; border: 0; border-radius: 8px; padding: 10px 16px; font-size: 13px; font-weight: 600; cursor: pointer; text-decoration: none; display: inline-block; }
    .btn.secondary { background: #fff; color: #111; border: 1px solid #d4d4d8; }
    .sheet { max-width: 820px; margin: 0 auto; background: #fff; border: 1px solid var(--border); border-radius: 14px; padding: 36px 40px; }
    .head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid var(--ink); padding-bottom: 20px; gap: 20px; }
    .brand { font-size: 20px; font-weight: 800; letter-spacing: -0.02em; color: var(--accent); }
    .tagline { font-size: 12px; color: var(--muted); margin-top: 2px; }
    .certs { font-size: 11px; color: var(--muted); margin-top: 8px; }
    .doc-title { text-align: right; }
    .doc-title h1 { margin: 0; font-size: 22px; letter-spacing: 0.04em; text-transform: uppercase; }
    .meta { margin-top: 6px; font-size: 12.5px; color: var(--muted); }
    .meta strong { color: var(--ink); }
    .parties { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin: 22px 0; }
    .box { background: var(--bg); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; font-size: 13px; }
    .box h2 { margin: 0 0 6px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); }
    .cover { margin: 18px 0; padding: 14px 16px; border-left: 3px solid var(--gold); background: #fffbeb; font-size: 13.5px; white-space: pre-wrap; }
    table { width: 100%; border-collapse: collapse; margin-top: 16px; font-size: 13px; }
    th { text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); border-bottom: 1.5px solid var(--ink); padding: 10px 8px; }
    td { padding: 11px 8px; border-bottom: 1px solid var(--border); vertical-align: top; }
    .num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .strong { font-weight: 700; }
    .item-name { font-weight: 600; }
    .item-sku { font-size: 11px; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .summary-label { text-align: right; color: var(--muted); font-weight: 500; }
    .grand-row td { border-top: 2px solid var(--ink); border-bottom: 0; font-size: 15px; font-weight: 800; padding-top: 14px; }
    .foot { margin-top: 28px; padding-top: 16px; border-top: 1px solid var(--border); font-size: 12px; color: var(--muted); display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }
    .pay-link { display: inline-block; margin-top: 6px; word-break: break-all; color: var(--ink); font-weight: 600; }
    @media print {
      body { background: #fff; padding: 0; }
      .toolbar { display: none !important; }
      .sheet { border: 0; border-radius: 0; padding: 0; max-width: none; }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <span style="font-size: 13px; color: #52525b;">Printable Pro-Forma · ${escapeHtml(quoteNumber)}</span>
    <div>
      ${safePaystack ? `<a class="btn secondary" href="${escapeHtml(safePaystack)}" target="_blank" rel="noopener noreferrer">Open Paystack Payment Link</a>` : ""}
      <button class="btn" onclick="window.print()">Print / Save as PDF</button>
    </div>
  </div>
  <main class="sheet">
    <header class="head">
      <div>
        <div class="brand">THE HONEY PALACE AFRICA LTD</div>
        <div class="tagline">The Home Of Quality Honey · Redefining African Honey</div>
        <div class="certs">
          GreenField Estate, Amrahia, Accra, Ghana<br/>
          WhatsApp / Orders: +233 50 260 6270 · purchases@thehoneypalaceafrica.com<br/>
          Ghana FDA Licensed &amp; Certified · GSA Certified · 100% Halal Certified
        </div>
      </div>
      <div class="doc-title">
        <h1>Pro-Forma Invoice</h1>
        <div class="meta">
          <div>Quote No: <strong>${escapeHtml(quoteNumber)}</strong></div>
          ${erpQuoteId ? `<div>ERP Ref: <strong>${escapeHtml(erpQuoteId)}</strong></div>` : ""}
          <div>Issued: <strong>${escapeHtml(fmtDate(issuedAt))}</strong></div>
          <div>Valid Until: <strong>${escapeHtml(fmtDate(validUntil))}</strong></div>
        </div>
      </div>
    </header>

    <section class="parties">
      <div class="box">
        <h2>Prepared For</h2>
        <div class="strong">${escapeHtml(lead.name || "Valued Customer")}</div>
        ${lead.company ? `<div>${escapeHtml(lead.company)}</div>` : ""}
        ${lead.phone ? `<div>Phone / WhatsApp: ${escapeHtml(lead.phone)}</div>` : ""}
        ${lead.email ? `<div>Email: ${escapeHtml(lead.email)}</div>` : ""}
        ${lead.location ? `<div>Location: ${escapeHtml(lead.location)}</div>` : ""}
      </div>
      <div class="box">
        <h2>Delivery &amp; Fulfilment</h2>
        <div class="strong">${escapeHtml(deliveryLabel(calculated.deliveryMethod))}</div>
        ${deliveryAddress ? `<div style="margin-top: 4px;">${escapeHtml(deliveryAddress)}</div>` : ""}
        <div style="margin-top: 6px; color: #52525b;">Currency: Ghanaian Cedi (GHS)</div>
      </div>
    </section>

    ${coverNote ? `<section class="cover">${escapeHtml(coverNote)}</section>` : ""}

    <table>
      <thead>
        <tr>
          <th class="num" style="width: 36px;">#</th>
          <th>Item Description</th>
          <th class="num" style="width: 72px;">Qty</th>
          <th class="num" style="width: 130px;">Unit Price</th>
          <th class="num" style="width: 140px;">Line Total</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
        <tr>
          <td colspan="4" class="summary-label">Subtotal</td>
          <td class="num">GHS ${escapeHtml(formatPesewas(calculated.subtotalPesewas))}</td>
        </tr>
        ${discountLine}
        <tr>
          <td colspan="4" class="summary-label">Delivery (${escapeHtml(calculated.deliveryMethod)})</td>
          <td class="num">GHS ${escapeHtml(formatPesewas(calculated.deliveryFeePesewas))}</td>
        </tr>
        <tr class="grand-row">
          <td colspan="4" class="summary-label" style="color: #111;">Total Payable</td>
          <td class="num">GHS ${escapeHtml(formatPesewas(calculated.totalPesewas))}</td>
        </tr>
      </tbody>
    </table>

    <footer class="foot">
      <div>
        <div class="strong" style="color: #111; margin-bottom: 4px;">Payment Options</div>
        Paystack (MTN MoMo, Telecel Cash, Visa, Mastercard), Bank Transfer, or Mobile Money.<br/>
        Official Commercial Tax Invoice issued upon confirmation.
        ${safePaystack ? `<div><a class="pay-link" href="${escapeHtml(safePaystack)}">Pay online: ${escapeHtml(safePaystack)}</a></div>` : ""}
      </div>
      <div>
        <div class="strong" style="color: #111; margin-bottom: 4px;">Quality Guarantee</div>
        100% pure, raw, cold-extracted Ghanaian honey (&lt;18% moisture, unpasteurised).<br/>
        Natural crystallisation is a sign of authentic raw honey; warm gently below 40&deg;C to reliquefy.
      </div>
    </footer>
  </main>
</body>
</html>`;
}

/**
 * Creates a pro-forma quote for a lead in stage "quoted":
 * - Validates and calculates exact pesewa totals from `src/lib/catalogue.ts`
 * - Pushes structured quote to ERP_QUOTE_WEBHOOK_URL (signed with ERP_QUOTE_WEBHOOK_SECRET) when configured
 * - Falls back to generating a printable PDF-ready HTML quote when the ERP webhook is not configured
 * - Stores quote record in `quotes`, saves returned quote ID & Paystack link on `leads`, and logs to `lead_activities`
 */
export async function createAndSendProForma(params: {
  leadId: string;
  quoteInput: QuoteCalculationInput;
  deliveryAddress?: string | null;
  coverNote?: string | null;
  validDays?: number;
  author?: string | null;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
  now?: Date;
  webhookUrlOverride?: string | null;
  webhookSecretOverride?: string | null;
}): Promise<CreateProFormaResult> {
  const sb = params.sb || supabaseAdmin();
  const now = params.now || new Date();
  const nowIso = now.toISOString();
  const validDays = Math.min(90, Math.max(1, Math.trunc(params.validDays || 14)));
  const validUntil = new Date(now.getTime() + validDays * 86400_000).toISOString();

  const { data: lead, error: leadErr } = await sb
    .from("leads")
    .select("id,name,company,phone,email,location,track,stage,opted_out")
    .eq("id", params.leadId)
    .maybeSingle();

  if (leadErr || !lead) {
    throw new Error("Lead not found.");
  }
  if (lead.stage !== "quoted") {
    throw new Error(`Pro-forma quotes can only be created when a lead is in stage "quoted" (current stage: ${lead.stage}).`);
  }

  const calculated = calculateQuoteTotals(params.quoteInput);
  const deliveryAddress = sanitizeSingleLine(params.deliveryAddress, 300) || sanitizeSingleLine(lead.location, 300) || null;
  const coverNote = sanitizeText(params.coverNote, 2500) || null;
  const quoteNumber = generateQuoteNumber(now);

  const webhookUrl =
    params.webhookUrlOverride !== undefined
      ? params.webhookUrlOverride?.trim() || ""
      : (process.env.ERP_QUOTE_WEBHOOK_URL || "").trim();
  const webhookSecret =
    params.webhookSecretOverride !== undefined
      ? params.webhookSecretOverride?.trim() || ""
      : (process.env.ERP_QUOTE_WEBHOOK_SECRET || "").trim();

  let mode: "erp_webhook" | "html_fallback" = "html_fallback";
  let erpQuoteId: string | null = null;
  let paystackUrl: string | null = null;

  if (webhookUrl) {
    const safeWebhookUrl = sanitizeHttpUrl(webhookUrl);
    if (!safeWebhookUrl) {
      throw new Error("ERP_QUOTE_WEBHOOK_URL must be a valid http(s) URL.");
    }

    const payload: ErpQuoteWebhookPayload = {
      quote_number: quoteNumber,
      currency: "GHS",
      issued_at: nowIso,
      valid_until: validUntil,
      lead: {
        id: String(lead.id),
        name: sanitizeSingleLine(lead.name, 200) || null,
        company: sanitizeSingleLine(lead.company, 200) || null,
        phone: sanitizeSingleLine(lead.phone, 40) || null,
        email: sanitizeSingleLine(lead.email, 200) || null,
        location: sanitizeSingleLine(lead.location, 200) || null,
        track: sanitizeSingleLine(lead.track, 40) || "unknown",
      },
      items: calculated.items.map((item) => ({
        sku: item.sku,
        name: item.name,
        quantity: item.quantity,
        unit_price_pesewas: item.unitPricePesewas,
        unit_price_ghs: item.unitPriceGhs,
        used_promo_price: item.usedPromoPrice,
        line_total_pesewas: item.lineTotalPesewas,
        line_total_ghs: item.lineTotalGhs,
      })),
      subtotal_pesewas: calculated.subtotalPesewas,
      subtotal_ghs: calculated.subtotalGhs,
      discount_type: calculated.discountType,
      discount_value: calculated.discountValue,
      discount_pesewas: calculated.discountPesewas,
      discount_ghs: calculated.discountGhs,
      discount_reason: calculated.discountReason,
      delivery_method: calculated.deliveryMethod,
      delivery_address: deliveryAddress,
      delivery_fee_pesewas: calculated.deliveryFeePesewas,
      delivery_fee_ghs: calculated.deliveryFeeGhs,
      total_pesewas: calculated.totalPesewas,
      total_ghs: calculated.totalGhs,
      cover_note: coverNote,
      created_by: params.author || null,
    };

    const rawBody = JSON.stringify(payload);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (webhookSecret) {
      headers["X-Webhook-Secret"] = webhookSecret;
      headers["X-HoneyPalace-Signature"] = signErpWebhookBody(rawBody, webhookSecret);
    }

    const doFetch = params.fetchImpl || fetch;
    const res = await doFetch(safeWebhookUrl, {
      method: "POST",
      headers,
      body: rawBody,
      signal: AbortSignal.timeout(12_000),
    });

    let body: Record<string, unknown> = {};
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }

    if (!res.ok) {
      const errMsg = sanitizeSingleLine(String(body.error || body.message || `ERP webhook HTTP ${res.status}`), 300);
      logger.error("quote.erp_webhook_failed", new Error(errMsg), { lead_id: params.leadId, status: res.status });
      throw new Error(`Inventory ERP quote push failed: ${errMsg}`);
    }

    const rawErpId = body.quote_id ?? body.quoteId ?? body.id;
    const rawPaystack = body.paystack_url ?? body.paystackUrl ?? body.payment_url ?? body.paymentLink;
    erpQuoteId = rawErpId ? sanitizeSingleLine(String(rawErpId), 120) : quoteNumber;
    paystackUrl = rawPaystack ? sanitizeHttpUrl(String(rawPaystack)) : null;
    mode = "erp_webhook";
  }

  const { data: quoteRow, error: insertErr } = await sb
    .from("quotes")
    .insert({
      lead_id: lead.id,
      quote_number: quoteNumber,
      erp_quote_id: erpQuoteId,
      paystack_url: paystackUrl,
      mode,
      status: "issued",
      currency: "GHS",
      items: calculated.items,
      subtotal_pesewas: calculated.subtotalPesewas,
      discount_type: calculated.discountType,
      discount_value: calculated.discountValue,
      discount_pesewas: calculated.discountPesewas,
      discount_reason: calculated.discountReason,
      delivery_method: calculated.deliveryMethod,
      delivery_address: deliveryAddress,
      delivery_fee_pesewas: calculated.deliveryFeePesewas,
      total_pesewas: calculated.totalPesewas,
      cover_note: coverNote,
      valid_until: validUntil,
      created_by: params.author || null,
    })
    .select("id")
    .single();

  if (insertErr || !quoteRow) {
    throw new Error("Failed to save pro-forma quote.");
  }

  const storedQuoteId = erpQuoteId || quoteNumber;
  await sb
    .from("leads")
    .update({
      latest_quote_id: storedQuoteId,
      latest_quote_paystack_url: paystackUrl,
      latest_quote_total_pesewas: calculated.totalPesewas,
      latest_quote_at: nowIso,
      est_value_ghs: pesewasToGhsNumber(calculated.totalPesewas),
    })
    .eq("id", lead.id);

  // Link any verified promo code (WELCOME10, PURE10, EXPO15) mentioned in discount reason or cover note
  const quotePromos = extractPromoCodes(calculated.discountReason, coverNote);
  if (quotePromos.length > 0) {
    await linkPromoCodesToLead({
      leadId: String(lead.id),
      codes: quotePromos,
      context: "quote",
      referenceId: storedQuoteId,
      orderValueGhs: calculated.totalGhs,
      meta: {
        quote_record_id: quoteRow.id,
        discount_pesewas: calculated.discountPesewas,
        mode,
      },
      sb,
    }).catch(() => {});
  }

  const itemsSummary = calculated.items.map((i) => `${i.quantity}x ${i.name}`).join(", ");
  const timelineBody = [
    `Pro-forma ${storedQuoteId} created (${mode === "erp_webhook" ? "pushed to Inventory ERP" : "printable HTML fallback"})`,
    `Items: ${itemsSummary}`,
    `Total: ${formatGhsPesewas(calculated.totalPesewas)}${
      calculated.discountPesewas > 0
        ? ` (incl. ${formatGhsPesewas(calculated.discountPesewas)} discount: ${calculated.discountReason})`
        : ""
    }${calculated.deliveryFeePesewas > 0 ? ` + ${formatGhsPesewas(calculated.deliveryFeePesewas)} delivery` : ""}`,
    paystackUrl ? `Paystack: ${paystackUrl}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  await sb.from("lead_activities").insert({
    lead_id: lead.id,
    kind: "proforma_quote",
    body: timelineBody.slice(0, 1500),
    meta: {
      quote_record_id: quoteRow.id,
      quote_number: quoteNumber,
      erp_quote_id: erpQuoteId,
      paystack_url: paystackUrl,
      mode,
      subtotal_pesewas: calculated.subtotalPesewas,
      discount_pesewas: calculated.discountPesewas,
      delivery_fee_pesewas: calculated.deliveryFeePesewas,
      total_pesewas: calculated.totalPesewas,
      item_count: calculated.items.length,
    },
    author: params.author || null,
  });

  logger.info("quote.proforma_created", {
    lead_id: lead.id,
    quote_record_id: quoteRow.id,
    quote_number: quoteNumber,
    mode,
    total_pesewas: calculated.totalPesewas,
    has_paystack: Boolean(paystackUrl),
  });

  const printableHtml = renderPrintableQuoteHtml({
    quoteNumber,
    erpQuoteId,
    paystackUrl,
    issuedAt: nowIso,
    validUntil,
    lead: {
      name: lead.name,
      company: lead.company,
      phone: lead.phone,
      email: lead.email,
      location: lead.location,
    },
    calculated,
    deliveryAddress,
    coverNote,
  });

  return {
    id: String(quoteRow.id),
    quoteNumber,
    erpQuoteId,
    paystackUrl,
    mode,
    calculated,
    coverNote,
    validUntil,
    printableHtml,
  };
}
