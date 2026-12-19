import { z } from "zod";

export type EnvIssue = {
  variable: string;
  message: string;
};

export type EnvValidationResult = {
  ok: boolean;
  mode: "production" | "development";
  errors: EnvIssue[];
  warnings: EnvIssue[];
};

const PLACEHOLDER_PATTERNS = [
  /YOUR-PROJECT/i,
  /^your-[a-z0-9-]+$/i,
  /^replace[-_]?me$/i,
  /^changeme$/i,
  /^placeholder$/i,
  /^xxx+$/i,
];

function isPlaceholder(value: string): boolean {
  const trimmed = value.trim();
  return PLACEHOLDER_PATTERNS.some((re) => re.test(trimmed));
}

function isValidUrl(value: string, requireHttps = false): boolean {
  try {
    const u = new URL(value);
    if (requireHttps) return u.protocol === "https:";
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

function getTrimmed(env: Record<string, string | undefined>, key: string): string {
  return (env[key] ?? "").trim();
}

const ServiceAccountSchema = z.object({
  project_id: z.string().min(1),
  client_email: z.string().email(),
  private_key: z.string().min(20),
});

/**
 * Validates required and feature-flagged environment variables without ever
 * leaking secret values into error or warning messages.
 */
export function validateEnv(
  env: Record<string, string | undefined> = process.env,
  options?: { production?: boolean }
): EnvValidationResult {
  const isProd = options?.production ?? env.NODE_ENV === "production";
  const errors: EnvIssue[] = [];
  const warnings: EnvIssue[] = [];

  const requirePresent = (key: string, description: string, minLen = 1) => {
    const val = getTrimmed(env, key);
    if (!val) {
      errors.push({ variable: key, message: `Missing required variable (${description}).` });
      return "";
    }
    if (isPlaceholder(val)) {
      errors.push({ variable: key, message: `Contains an example placeholder value — replace with a real secret/config.` });
      return "";
    }
    if (val.length < minLen) {
      errors.push({ variable: key, message: `Must be at least ${minLen} characters long.` });
      return "";
    }
    return val;
  };

  // 1. Core Supabase & Gemini credentials (always required)
  const supabaseUrl = requirePresent("NEXT_PUBLIC_SUPABASE_URL", "Supabase project URL");
  if (supabaseUrl && !isValidUrl(supabaseUrl, isProd)) {
    errors.push({
      variable: "NEXT_PUBLIC_SUPABASE_URL",
      message: isProd ? "Must be a valid https:// URL in production." : "Must be a valid http(s):// URL.",
    });
  }

  requirePresent("NEXT_PUBLIC_SUPABASE_ANON_KEY", "Supabase anon public key", 20);
  requirePresent("SUPABASE_SERVICE_ROLE_KEY", "Supabase server-only service role key", 20);
  requirePresent("GEMINI_API_KEY", "Google Gemini API key", 10);

  // 2. Production-mandatory security, domain, and cron secrets
  const appUrl = getTrimmed(env, "NEXT_PUBLIC_APP_URL");
  if (isProd) {
    if (!appUrl) {
      errors.push({
        variable: "NEXT_PUBLIC_APP_URL",
        message: "Required in production (e.g. https://leads.thehoneypalaceafrica.com) for email unsubscribe links and QR codes.",
      });
    } else if (!isValidUrl(appUrl, true) || appUrl.includes("localhost")) {
      errors.push({
        variable: "NEXT_PUBLIC_APP_URL",
        message: "Must be a public https:// URL in production (not localhost).",
      });
    }

    const storefrontOrigin = getTrimmed(env, "STOREFRONT_ORIGIN");
    if (!storefrontOrigin) {
      errors.push({
        variable: "STOREFRONT_ORIGIN",
        message: "Required in production for /api/public/* CORS (e.g. https://thehoneypalaceafrica.com).",
      });
    } else if (!isValidUrl(storefrontOrigin, true)) {
      errors.push({
        variable: "STOREFRONT_ORIGIN",
        message: "Must be a valid https:// origin in production.",
      });
    }

    requirePresent("CRON_SECRET", "Shared secret for Vercel Schedules /api/cron/* endpoints", 16);
    requirePresent("EMAIL_UNSUBSCRIBE_SECRET", "HMAC signing secret for /unsubscribe/[token] links", 16);
  } else {
    if (appUrl && !isValidUrl(appUrl, false)) {
      errors.push({ variable: "NEXT_PUBLIC_APP_URL", message: "Must be a valid http(s):// URL." });
    }
    if (!getTrimmed(env, "CRON_SECRET")) {
      warnings.push({ variable: "CRON_SECRET", message: "Not set — /api/cron/* endpoints will return 503." });
    }
  }

  // 3. Optional timeout numeric check
  const timeoutRaw = getTrimmed(env, "GEMINI_TIMEOUT_MS");
  if (timeoutRaw) {
    const n = Number(timeoutRaw);
    if (!Number.isFinite(n) || n < 1000 || n > 120_000) {
      errors.push({ variable: "GEMINI_TIMEOUT_MS", message: "Must be a number between 1000 and 120000." });
    }
  }

  // 4. Conditional Arkesel SMS checks
  const smsDryRun = getTrimmed(env, "SMS_DRY_RUN").toLowerCase();
  if (smsDryRun === "false") {
    requirePresent("ARKESEL_API_KEY", "Arkesel API key (required when SMS_DRY_RUN=false)", 10);
    requirePresent("ARKESEL_SENDER_ID", "Arkesel Sender ID (required when SMS_DRY_RUN=false)", 3);
    if (!getTrimmed(env, "ARKESEL_WEBHOOK_SECRET")) {
      warnings.push({
        variable: "ARKESEL_WEBHOOK_SECRET",
        message: "Unset while live SMS is enabled — /api/webhooks/arkesel will reject unsigned callbacks.",
      });
    }
  } else if (isProd) {
    warnings.push({
      variable: "SMS_DRY_RUN",
      message: "SMS is currently in dry-run mode. Set SMS_DRY_RUN=false once Arkesel credentials are verified.",
    });
  }

  // 5. Conditional Resend Email checks
  const emailDryRun = getTrimmed(env, "EMAIL_DRY_RUN").toLowerCase();
  if (emailDryRun === "false") {
    requirePresent("RESEND_API_KEY", "Resend API key (required when EMAIL_DRY_RUN=false)", 10);
    const emailFrom = requirePresent("EMAIL_FROM", "Default sender address (hello@thehoneypalaceafrica.com)", 5);
    if (emailFrom && !emailFrom.includes("@")) {
      errors.push({ variable: "EMAIL_FROM", message: "Must be a valid email address." });
    }
    const emailFromB2b = getTrimmed(env, "EMAIL_FROM_B2B");
    if (emailFromB2b && !emailFromB2b.includes("@")) {
      errors.push({ variable: "EMAIL_FROM_B2B", message: "Must be a valid email address." });
    }
    if (!getTrimmed(env, "RESEND_WEBHOOK_SECRET")) {
      warnings.push({
        variable: "RESEND_WEBHOOK_SECRET",
        message: "Unset while live email is enabled — bounce/complaint auto opt-out webhooks cannot be verified.",
      });
    }
  } else if (isProd) {
    warnings.push({
      variable: "EMAIL_DRY_RUN",
      message: "Email is currently in dry-run mode. Set EMAIL_DRY_RUN=false once Resend domain DNS is verified.",
    });
  }

  // 6. Conditional WhatsApp Cloud API checks
  const waEnabled = getTrimmed(env, "WHATSAPP_ENABLED").toLowerCase() === "true";
  if (waEnabled) {
    requirePresent("WHATSAPP_VERIFY_TOKEN", "Meta webhook verify token (required when WHATSAPP_ENABLED=true)", 8);
    requirePresent("WHATSAPP_APP_SECRET", "Meta app secret for X-Hub-Signature-256 (required when WHATSAPP_ENABLED=true)", 8);
    if (getTrimmed(env, "WHATSAPP_DRY_RUN").toLowerCase() === "false") {
      requirePresent("WHATSAPP_ACCESS_TOKEN", "Meta Cloud API access token (required when WHATSAPP_DRY_RUN=false)", 20);
      requirePresent("WHATSAPP_PHONE_NUMBER_ID", "Meta Phone Number ID (required when WHATSAPP_DRY_RUN=false)", 5);
    }
  }

  // 7. Conditional Firebase Firestore sync checks
  const fbRaw = getTrimmed(env, "FIREBASE_SERVICE_ACCOUNT");
  if (fbRaw) {
    try {
      const parsed = JSON.parse(fbRaw);
      const valid = ServiceAccountSchema.safeParse(parsed);
      if (!valid.success) {
        errors.push({
          variable: "FIREBASE_SERVICE_ACCOUNT",
          message: "JSON must include valid project_id, client_email, and private_key fields.",
        });
      }
    } catch {
      errors.push({
        variable: "FIREBASE_SERVICE_ACCOUNT",
        message: "Must be a valid single-line JSON string of Firebase service account credentials.",
      });
    }
  } else if (isProd) {
    warnings.push({
      variable: "FIREBASE_SERVICE_ACCOUNT",
      message: "Not set — hourly /api/cron/firestore-sync will return 503 until configured.",
    });
  }

  // 8. Conditional ERP Pro-Forma webhook checks
  const erpUrl = getTrimmed(env, "ERP_QUOTE_WEBHOOK_URL");
  if (erpUrl) {
    if (!isValidUrl(erpUrl, isProd)) {
      errors.push({
        variable: "ERP_QUOTE_WEBHOOK_URL",
        message: isProd ? "Must be a valid https:// URL in production." : "Must be a valid http(s):// URL.",
      });
    }
    if (!getTrimmed(env, "ERP_QUOTE_WEBHOOK_SECRET")) {
      warnings.push({
        variable: "ERP_QUOTE_WEBHOOK_SECRET",
        message: "Set a shared secret so pro-forma quote webhooks are HMAC-signed.",
      });
    }
  }

  // 9. Phase 1 & 2 Claude AI + Separate Outreach Domain checks
  const outreachFrom = getTrimmed(env, "OUTREACH_EMAIL_FROM");
  const primaryDomains = [
    "thehoneypalaceafrica.com",
    "www.thehoneypalaceafrica.com",
    ...(getTrimmed(env, "PRIMARY_COMPANY_DOMAIN")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)),
  ];
  if (outreachFrom) {
    const host = outreachFrom.split("@").pop()?.trim().toLowerCase() || "";
    if (primaryDomains.includes(host)) {
      warnings.push({
        variable: "OUTREACH_EMAIL_FROM",
        message: `Uses main company domain (${host}) — use a separate sending subdomain or domain for outreach.`,
      });
    }
  }

  // 10. Optional Sentry & Admin bootstrap warnings
  if (isProd && !getTrimmed(env, "SENTRY_DSN")) {
    warnings.push({
      variable: "SENTRY_DSN",
      message: "Not set — unhandled server errors will only appear in Vercel Runtime Logs.",
    });
  }

  return {
    ok: errors.length === 0,
    mode: isProd ? "production" : "development",
    errors,
    warnings,
  };
}

export function formatEnvValidationReport(result: EnvValidationResult): string {
  const lines: string[] = [];
  if (!result.ok) {
    lines.push(`[honey-palace-leads] Startup environment validation FAILED (${result.mode} mode):`);
    for (const err of result.errors) {
      lines.push(`  ✗ ${err.variable}: ${err.message}`);
    }
  } else {
    lines.push(`[honey-palace-leads] Environment validation passed (${result.mode} mode).`);
  }
  if (result.warnings.length > 0) {
    lines.push("Warnings:");
    for (const w of result.warnings) {
      lines.push(`  ! ${w.variable}: ${w.message}`);
    }
  }
  lines.push("See .env.example and DEPLOY.md for the full configuration checklist.");
  return lines.join("\n");
}

/**
 * Throws a clear, formatted Error when required environment variables are missing or invalid.
 * Safe to invoke from Next.js instrumentation.ts (automatically skipped during build/test phases).
 */
export function assertValidEnv(
  env: Record<string, string | undefined> = process.env,
  options?: { production?: boolean; failOnError?: boolean }
): EnvValidationResult {
  const result = validateEnv(env, options);
  const shouldThrow = options?.failOnError ?? true;
  if (!result.ok && shouldThrow) {
    throw new Error(formatEnvValidationReport(result));
  }
  return result;
}
