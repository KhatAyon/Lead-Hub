# Production Deployment Runbook — Honey Palace Leads (`leads.thehoneypalaceafrica.com`)

This runbook covers deploying **honey-palace-leads** (The Honey Palace Africa Ltd) to **Vercel + Supabase** with full Ghana Data Protection Act (Act 843) safeguards, scheduled automation, health monitoring, and rapid rollback.

---

## 1. Architecture & Hosting Summary

- **Application:** Next.js 15 (App Router, TypeScript) deployed on Vercel (`regions: ["lhr1"]` — London, lowest latency to Accra).
- **Database & Auth:** Supabase Postgres + Supabase Auth (15 idempotent SQL migrations under [supabase/migrations/](file:///Users/khatayon/Leads-Hub/supabase/migrations/)).
- **AI Engine:** Google Gemini via `@google/genai` (`gemini-2.5-flash` primary, `gemini-2.5-flash-lite` fallback).
- **Primary Domain:** `https://leads.thehoneypalaceafrica.com`
- **Storefront CORS Origin:** `https://thehoneypalaceafrica.com`
- **Deployment Config:** [vercel.json](file:///Users/khatayon/Leads-Hub/vercel.json)
- **Startup Env Guard:** [src/instrumentation.ts](file:///Users/khatayon/Leads-Hub/src/instrumentation.ts) + [src/lib/env.ts](file:///Users/khatayon/Leads-Hub/src/lib/env.ts) (fails fast on production boot if required secrets are missing or malformed).

---

## 2. Environment Variable Checklist

Generate cryptographically strong secrets before configuring Vercel:

```bash
openssl rand -hex 32   # Use separate values for CRON_SECRET, EMAIL_UNSUBSCRIBE_SECRET, and webhook secrets
```

### 2.1 Required in Production (App Fails Fast on Startup if Missing)

| Variable | Scope | Example / Production Value | Notes |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Client + Server | `https://<ref>.supabase.co` | Production Supabase project URL (`https://`) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Client + Server | `eyJ...` | Supabase anon key (zero direct table access due to RLS) |
| `SUPABASE_SERVICE_ROLE_KEY` | **Server only** | `eyJ...` | **NEVER prefix with `NEXT_PUBLIC_` or expose to browser** |
| `GEMINI_API_KEY` | **Server only** | `AIza...` | Google AI Studio key with billing & quota alerts enabled |
| `NEXT_PUBLIC_APP_URL` | Client + Server | `https://leads.thehoneypalaceafrica.com` | Used for email unsubscribe links, QR codes, and print links |
| `STOREFRONT_ORIGIN` | Server | `https://thehoneypalaceafrica.com` | Allowed CORS origin for `/api/public/*` |
| `CRON_SECRET` | **Server only** | 32+ char random hex | Authenticates Vercel Schedules calls to `/api/cron/*` |
| `EMAIL_UNSUBSCRIBE_SECRET` | **Server only** | 32+ char random hex | Signs `/unsubscribe/[token]` HMAC links |

### 2.2 Core Configuration & Staff Bootstrap

| Variable | Default | Production Value |
|---|---|---|
| `GEMINI_MODEL` | `gemini-2.5-flash` | `gemini-2.5-flash` |
| `GEMINI_FALLBACK_MODEL` | `gemini-2.5-flash-lite` | `gemini-2.5-flash-lite` |
| `GEMINI_TIMEOUT_MS` | `15000` | `15000` |
| `ADMIN_EMAILS` | *(empty)* | Fallback bootstrap admin email(s); primary RBAC lives in `admin_users` table |
| `NEXT_PUBLIC_SALES_WHATSAPP` | `233502606270` | `233502606270` |

### 2.3 Messaging, Sync & ERP Integrations (Feature-Flagged)

| Integration | Variables | Recommended Go-Live Staging |
|---|---|---|
| **Arkesel SMS** | `SMS_DRY_RUN`, `ARKESEL_API_KEY`, `ARKESEL_SENDER_ID=HoneyPalace`, `ARKESEL_WEBHOOK_SECRET`, `ARKESEL_CALLBACK_URL=https://leads.thehoneypalaceafrica.com/api/webhooks/arkesel` | Start with `SMS_DRY_RUN=true`, verify dry-run logs on a test lead, then flip to `false`. |
| **Resend Email** | `EMAIL_DRY_RUN`, `RESEND_API_KEY`, `EMAIL_FROM=hello@thehoneypalaceafrica.com`, `EMAIL_FROM_B2B=purchases@thehoneypalaceafrica.com`, `RESEND_WEBHOOK_SECRET` | Verify domain SPF/DKIM/DMARC in Resend before setting `EMAIL_DRY_RUN=false`. |
| **WhatsApp Cloud API** | `WHATSAPP_ENABLED=false`, `WHATSAPP_DRY_RUN=true`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_DEFAULT_TEMPLATE=honey_palace_followup` | Keep `WHATSAPP_ENABLED=false` until Meta Business app & templates are approved. |
| **Firestore One-Way Sync** | `FIREBASE_SERVICE_ACCOUNT` (single-line JSON, read-only IAM role `roles/datastore.viewer`), optional `FIRESTORE_COLLECTION_*` | Run `npm run sync:firestore:dry` first to confirm create/merge counts before enabling hourly schedule. |
| **Inventory ERP Quotes** | `ERP_QUOTE_WEBHOOK_URL`, `ERP_QUOTE_WEBHOOK_SECRET` | Optional — when unset, pro-forma quotes gracefully fall back to printable PDF-ready HTML. |
| **Hot-Lead Alerts** | `HOT_LEAD_ALERT_EMAIL`, `HOT_LEAD_ALERT_WHATSAPP_ENABLED`, `HOT_LEAD_ALERT_WHATSAPP` | In-app notifications always fire; enable email/WhatsApp alerts once channels are live. |
| **Sentry Telemetry** | `SENTRY_DSN`, `SENTRY_ENVIRONMENT=production` | Strongly recommended in production for unhandled error alerts. |

### 2.4 Pre-Deploy Environment Check

Pull Vercel production environment variables locally into a temporary file (never commit `.env*`) or run inside CI:

```bash
npm run check:env -- --prod
```

This runs [scripts/check-env.ts](file:///Users/khatayon/Leads-Hub/scripts/check-env.ts) against [src/lib/env.ts](file:///Users/khatayon/Leads-Hub/src/lib/env.ts), exiting non-zero with exact missing/invalid variable names and **zero secret values printed**.

---

## 3. Supabase Production Project Settings Checklist

Complete every item in the Supabase Dashboard before pointing Vercel to production:

1. **Create Dedicated Production Project:**
   - Choose the closest EU/West Africa region (`eu-west-1` Ireland or `eu-west-2` London) to match Vercel `lhr1`.
2. **Apply All Versioned Migrations:**
   ```bash
   npx supabase link --project-ref <PROD_PROJECT_REF>
   npm run db:push
   ```
   Verify all 15 migrations (`20260101000001` through `20260101000015`) applied cleanly, including the 4 seeded nurture sequences (`b2c_nurture`, `horeca_nurture`, `manufacturer_nurture`, `csr_beekeeping_nurture`) and query indexes documented in [INDEXES.md](file:///Users/khatayon/Leads-Hub/INDEXES.md).
3. **Disable Public Signups (Mandatory):**
   - **Authentication → Providers → Email:** Confirm Email provider is enabled.
   - **Authentication → Sign In / Up:** Turn **OFF** *"Allow new users to sign up"*. Staff accounts must ONLY be invited/created by an administrator in the Supabase Dashboard.
   - Enable **Confirm email** and set strong minimum password length (≥ 12 characters).
4. **Provision Staff Accounts & RBAC Roles:**
   - Invite staff in **Authentication → Users → Invite user**.
   - Insert each staff member into `public.admin_users` with role `'admin'` or `'agent'` and track routing (`tracks` array for round-robin):
     ```sql
     insert into public.admin_users (email, display_name, role, active, tracks)
     values
       ('hello@thehoneypalaceafrica.com', 'Operations Admin', 'admin', true, array['b2c','horeca','manufacturer','csr_beekeeping','unknown']),
       ('sales@thehoneypalaceafrica.com', 'Sales Agent', 'agent', true, array['b2c','horeca'])
     on conflict (email) do update set active = true;
     ```
5. **Backups & Point-in-Time Recovery (PITR):**
   - Upgrade to Supabase **Pro** (or higher) and enable **Daily Automated Backups** + **Point-in-Time Recovery (PITR)** (minimum 7-day retention) under **Database → Backups**.
   - Test a restore into a staging branch once per quarter.
6. **Rate Limits & Abuse Protection:**
   - **Authentication → Rate Limits:** Tighten login/OTP attempts (e.g., max 10 sign-in attempts per IP per 5 minutes, max 3 password resets per hour).
   - **API Settings → Max Rows:** Leave default (1,000); dashboard pagination uses 50-row cursor pages.
   - **Network Restrictions (optional):** Restrict direct Postgres port `5432/6543` access; all app traffic uses HTTPS/PostgREST via `SUPABASE_SERVICE_ROLE_KEY`.
7. **Verify Zero `anon` Access (Act 843 Compliance):**
   - Run in Supabase SQL Editor and confirm output is `0`:
     ```sql
     select count(*) from information_schema.role_table_grants
     where grantee in ('anon', 'PUBLIC') and table_schema = 'public';
     ```
8. **Custom SMTP for Auth Emails:**
   - Configure Resend SMTP in **Authentication → SMTP Settings** so staff password reset emails come from `hello@thehoneypalaceafrica.com` rather than Supabase's shared rate-limited mailer.

---

## 4. Vercel Deployment, Schedules & Custom Domain

### 4.1 Deploy to Vercel

1. Import the Git repository in Vercel (Framework: **Next.js**, Node.js **22.x**).
2. Add all environment variables from Section 2 to **Production** (and separate staging keys to **Preview** with `SMS_DRY_RUN=true`, `EMAIL_DRY_RUN=true`, `WHATSAPP_ENABLED=false`).
3. Deploy:
   ```bash
   vercel deploy --prod
   ```

### 4.2 Vercel Schedules (Sequences & Firestore Sync)

[vercel.json](file:///Users/khatayon/Leads-Hub/vercel.json) declares two static **Vercel Schedules** in `Africa/Accra` time:

| Schedule Name | Cadence (`Africa/Accra`) | Target Route | Purpose |
|---|---|---|---|
| `nurture-sequences` | `*/15 7-19 * * *` (every 15 min, 07:00–19:45) | `POST /api/cron/sequences` | Processes due B2C/HoReCa/Manufacturer/CSR nurture steps; never sends during quiet hours (20:00–07:00 Accra) |
| `firestore-sync` | `0 * * * *` (top of every hour) | `POST /api/cron/firestore-sync` | Incremental read-only one-way sync from Firestore into Supabase `leads` |

Vercel automatically sends `Authorization: Bearer <CRON_SECRET>` to scheduled routes when `CRON_SECRET` is configured in project environment variables. Verify after deployment:

```bash
vercel schedules list
vercel schedules invoke nurture-sequences
vercel schedules invoke firestore-sync
```

> **Note:** Preview deployments keep static schedules **inactive** by default so staging never sends duplicate customer messages.

### 4.3 Custom Domain: `leads.thehoneypalaceafrica.com`

1. In Vercel **Project → Settings → Domains**, add `leads.thehoneypalaceafrica.com`.
2. At your DNS provider for `thehoneypalaceafrica.com`, create the DNS record Vercel prompts (typically):
   ```text
   Type:  CNAME
   Name:  leads
   Value: cname.vercel-dns.com
   TTL:   300 (or Auto)
   ```
3. Wait for Vercel TLS certificate issuance (Let's Encrypt, usually < 5 minutes) and confirm HSTS + HTTPS redirect work:
   ```bash
   curl -I https://leads.thehoneypalaceafrica.com/api/health
   ```
4. Update external webhook & DNS configurations to use `https://leads.thehoneypalaceafrica.com`:
   - **Arkesel delivery webhook:** `https://leads.thehoneypalaceafrica.com/api/webhooks/arkesel`
   - **Resend bounce/complaint webhook:** `https://leads.thehoneypalaceafrica.com/api/webhooks/resend`
   - **Meta WhatsApp webhook (when enabled):** `https://leads.thehoneypalaceafrica.com/api/webhooks/whatsapp`
   - **Storefront HoneyBot embed script:** `<script src="https://leads.thehoneypalaceafrica.com/honeybot.js" defer></script>`
   - **Regenerate printable bottle label QR SVGs** pointing to production domain:
     ```bash
     APP_URL=https://leads.thehoneypalaceafrica.com npm run qr:generate
     ```

---

## 5. Uptime Monitoring (`/api/health`)

Configure an external uptime monitor (e.g., **Better Stack**, **UptimeRobot**, or **Checkly**) to poll:

- **Endpoint:** `GET https://leads.thehoneypalaceafrica.com/api/health`
- **Interval:** Every **1 minute** (from EU / West Africa probes)
- **Timeout:** `10 seconds`
- **Expected HTTP Status:** `200 OK`
- **Expected JSON Assertion:** `"status":"ok"`, `"checks.database.ok":true`, `"checks.gemini.ok":true`
- **Degraded Behavior:** Returns HTTP `503 Service Unavailable` with `"status":"degraded"` and per-dependency status (`ok | unconfigured | unauthorized | unreachable`) without exposing secrets.
- **Alerting Policy:** Alert Operations Admin via Email + SMS/WhatsApp after **2 consecutive failures** (2 minutes). Also monitor **Vercel Schedules** execution failures in the Vercel Dashboard.

---

## 6. Post-Deploy Smoke Verification

Run immediately after the first production deployment (with dry-run flags still `true` before flipping outbound messaging live):

```bash
# 1. Health endpoint
curl -sS https://leads.thehoneypalaceafrica.com/api/health | jq

# 2. Public capture, phone dedupe, HoneyBot, validation, and rate limiting
BASE_URL=https://leads.thehoneypalaceafrica.com npm run smoke

# 3. Firestore one-way sync dry run (read-only)
curl -sS -H "Authorization: Bearer $CRON_SECRET" \
  "https://leads.thehoneypalaceafrica.com/api/cron/firestore-sync?dry_run=true" | jq

# 4. Sequences cron dry run
curl -sS -H "Authorization: Bearer $CRON_SECRET" \
  "https://leads.thehoneypalaceafrica.com/api/cron/sequences?dry_run=true" | jq

# 5. HoneyBot 46-case eval harness against live Gemini key
npm run eval:bot
```

Once verified, delete any smoke-test lead from the dashboard (`Delete my data`), then flip `SMS_DRY_RUN=false` and `EMAIL_DRY_RUN=false` and redeploy.

---

## 7. Rollback Plan

### 7.1 Instant Application Rollback (< 60 seconds)

If a release causes elevated 5xx errors, broken login, or UI regressions:

1. **Via Vercel CLI:**
   ```bash
   vercel ls --prod
   vercel rollback <PREVIOUS_GOOD_DEPLOYMENT_URL>
   ```
2. **Or via Vercel Dashboard:** **Deployments → Select previous Ready production deployment → `...` → Instant Rollback**.
3. Static schedules automatically revert to the rolled-back deployment's `vercel.json`.

### 7.2 Emergency Outbound Kill Switches (No Code Change Needed)

If a messaging loop, template bug, or provider outage occurs:

- **Stop SMS immediately:** Set `SMS_DRY_RUN=true` in Vercel Production env & redeploy (or run `vercel schedules disable nurture-sequences`).
- **Stop Email immediately:** Set `EMAIL_DRY_RUN=true` in Vercel Production env & redeploy.
- **Stop WhatsApp Cloud API:** Set `WHATSAPP_ENABLED=false` in Vercel Production env & redeploy.
- **Pause automated jobs instantly:**
  ```bash
  vercel schedules disable nurture-sequences
  vercel schedules disable firestore-sync
  ```

### 7.3 Database Rollback Policy

- **Forward-only schema changes:** All migrations are additive and idempotent (`create if not exists`, `add column if not exists`). Never drop columns or tables in the same release that removes application reads, so rolling back application code remains 100% schema-compatible.
- **Data corruption / accidental bulk update:** Use **Supabase PITR** (**Database → Backups → Point in Time**) to restore to the exact second prior to the incident into a recovery project, verify row integrity, and promote or replay clean rows.
