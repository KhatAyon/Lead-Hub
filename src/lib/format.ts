import { TRACKS } from "./knowledge";
import { sanitizeEmailAddress, sanitizePhoneDigits, sanitizeSingleLine, sanitizeText } from "./sanitize";

export const ghs = (n: number | string | null | undefined) =>
  "GHS " + Number(n || 0).toLocaleString("en-GH", { maximumFractionDigits: 0 });

export const trackLabel = (t: string) => (TRACKS as Record<string, string>)[t]?.replace(/^Track \d: /, "") || sanitizeSingleLine(t, 60);

const SHORT_TRACKS: Record<string, string> = {
  b2c: "B2C",
  horeca: "HoReCa",
  manufacturer: "Manufacturer",
  csr_beekeeping: "CSR & Training",
  unknown: "Unknown",
};

export const shortTrackLabel = (t: string) => SHORT_TRACKS[t] || trackLabel(t);

export const when = (iso?: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-GB", {
        day: "2-digit",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Africa/Accra",
      })
    : "—";

export const waLink = (phone?: string | null, text?: string) => {
  const digits = sanitizePhoneDigits(phone);
  if (!digits) return null;
  const safeText = text ? sanitizeText(text, 2000) : "";
  return `https://wa.me/${digits}${safeText ? `?text=${encodeURIComponent(safeText)}` : ""}`;
};

export const smsLink = (phone?: string | null, text?: string) => {
  const digits = sanitizePhoneDigits(phone);
  if (!digits) return null;
  const safeText = text ? sanitizeText(text, 2000) : "";
  return `sms:+${digits}${safeText ? `?body=${encodeURIComponent(safeText)}` : ""}`;
};

export const mailtoLink = (email?: string | null, subject?: string, body?: string) => {
  const safeEmail = sanitizeEmailAddress(email);
  if (!safeEmail) return null;
  const safeSubject = sanitizeSingleLine(subject || "The Honey Palace Africa", 200);
  const safeBody = body ? sanitizeText(body, 2000) : "";
  return `mailto:${safeEmail}?subject=${encodeURIComponent(safeSubject)}&body=${encodeURIComponent(safeBody)}`;
};

export const STAGES = ["new", "contacted", "replied", "qualified", "meeting", "proposal", "quoted", "won", "lost"] as const;
