import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/supabase/server";
import { CONSENT_NOTICE_FORM } from "@/lib/compliance";
import { LANDING_PAGES, type LandingSlug } from "@/lib/landing-pages";
import { getAllBottleQrSpecs } from "@/lib/qr";
import { PaginatedTable } from "@/components/PaginatedTable";

export default async function Embed() {
  const admin = await requireStaff("admin");
  if (!admin) redirect("/my-leads");
  const h = await headers();
  const rawHost = (h.get("x-forwarded-host") || h.get("host") || "").trim();
  const host = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHost) ? rawHost : "YOUR-LEADS-APP";
  const rawProto = (h.get("x-forwarded-proto") || "https").trim().toLowerCase();
  const proto = rawProto === "http" ? "http" : "https";
  const base = `${proto}://${host}`;

  const widget = `<script src="${base}/honeybot.js" data-api="${base}" defer></script>`;
  const form = `<form id="hp-lead">
  <input name="name" placeholder="Your name" required>
  <input name="phone" placeholder="WhatsApp number" required>
  <input name="email" type="email" placeholder="Email (optional)">
  <label style="display:block;font-size:12px;margin:8px 0">
    <input type="checkbox" name="marketing_consent" value="true">
    Yes, send me occasional Honey Palace offers &amp; promo codes (optional).
  </label>
  <p style="font-size:11px;color:#555">${CONSENT_NOTICE_FORM} <a href="/privacy" target="_blank">Privacy Notice</a></p>
  <input name="website" style="display:none" tabindex="-1" autocomplete="off"> <!-- spam trap -->
  <button>Get the free Purity Guide + 10% off</button>
</form>
<script>
const CONSENT_TEXT = ${JSON.stringify(CONSENT_NOTICE_FORM)};
document.getElementById('hp-lead').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const f = Object.fromEntries(fd);
  const p = new URLSearchParams(location.search);
  const payload = {
    ...f,
    marketing_consent: fd.get('marketing_consent') === 'true',
    consent_text: CONSENT_TEXT,
    source: 'lead_magnet',
    interest: 'Purity guide',
    utm_source: p.get('utm_source') || undefined,
    utm_medium: p.get('utm_medium') || undefined,
    utm_campaign: p.get('utm_campaign') || undefined
  };
  const res = await fetch('${base}/api/public/capture', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (res.ok) e.target.innerHTML = 'Thank you! We will WhatsApp your guide shortly.';
  else alert('Could not submit right now. Please WhatsApp +233 50 260 6270.');
});
</script>`;

  const privacyTemplate = `# Privacy Notice — The Honey Palace Africa Ltd (/privacy)

Effective Date: [Insert Date]

The Honey Palace Africa Ltd ("we", "us") respects your privacy and processes personal data in compliance with the Ghana Data Protection Act, 2012 (Act 843).

1. Data We Collect
When you submit a form, chat with HoneyBot, or request a quote, we collect your name, phone/WhatsApp number, email address (optional), company/location, enquiry details, and your consent preferences.

2. How We Use Your Data
- Transactional & Enquiry Responses: replying to product, wholesale, delivery, or beekeeping training enquiries.
- Marketing Communications: only sent where you have explicitly opted in (valid promo codes: WELCOME10, PURE10, EXPO15).
- AI Assistance: enquiries may be summarised and routed using Google Gemini to help our sales team respond promptly.

3. Opt-Out & Suppression
Reply STOP or UNSUBSCRIBE at any time via WhatsApp, SMS, email, or HoneyBot. Opted-out contacts are globally suppressed and will not receive further outbound messages.

4. Your Rights Under Act 843
You have the right to request:
- Access / Export of all personal data we hold about you (including chat transcripts and activity logs).
- Correction of inaccurate contact details.
- Permanent Deletion ("Delete my data") of your contact record, activity timeline, and HoneyBot transcripts.

5. Contact Our Data Protection Desk
The Honey Palace Africa Ltd, GreenField Estate, Amrahia, Accra, Ghana.
Email: hello@thehoneypalaceafrica.com · WhatsApp: +233 50 260 6270`;

  const landingList = Object.values(LANDING_PAGES) as Array<(typeof LANDING_PAGES)[LandingSlug]>;
  const qrSpecs = getAllBottleQrSpecs(base);

  return (
    <>
      <h1>Capture &amp; Embed</h1>
      <p className="muted">Public mobile-first landing pages, printable bottle-label QR SVGs, and embed snippets. Every submission records Act 843 consent, dedupes, saves, and AI-scores automatically.</p>

      <div className="card" style={{ marginBottom: 14 }}>
        <h2>Public Landing Pages (&lt; 3 KB JS each)</h2>
        <p className="small muted">Fast, mobile-first conversion pages using verified facts from <code>knowledge.ts</code>, WhatsApp-first capture, consent checkboxes, UTM capture, and track hints.</p>
        <PaginatedTable
          colSpan={5}
          head={
            <tr>
              <th>Route</th>
              <th>Track Hint</th>
              <th>Source</th>
              <th>Default Campaign</th>
              <th>Preview</th>
            </tr>
          }
          rows={landingList.map((p) => (
            <tr key={p.slug}>
              <td className="mono">/{p.slug}</td>
              <td><span className="pill">{p.track}</span></td>
              <td className="small mono">{p.source}</td>
              <td className="small mono">{p.defaultUtmCampaign}</td>
              <td className="cell-actions">
                <a href={`/${p.slug}`} target="_blank" rel="noopener noreferrer" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }}>
                  Open →
                </a>
              </td>
            </tr>
          ))}
        />
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <h2>Printable Bottle-Label QR Codes (SVG)</h2>
        <p className="small muted">Each bottle SKU points to <code>/refill</code> with a distinct <code>utm_campaign</code> and SKU parameter (10% off next refill with <code>PURE10</code>). Regenerate for a custom domain with <code>QR_BASE_URL=... npm run qr:generate</code>.</p>
        <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))", gap: 12, marginTop: 12 }}>
          {qrSpecs.map((qr) => (
            <div key={qr.sku} style={{ border: "1px solid var(--border)", borderRadius: 12, padding: 10, textAlign: "center", background: "#fff" }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={qr.publicPath} alt={`QR code for ${qr.name}`} width={160} height={203} style={{ maxWidth: "100%", height: "auto" }} />
              <div className="small" style={{ fontWeight: 600, marginTop: 6 }}>{qr.name}</div>
              <div className="small mono muted" style={{ fontSize: 10.5, marginBottom: 8 }}>{qr.utmCampaign}</div>
              <a href={qr.publicPath} download={qr.filename} className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }}>
                Download SVG
              </a>
            </div>
          ))}
        </div>
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <h2>1. HoneyBot Chat Widget</h2>
        <p className="small muted">Displays the Act 843 consent notice inside the widget, records consent text on capture, and handles STOP / UNSUBSCRIBE keywords automatically.</p>
        <pre className="draft">{widget}</pre>
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <h2>2. Lead-Magnet / QR Refill Form (with Consent Capture)</h2>
        <p className="small muted">Use on /purity-guide, /wholesale, /refill (QR codes on labels). Add <code>?utm_campaign=bottle-qr</code> to track sources. Records explicit <code>marketing_consent</code> and <code>consent_text</code>.</p>
        <pre className="draft">{form}</pre>
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <h2>3. Endpoints</h2>
        <p className="small"><code>POST {base}/api/public/capture</code> — JSON lead capture (records consent)<br /><code>POST {base}/api/public/bot</code> — HoneyBot chat (handles STOP/UNSUBSCRIBE)<br />Set <code>STOREFRONT_ORIGIN</code> so only your storefront can call them from browsers.</p>
      </div>

      <div className="card">
        <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
          <h2 style={{ margin: 0 }}>4. /privacy Page Template (Act 843)</h2>
          <Link href="/privacy" className="btn ghost" style={{ padding: "5px 11px", fontSize: 12 }}>
            Preview /privacy →
          </Link>
        </div>
        <p className="small muted">Publish this notice at <code>/privacy</code> on your storefront and link it from every capture form.</p>
        <pre className="draft">{privacyTemplate}</pre>
      </div>
    </>
  );
}
