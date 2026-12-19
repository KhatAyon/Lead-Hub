import QRCode from "qrcode";
import { CATALOGUE, type CatalogueItem } from "./catalogue";

export const DEFAULT_QR_BASE_URL = "https://thehoneypalaceafrica.com";

/** Returns all bottle, jar, sachet box, gallon, and jerrycan SKUs that carry printed labels. */
export function getBottleSkus(): CatalogueItem[] {
  return CATALOGUE.filter((item) => item.category === "retail" || item.category === "bulk");
}

export type BottleQrSpec = {
  sku: string;
  name: string;
  utmCampaign: string;
  filename: string;
  publicPath: string;
  targetUrl: string;
};

export function buildBottleQrSpec(item: CatalogueItem, baseUrl = DEFAULT_QR_BASE_URL): BottleQrSpec {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const utmCampaign = `qr-refill-${item.sku}`;
  const params = new URLSearchParams({
    utm_source: "bottle_label",
    utm_medium: "qr",
    utm_campaign: utmCampaign,
    sku: item.sku,
  });
  return {
    sku: item.sku,
    name: item.name,
    utmCampaign,
    filename: `qr-${item.sku}.svg`,
    publicPath: `/qr/qr-${item.sku}.svg`,
    targetUrl: `${cleanBase}/refill?${params.toString()}`,
  };
}

export function getAllBottleQrSpecs(baseUrl = DEFAULT_QR_BASE_URL): BottleQrSpec[] {
  return getBottleSkus().map((item) => buildBottleQrSpec(item, baseUrl));
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Generates a printable, standards-compliant ISO/IEC 18004 QR label SVG for a bottle SKU.
 */
export async function generatePrintableBottleQrSvg(spec: BottleQrSpec): Promise<string> {
  const rawQrSvg = await QRCode.toString(spec.targetUrl, {
    type: "svg",
    errorCorrectionLevel: "M",
    margin: 2,
    color: {
      dark: "#111111",
      light: "#ffffff",
    },
  });

  // Extract viewBox and inner SVG elements from qrcode's SVG output for crisp nested embedding
  const vbMatch = rawQrSvg.match(/viewBox="([^"]+)"/);
  const viewBox = vbMatch ? vbMatch[1] : "0 0 41 41";
  const inner = rawQrSvg
    .replace(/^[\s\S]*?<svg[^>]*>/i, "")
    .replace(/<\/svg>\s*$/i, "")
    .trim();

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="280" height="356" viewBox="0 0 280 356" role="img" aria-label="QR code for ${escapeXml(spec.name)} refill">
  <title>${escapeXml(spec.name)} — Refill QR (${escapeXml(spec.utmCampaign)})</title>
  <rect x="1" y="1" width="278" height="354" rx="14" fill="#ffffff" stroke="#111111" stroke-width="2"/>
  <text x="140" y="28" text-anchor="middle" font-family="Poppins,system-ui,-apple-system,Segoe UI,sans-serif" font-size="11" font-weight="800" letter-spacing="1.2" fill="#111111">THE HONEY PALACE AFRICA</text>
  <text x="140" y="45" text-anchor="middle" font-family="Poppins,system-ui,-apple-system,Segoe UI,sans-serif" font-size="12" font-weight="600" fill="#52525b">${escapeXml(spec.name)}</text>
  <svg x="30" y="56" width="220" height="220" viewBox="${escapeXml(viewBox)}" shape-rendering="crispEdges">
    ${inner}
  </svg>
  <rect x="20" y="286" width="240" height="32" rx="8" fill="#111111"/>
  <text x="140" y="306" text-anchor="middle" font-family="Poppins,system-ui,-apple-system,Segoe UI,sans-serif" font-size="11" font-weight="700" letter-spacing="0.4" fill="#ffffff">SCAN FOR 10% OFF · CODE PURE10</text>
  <text x="140" y="338" text-anchor="middle" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="9.5" fill="#52525b">${escapeXml(spec.utmCampaign)}</text>
</svg>
`;
}
