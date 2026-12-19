"use client";

import { useState } from "react";

export default function ProposalSignClient({
  token,
  alreadySigned,
  signedBy,
  paystackUrl,
}: {
  token: string;
  alreadySigned: boolean;
  signedBy: string | null;
  paystackUrl: string | null;
}) {
  const [signed, setSigned] = useState(alreadySigned);
  const [signerName, setSignerName] = useState(signedBy || "");
  const [signerEmail, setSignerEmail] = useState("");
  const [payUrl, setPayUrl] = useState(paystackUrl);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  const handleSign = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setPending(true);
    try {
      const res = await fetch(`/api/public/proposal/${encodeURIComponent(token)}/sign`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ signer_name: signerName, signer_email: signerEmail || undefined }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; paystackUrl?: string | null };
      if (!res.ok || !json.ok) {
        setError(json.error || "Signature failed.");
        return;
      }
      setSigned(true);
      if (json.paystackUrl) setPayUrl(json.paystackUrl);
    } catch {
      setError("Network error. Please retry.");
    } finally {
      setPending(false);
    }
  };

  if (signed) {
    return (
      <div style={{ border: "1.5px solid #09090b", borderRadius: 12, padding: 20 }}>
        <div style={{ fontSize: 12, fontWeight: 700, textTransform: "uppercase" }}>Proposal E-Signed</div>
        <h2 style={{ margin: "6px 0 8px" }}>Signed by {signerName || signedBy}</h2>
        <p style={{ color: "#3f3f46" }}>
          Your signature is recorded. Complete payment securely via Paystack or Mobile Money (MTN / Telecel / AT) below:
        </p>
        {payUrl ? (
          <a
            href={payUrl}
            target="_blank"
            rel="noopener noreferrer"
            style={{ display: "inline-block", background: "#09090b", color: "#ffffff", padding: "11px 18px", borderRadius: 8, textDecoration: "none", fontWeight: 700 }}
          >
            Pay via Paystack / Mobile Money →
          </a>
        ) : (
          <div style={{ fontSize: 13, color: "#52525b" }}>Our wholesale desk will share your Paystack/Mobile Money checkout link shortly.</div>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={handleSign} style={{ border: "1px solid #d4d4d8", borderRadius: 12, padding: 20 }}>
      {error && <div style={{ marginBottom: 10, color: "#991b1b", fontWeight: 600 }}>{error}</div>}
      <div style={{ display: "grid", gap: 12 }}>
        <div>
          <label style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Authorised Signer Full Name</label>
          <input required value={signerName} onChange={(e) => setSignerName(e.target.value)} placeholder="Type your full legal name to sign" style={{ width: "100%", padding: 10, borderRadius: 8, border: "1px solid #d4d4d8" }} />
        </div>
        <div>
          <label style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Work Email (for signed copy)</label>
          <input type="email" value={signerEmail} onChange={(e) => setSignerEmail(e.target.value)} placeholder="procurement@company.com" style={{ width: "100%", padding: 10, borderRadius: 8, border: "1px solid #d4d4d8" }} />
        </div>
        <button type="submit" disabled={pending} style={{ padding: "12px 18px", background: "#09090b", color: "#ffffff", border: "none", borderRadius: 8, fontWeight: 700, cursor: "pointer" }}>
          {pending ? "Signing…" : "Sign & Accept Proposal"}
        </button>
      </div>
    </form>
  );
}
