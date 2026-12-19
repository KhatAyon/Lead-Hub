import { notFound } from "next/navigation";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { formatPesewas } from "@/lib/catalogue";
import { sanitizeSingleLine } from "@/lib/sanitize";
import ProposalSignClient from "@/components/ProposalSignClient";

export const dynamic = "force-dynamic";

export default async function PublicProposalPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const sb = supabaseAdmin();
  const { data: quote } = await sb.from("quotes").select("*").eq("esign_token", token).maybeSingle();
  if (!quote) notFound();

  return (
    <main style={{ minHeight: "100vh", background: "#ffffff", color: "#09090b", fontFamily: "var(--font-sans)", padding: "32px 16px" }}>
      <div style={{ maxWidth: 680, margin: "0 auto" }}>
        <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", marginBottom: 8 }}>
          THE HONEY PALACE AFRICA LTD · PROPOSAL &amp; E-SIGNATURE
        </div>
        <h1 style={{ fontSize: 28, margin: "0 0 8px" }}>Pro-Forma Quote {sanitizeSingleLine(quote.quote_number, 60)}</h1>
        <p style={{ color: "#3f3f46", margin: "0 0 18px" }}>
          Total Payable: <strong>{formatPesewas(Number(quote.total_pesewas || 0))}</strong> · Payment status:{" "}
          <strong>{sanitizeSingleLine(quote.paystack_status || "unpaid", 30)}</strong>
        </p>

        <ProposalSignClient
          token={token}
          alreadySigned={quote.esign_status === "signed"}
          signedBy={quote.esign_signer_name ? sanitizeSingleLine(quote.esign_signer_name, 120) : null}
          paystackUrl={quote.paystack_url ? sanitizeSingleLine(quote.paystack_url, 400) : null}
        />
      </div>
    </main>
  );
}
