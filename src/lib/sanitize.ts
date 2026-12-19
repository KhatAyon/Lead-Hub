// Sanitisation helpers for lead-supplied text, identifiers, and outbound links.

// Strip ASCII control chars (except \n and \t) and Unicode bidi override chars.
const CONTROL_AND_BIDI = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
// Strip raw HTML/XML tags while preserving plain comparisons such as "<18% moisture".
const HTML_TAG = /<\/?[a-zA-Z!][a-zA-Z0-9-]*(\s[^<>]*)?\/?>/g;

/** Sanitise multi-line lead-supplied text for safe storage and rendering. */
export function sanitizeText(value: unknown, maxLength?: number): string {
  if (typeof value !== "string") return "";
  let out = value
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL_AND_BIDI, "")
    .replace(HTML_TAG, "")
    .trim();
  if (maxLength && out.length > maxLength) {
    out = out.slice(0, maxLength);
  }
  return out;
}

/** Sanitise single-line display values (names, companies, tags, locations). */
export function sanitizeSingleLine(value: unknown, maxLength?: number): string {
  return sanitizeText(value, maxLength).replace(/[\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
}

/** Validate that a stored phone contains strictly 10-15 digits before building tel/sms/wa links. */
export function sanitizePhoneDigits(phone: unknown): string | null {
  if (typeof phone !== "string") return null;
  const digits = phone.trim();
  return /^\d{10,15}$/.test(digits) ? digits : null;
}

/** Validate an email address is safe for mailto: links (no CR/LF, query, fragment, or quote chars). */
export function sanitizeEmailAddress(email: unknown): string | null {
  if (typeof email !== "string") return null;
  const cleaned = email.trim().toLowerCase();
  if (cleaned.length > 254) return null;
  return /^[^\s@<>?&#"'\\]+@[^\s@<>?&#"'\\]+\.[^\s@<>?&#"'\\]+$/.test(cleaned) ? cleaned : null;
}

/** Allow only http:// or https:// URLs; rejects javascript:, data:, vbscript:, etc. */
export function sanitizeHttpUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 500) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function sanitizeStringArray(values: unknown, maxItems = 20, maxItemLen = 300): string[] {
  if (!Array.isArray(values)) return [];
  return values
    .map((v) => sanitizeSingleLine(v, maxItemLen))
    .filter(Boolean)
    .slice(0, maxItems);
}
