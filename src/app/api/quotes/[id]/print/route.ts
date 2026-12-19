import { NextResponse } from "next/server";
import { z } from "zod";
import { requireStaff } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import {
  pesewasToGhsNumber,
  renderPrintableQuoteHtml,
  type CalculatedQuote,
  type CalculatedQuoteLine,
  type DiscountType,
} from "@/lib/quotes";
import type { DeliveryMethod } from "@/lib/catalogue";

export const dynamic = "force-dynamic";

const UuidSchema = z.string().uuid();

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const staff = await requireStaff();
  if (!staff) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  if (!UuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: "Invalid quote id" }, { status: 400 });
  }

  const sb = supabaseAdmin();
  const { data: quote } = await sb.from("quotes").select("*").eq("id", id).maybeSingle();
  if (!quote) {
    return NextResponse.json({ error: "Quote not found" }, { status: 404 });
  }

  const { data: lead } = await sb
    .from("leads")
    .select("name,company,phone,email,location")
    .eq("id", quote.lead_id)
    .maybeSingle();

  const items = Array.isArray(quote.items) ? (quote.items as CalculatedQuoteLine[]) : [];
  const subtotalPesewas = Number(quote.subtotal_pesewas || 0);
  const discountPesewas = Number(quote.discount_pesewas || 0);
  const deliveryFeePesewas = Number(quote.delivery_fee_pesewas || 0);
  const totalPesewas = Number(quote.total_pesewas || 0);

  const calculated: CalculatedQuote = {
    items,
    subtotalPesewas,
    discountType: (quote.discount_type || "none") as DiscountType,
    discountValue: Number(quote.discount_value || 0),
    discountPesewas,
    discountReason: quote.discount_reason ? String(quote.discount_reason) : null,
    netSubtotalPesewas: Math.max(0, subtotalPesewas - discountPesewas),
    deliveryMethod: (quote.delivery_method || "accra") as DeliveryMethod,
    deliveryFeePesewas,
    totalPesewas,
    subtotalGhs: pesewasToGhsNumber(subtotalPesewas),
    discountGhs: pesewasToGhsNumber(discountPesewas),
    deliveryFeeGhs: pesewasToGhsNumber(deliveryFeePesewas),
    totalGhs: pesewasToGhsNumber(totalPesewas),
  };

  const html = renderPrintableQuoteHtml({
    quoteNumber: String(quote.quote_number),
    erpQuoteId: quote.erp_quote_id ? String(quote.erp_quote_id) : null,
    paystackUrl: quote.paystack_url ? String(quote.paystack_url) : null,
    issuedAt: String(quote.created_at),
    validUntil: String(quote.valid_until || quote.created_at),
    lead: {
      name: lead?.name ?? null,
      company: lead?.company ?? null,
      phone: lead?.phone ?? null,
      email: lead?.email ?? null,
      location: lead?.location ?? null,
    },
    calculated,
    deliveryAddress: quote.delivery_address ? String(quote.delivery_address) : null,
    coverNote: quote.cover_note ? String(quote.cover_note) : null,
  });

  return new NextResponse(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
