# Security Posture & Residual Risks — `honey-palace-leads`

This document summarises the security controls implemented in `honey-palace-leads` and the residual risks that require operational management or future engineering work.

---

## Implemented Controls

- **Database RLS & Role-Based Access (`supabase/migrations/20260101000004_admin_users_and_rls_hardening.sql`):**
  - RLS is enabled on every table (`leads`, `lead_activities`, `bot_conversations`, `message_templates`, `admin_users`), and all privileges are explicitly revoked from `anon` and `public`.
  - Staff authorization is backed by `admin_users` (`role`: `admin` | `agent`, plus `active` toggle) and Supabase Auth `app_metadata.role`, evaluated via `SECURITY DEFINER` SQL helpers (`current_staff_role()`, `is_staff()`, `is_admin()`).
  - `agent` users can read/create/update leads, activities, and conversations; destructive operations (`DELETE` on leads/activities/conversations, managing templates and `admin_users`) require `admin`.
- **Route & Server Action Enforcement (`src/middleware.ts`, `src/lib/supabase/roles.ts`, `src/lib/supabase/server.ts`, `src/app/actions.ts`):**
  - `middleware.ts` enforces authentication and staff role resolution before dashboard pages and non-public `/api/*` routes (failing closed if env vars are missing).
  - Every data-mutating and data-reading Server Action calls `requireStaff()` (`deleteLead` requires `admin`), validates all inputs with Zod, and rejects unauthenticated or unauthorised callers. `ADMIN_EMAILS` is a fail-closed bootstrap fallback only.
- **Public API Hardening (`src/lib/http.ts`, `src/app/api/public/capture/route.ts`, `src/app/api/public/bot/route.ts`):**
  - Streaming byte-length limits (`16 KB` for `/api/public/capture`, `8 KB` for `/api/public/bot`, returning `413 Payload Too Large`) prevent oversized-body DoS.
  - Strict Zod schemas validate types, lengths, enums, `session_id` format, and `http(s)`-only `page_url`.
  - Email deduplication uses exact lowercase equality (`.eq("email", email)`) rather than `ILIKE` to prevent wildcard injection.
- **Security Headers (`next.config.mjs`):**
  - Global `Content-Security-Policy`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Content-Type-Options: nosniff`, `Permissions-Policy`, and `Strict-Transport-Security`, plus `Cross-Origin-Resource-Policy: cross-origin` on `/honeybot.js`.
- **Sanitisation (`src/lib/sanitize.ts`, `src/lib/format.ts`, dashboard pages & `LeadTools`):**
  - Lead-supplied text is stripped of ASCII control chars, Unicode bidi overrides, and raw HTML tags at ingestion and render time.
  - Outbound `wa.me`, `sms:`, and `mailto:` links validate strict digits/email formats and open with `noopener,noreferrer`.

---

## Residual Risks

1. **In-Memory, IP-Header-Based Rate Limiting (`src/lib/ratelimit.ts`)**
   - Rate limits are stored per Node instance and reset on cold starts/deployments; `clientIp()` trusts `X-Forwarded-For`, which is spoofable unless overwritten by a trusted reverse proxy/CDN.
   - **Mitigation:** Move to Upstash/Redis rate limiting keyed by a trusted edge IP header (`x-real-ip` / `cf-connecting-ip`) before scaling horizontally.

2. **Public Endpoint Abuse & Gemini Cost Amplification (`/api/public/capture`, `/api/public/bot`)**
   - Public endpoints have no CAPTCHA/Turnstile challenge and invoke Gemini synchronously. Distributed bot traffic can consume Gemini quota or trigger concurrent upsert races on `leads` / `bot_conversations`.
   - **Mitigation:** Add Cloudflare Turnstile (or equivalent) to public forms/HoneyBot, decouple AI qualification onto a background queue/worker, and move `upsertLead` into a transactional Postgres `ON CONFLICT` RPC.

3. **Lead Enumeration & Unauthenticated Repeat-Submission Updates (`/api/public/capture`)**
   - `/api/public/capture` returns `{ ok: true, id, isNew }` and merges repeat submissions onto existing leads (reopening `won`/`lost` leads). An external actor probing a known phone/email can infer whether a lead exists or append repeat messages.
   - **Mitigation:** Return only `{ ok: true }` once external callers/tests no longer rely on `{ id, isNew }`, and log unauthenticated repeat hits as activities instead of reopening closed stages automatically.

4. **Prompt Injection Against Gemini (`src/lib/gemini.ts`)**
   - Lead-supplied `message`, `interest`, and HoneyBot transcripts are passed to Gemini. Although `BRAND_KNOWLEDGE` constrains behavior, LLM outputs are probabilistic and could still be coerced into off-brand claims or inflated scores.
   - **Mitigation:** Pass structured multi-turn `contents` arrays, enforce Gemini `responseSchema`, cap `est_value_ghs`, and validate generated replies/drafts against `PROMO_CODES` and prohibited claim patterns.

5. **HoneyBot Session Ownership & Ghana Data Protection Act (Act 843) Erasure**
   - `public/honeybot.js` stores a client-generated `session_id` in `localStorage` without a server-signed token; anyone guessing a `session_id` could continue that session.
   - `bot_conversations.lead_id` uses `ON DELETE SET NULL`, so deleting a lead via `deleteLead()` leaves chat transcripts orphaned unless purged separately.
   - **Mitigation:** Issue signed server-generated session tokens, record explicit consent timestamps on public capture, and cascade or purge linked `bot_conversations` during erasure requests.

6. **Service-Role Key Pattern & CSP `'unsafe-inline'`**
   - Dashboard Server Components and Server Actions query Postgres via `supabaseAdmin()` (bypassing RLS at the DB layer) after checking `requireStaff()`. Any future server action that omits `requireStaff()` would bypass DB-level RLS.
   - `next.config.mjs` includes `'unsafe-inline'` in `script-src` and `style-src` for Next.js App Router hydration and inline JSX styles.
   - **Mitigation:** Adopt per-request nonce-based CSP + CSS classes, and consider running staff reads/writes through the authenticated `supabaseServer()` client so Postgres RLS enforces role boundaries on every query.

7. **Operational & Dependency Hygiene**
   - Ensure Supabase Auth **public sign-ups remain disabled** in production, provision staff explicitly in `admin_users` (assigning `agent` by default and `admin` only to principals), and rotate `SUPABASE_SERVICE_ROLE_KEY` / `GEMINI_API_KEY` on staff offboarding.
   - Monitor and upgrade dependencies (`next`, `zod`) as patched major versions are validated against `npm audit`.
