export const SUPPORTED_LOCALES = ["en", "tw", "pcm", "fr"] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const LOCALE_LABELS: Record<SupportedLocale, string> = {
  en: "English (Ghana)",
  tw: "Twi (Akan)",
  pcm: "Ghanaian Pidgin",
  fr: "French (West Africa)",
};

export type LocalizedSnippets = {
  locale: SupportedLocale;
  greeting: string;
  tagline: string;
  cta: string;
  optOutLine: string;
};

const SNIPPETS: Record<SupportedLocale, LocalizedSnippets> = {
  en: {
    locale: "en",
    greeting: "Hello from The Honey Palace Africa!",
    tagline: "100% pure raw Ghanaian honey (Ghana FDA, GSA & Halal certified). Same-day Accra delivery.",
    cta: "Reply to request your jar (250ml–5L) or 25L bulk wholesale rate card.",
    optOutLine: "Reply STOP anytime to opt out.",
  },
  tw: {
    locale: "tw",
    greeting: "Akwaaba fi The Honey Palace Africa!",
    tagline: "Ghana ɛwo pa a wɔmfraa hwee (Ghana FDA, GSA & Halal agyedi). Yɛde bɛba Accra saa da no ara.",
    cta: "Bua nsɛmmisa yi sɛ wopɛ 250ml–5L anaa 25L akɛseɛ boɔ krataa.",
    optOutLine: "Kyerɛw STOP bere biara sɛ wompɛ nkrataa bio.",
  },
  pcm: {
    locale: "pcm",
    greeting: "Charlie, hello from The Honey Palace Africa!",
    tagline: "Original 100% pure raw Ghana honey (FDA, GSA & Halal certified). We dey deliver for Accra same day.",
    cta: "Holla back if you wan take bottle (250ml–5L) or 25L bulk jerrycan pricing.",
    optOutLine: "Send STOP anytime make we no message you again.",
  },
  fr: {
    locale: "fr",
    greeting: "Bonjour de The Honey Palace Africa !",
    tagline: "Miel brut du Ghana 100 % pur (certifié FDA Ghana, GSA et Halal). Livraison le jour même à Accra.",
    cta: "Répondez pour recevoir nos tarifs détail (250 ml–5 L) ou gros 25 L.",
    optOutLine: "Répondez STOP à tout moment pour vous désabonner.",
  },
};

export function getLocalizedSnippets(locale?: string | null): LocalizedSnippets {
  const clean = (locale || "en").trim().toLowerCase() as SupportedLocale;
  return SNIPPETS[clean] || SNIPPETS.en;
}

/** Prompt instruction appended when generating multilingual campaign or outreach copy. */
export function buildMultilingualPromptDirective(locale?: string | null): string {
  const clean = (locale || "en").trim().toLowerCase() as SupportedLocale;
  const label = LOCALE_LABELS[clean] || LOCALE_LABELS.en;
  return `Write the message body in ${label}. Keep all GHS prices, measurements (250ml, 500ml, 1L, 2L, 5L, 25L), certifications (Ghana FDA, GSA, Halal), and promo codes (WELCOME10, PURE10, EXPO15) strictly verbatim.`;
}
