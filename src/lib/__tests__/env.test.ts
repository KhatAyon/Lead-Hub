import { describe, expect, it } from "vitest";
import { assertValidEnv, formatEnvValidationReport, validateEnv } from "@/lib/env";

const VALID_PROD_ENV: Record<string, string> = {
  NODE_ENV: "production",
  NEXT_PUBLIC_SUPABASE_URL: "https://abcd1234.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.valid_anon_key_payload",
  SUPABASE_SERVICE_ROLE_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.valid_service_role_payload",
  GEMINI_API_KEY: "AIzaSyValidTestKey123456789",
  NEXT_PUBLIC_APP_URL: "https://leads.thehoneypalaceafrica.com",
  STOREFRONT_ORIGIN: "https://thehoneypalaceafrica.com",
  CRON_SECRET: "a_very_strong_random_cron_secret_32_chars",
  EMAIL_UNSUBSCRIBE_SECRET: "another_strong_hmac_secret_32_chars",
  SMS_DRY_RUN: "false",
  ARKESEL_API_KEY: "arkesel_live_api_key_12345",
  ARKESEL_SENDER_ID: "HoneyPalace",
  ARKESEL_WEBHOOK_SECRET: "ark_secret_12345678",
  EMAIL_DRY_RUN: "false",
  RESEND_API_KEY: "re_live_1234567890abcdef",
  EMAIL_FROM: "hello@thehoneypalaceafrica.com",
  EMAIL_FROM_B2B: "purchases@thehoneypalaceafrica.com",
  RESEND_WEBHOOK_SECRET: "whsec_resend_12345678",
  SENTRY_DSN: "https://key@o123.ingest.sentry.io/456",
  FIREBASE_SERVICE_ACCOUNT: JSON.stringify({
    project_id: "honeypalace-prod",
    client_email: "sync@honeypalace-prod.iam.gserviceaccount.com",
    private_key: "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQ==\n-----END PRIVATE KEY-----\n",
  }),
};

describe("Startup env validator", () => {
  it("passes cleanly with a complete production environment", () => {
    const res = validateEnv(VALID_PROD_ENV, { production: true });
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.warnings).toEqual([]);
    expect(() => assertValidEnv(VALID_PROD_ENV, { production: true })).not.toThrow();
  });

  it("fails fast with clear messages when required production vars are missing or placeholders", () => {
    const broken = {
      NODE_ENV: "production",
      NEXT_PUBLIC_SUPABASE_URL: "https://YOUR-PROJECT.supabase.co",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "your-anon-key",
      SUPABASE_SERVICE_ROLE_KEY: "",
      GEMINI_API_KEY: "your-gemini-key",
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      CRON_SECRET: "short",
    };

    const res = validateEnv(broken, { production: true });
    expect(res.ok).toBe(false);
    const vars = res.errors.map((e) => e.variable);
    expect(vars).toContain("NEXT_PUBLIC_SUPABASE_URL");
    expect(vars).toContain("NEXT_PUBLIC_SUPABASE_ANON_KEY");
    expect(vars).toContain("SUPABASE_SERVICE_ROLE_KEY");
    expect(vars).toContain("GEMINI_API_KEY");
    expect(vars).toContain("NEXT_PUBLIC_APP_URL");
    expect(vars).toContain("STOREFRONT_ORIGIN");
    expect(vars).toContain("CRON_SECRET");
    expect(vars).toContain("EMAIL_UNSUBSCRIBE_SECRET");

    const report = formatEnvValidationReport(res);
    expect(report).toContain("Startup environment validation FAILED");
    expect(report).not.toContain("your-anon-key");
    expect(() => assertValidEnv(broken, { production: true })).toThrow(/Startup environment validation FAILED/);
  });

  it("validates conditional feature flags (WhatsApp, SMS, Email, Firestore JSON, ERP webhook)", () => {
    const env = {
      ...VALID_PROD_ENV,
      WHATSAPP_ENABLED: "true",
      WHATSAPP_DRY_RUN: "false",
      FIREBASE_SERVICE_ACCOUNT: "{not-valid-json",
      ERP_QUOTE_WEBHOOK_URL: "http://insecure.example.com/webhook",
    };
    const res = validateEnv(env, { production: true });
    expect(res.ok).toBe(false);
    const vars = res.errors.map((e) => e.variable);
    expect(vars).toContain("WHATSAPP_VERIFY_TOKEN");
    expect(vars).toContain("WHATSAPP_APP_SECRET");
    expect(vars).toContain("WHATSAPP_ACCESS_TOKEN");
    expect(vars).toContain("WHATSAPP_PHONE_NUMBER_ID");
    expect(vars).toContain("FIREBASE_SERVICE_ACCOUNT");
    expect(vars).toContain("ERP_QUOTE_WEBHOOK_URL");
  });

  it("never leaks secret values into formatted error reports", () => {
    const secretVal = "SUPER_SECRET_VALUE_99999999";
    const res = validateEnv(
      {
        ...VALID_PROD_ENV,
        CRON_SECRET: "tiny",
        SUPABASE_SERVICE_ROLE_KEY: secretVal,
      },
      { production: true }
    );
    const report = formatEnvValidationReport(res);
    expect(report).not.toContain(secretVal);
    expect(report).not.toContain("tiny");
  });
});
