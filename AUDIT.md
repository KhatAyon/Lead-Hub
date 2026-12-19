# Technical & Security Audit — `honey-palace-leads`

**Organization:** The Honey Palace Africa Ltd  
**Scope:** Full read-only repository audit (all 36 source, config, SQL, and widget files)  
**Build verification:** `npm ci` + `npm run build` (Next.js `15.5.29` locked / `^15.1.0` declared) — **PASS**

---

## 1. Architecture Summary

`honey-palace-leads` is a monolithic Next.js 15 (App Router, React 19, TypeScript strict) application backed by Supabase PostgreSQL + Supabase Auth and Google Gemini (`@google/genai`, default `gemini-2.5-flash`).

### Component Map
| Layer | Key Files | Responsibility |
| --- | --- | --- |
| **Database & RLS** | `supabase/schema.sql` | 4 Postgres tables (`leads`, `lead_activities`, `bot_conversations`, `message_templates`), 3 enums (`lead_track`, `lead_stage`, `lead_temp`), partial unique indexes on `phone` and `lower(email)`, `updated_at` trigger on `leads`, RLS enabled on all tables. |
| **Supabase Clients** | `src/lib/supabase/admin.ts`, `src/lib/supabase/server.ts` | `supabaseAdmin()` uses `SUPABASE_SERVICE_ROLE_KEY` (bypasses RLS) for **all** app DB reads/writes. `supabaseServer()` uses `@supabase/ssr` cookies strictly for `auth.getUser()`, `signInWithPassword()`, and `signOut()`, plus `isAdminEmail()` / `requireStaff()`. |
| **Auth Gate** | `src/middleware.ts`, `src/app/(app)/layout.tsx`, `src/app/actions.ts` | `middleware.ts` gates non-public routes on `supabase.auth.getUser()`. `(app)/layout.tsx` and `actions.ts` enforce `requireStaff()` (`getUser()` + `ADMIN_EMAILS` allowlist). |
| **Lead Core** | `src/lib/leads.ts`, `src/lib/format.ts` | Ghana phone normalization (`233XXXXXXXXX`), email normalization, phone-then-email deduplication (`upsertLead`), and Gemini qualification persistence (`scoreLead`). |
| **AI & Brand Guardrails** | `src/lib/knowledge.ts`, `src/lib/gemini.ts` | Verified brand facts (`BRAND_KNOWLEDGE`) injected into system prompts for `qualifyLead`, `draftFollowUp`, `pipelineBriefing`, and `honeyBotReply`; Zod validation of JSON outputs. |
| **Public Capture Surface** | `src/app/api/public/capture/route.ts`, `src/app/api/public/bot/route.ts`, `src/lib/ratelimit.ts`, `next.config.mjs`, `public/honeybot.js` | Unauthenticated CORS-enabled endpoints (in-memory IP rate-limited) plus a standalone embeddable chat widget (`honeybot.js`). |
| **Authenticated Dashboard** | `src/app/(app)/*`, `src/app/actions.ts`, `src/components/*` | Server-rendered KPI dashboard (`/`), Kanban board (`/pipeline`), filterable list (`/leads`), lead detail/timeline/AI writer (`/leads/[id]`), manual entry (`/leads/new`), CSV import (`/import`), and embed snippets (`/embed`). |

### Key Architectural Observations
- **Single-role service-key pattern:** Although RLS is enabled on all tables (`supabase/schema.sql:108-111`), the application never queries Postgres with the user's scoped JWT — every dashboard page and server action calls `supabaseAdmin()`. Meanwhile, RLS policies grant `for all to authenticated using (true) with check (true)` (`supabase/schema.sql:116-119`), creating a dual-enforcement gap (see **P0-3**).
- **Synchronous AI on request path:** Both `/api/public/capture` and `/api/public/bot` await Gemini API calls inline before responding, coupling public capture availability and latency to external LLM calls.
- **Dead / unused schema & constants:** `message_templates` (`supabase/schema.sql:88-95,123-132`), `PROMO_CODES` (`src/lib/knowledge.ts:52`), and `NEXT_PUBLIC_SALES_WHATSAPP` (`.env.example:17`) are defined but never referenced by runtime code.

---

## 2. Data Flows

### (a) Website Form Lead
1. **Browser submission:** Storefront page embeds the form snippet from `src/app/(app)/embed/page.tsx:10-30` and sends `POST /api/public/capture` with JSON `{ name, phone, email, website, source, interest, utm_source, utm_medium, utm_campaign }`.
2. **Routing & CORS:** `src/middleware.ts:8,12` skips auth for `/api/public/*`. `next.config.mjs:7-13` injects static `Access-Control-Allow-Origin` from `STOREFRONT_ORIGIN` (default `https://thehoneypalaceafrica.com`). Preflight `OPTIONS` returns `204` (`src/app/api/public/capture/route.ts:23-25`).
3. **Rate limit & validation:** `src/app/api/public/capture/route.ts:28-34` checks `rateLimit("capture:" + clientIp(req), 10)` (10/min), validates body with Zod `Body` (`route.ts:6-21`), and silently returns `{ ok: true }` if honeypot `website` is non-empty (`route.ts:34`). *(Note: currently broken for standard embed submissions without UTM params — see **P0-1**.)*
4. **Deduplication & persistence (`src/lib/leads.ts:47-111`):**
   - `normalisePhone()` (`leads.ts:21-34`) and `normaliseEmail()` (`leads.ts:36-39`) sanitize contact identifiers; throws if `phone`, `email`, and `name` are all absent (`leads.ts:51`).
   - Queries `leads` by exact `phone` (`leads.ts:54-57`), then falls back to `.ilike("email", email)` (`leads.ts:58-61`).
   - **Existing lead (`leads.ts:65-80`):** Backfills empty scalar fields (`name`, `company`, `phone`, `email`, `location`), concatenates `interest` (` | `, capped at 2,000 chars) and `message` (`\n---\n`, capped at 4,000 chars), resets `stage` from `won`/`lost` back to `new`, and `UPDATE`s.
   - **New lead (`leads.ts:81-104`):** `INSERT`s row with `next_followup_at = now + 1 hour`.
   - Appends a `lead_activities` row (`inbound` or `inbound_repeat`, `leads.ts:106-111`).
5. **AI Qualification (`src/lib/leads.ts:113-119,124-166`):** Synchronously runs `scoreLead(lead.id)` → re-fetches lead → calls Gemini `qualifyLead()` (`src/lib/gemini.ts:40-63`) → updates `track`, `score`, `temperature`, `est_value_ghs`, `ai_summary`, `ai_next_action`, `ai_reasons`, `ai_scored_at`, merged `tags` → inserts `ai_score` activity. AI errors are caught so the lead remains stored.
6. **Response:** Returns `{ ok: true, id: lead.id, isNew }` (`src/app/api/public/capture/route.ts:37`).

### (b) HoneyBot Lead
1. **Widget initialization (`public/honeybot.js:5-47`):** IIFE reads `data-api` from `document.currentScript`, loads or generates `hp_sid` in `localStorage`, reads `utm_campaign` from `location.search`, injects `<style>` and floating chat DOM directly into the host page.
2. **Chat turn request (`public/honeybot.js:52-66`):** On form submit, `POST`s `{ session_id, message, page_url, utm_campaign }` to `${API}/api/public/bot`.
3. **Rate limit, validation & history load (`src/app/api/public/bot/route.ts:20-30`):** Enforces `rateLimit("bot:" + clientIp(req), 20)` (20/min), validates `Body` (`session_id` 8–100 chars, `message` 1–1,000 chars), fetches existing `bot_conversations` by `session_id`, appends the user message, and retains the last 30 turns (`route.ts:30`).
4. **LLM reply & extraction (`src/app/api/public/bot/route.ts:32-42`):** Calls `honeyBotReply(history)` (`src/lib/gemini.ts:117-127`), which flattens history into `Visitor:`/`HoneyBot:` lines and returns Zod-validated `{ reply, capture, ready_to_hand_off }`. On failure, returns HTTP 200 with a WhatsApp fallback message without persisting the turn (`route.ts:35-40`).
5. **Lead capture (`src/app/api/public/bot/route.ts:45-67`):** Whenever `result.capture` contains `phone` or `email`, calls `upsertLead(...)` with `source: "honeybot"`, `message` (current turn only), full `transcript`, `utm_campaign`, and `{ score: result.ready_to_hand_off }`. Errors are logged and swallowed.
6. **Conversation persistence (`src/app/api/public/bot/route.ts:69-73`):** Updates existing `bot_conversations` row or inserts a new one with `{ session_id, messages, lead_id, page_url, updated_at }` and returns `{ reply, captured: Boolean(leadId) }`.

### (c) CSV Import
1. **Client upload (`src/app/(app)/import/page.tsx`, `src/components/ImportForm.tsx:11-33`):** Authenticated staff uploads a `.csv` (`File.text()`) or pastes raw CSV text, toggles "Score with AI during import", and invokes Server Action `importCsv(csv, scoreWithAi)`.
2. **Auth & parsing (`src/app/actions.ts:210-217`):** Verifies `staff()` → `requireStaff()`. Parses CSV with custom `parseCsv()` (`actions.ts:184-207`), lowercases/trims header row (`actions.ts:214`), and maps exact column names (`name`, `phone`, `email`, `company`, `location`, `interest`, `tags`).
3. **Row loop (`src/app/actions.ts:218-240`):** Slices `rows.slice(1, 1001)` (hard 1,000-row cap) and iterates **serially**. For each row, splits `tags` on `;`/`|`, prepends `"imported"`, and calls `upsertLead(..., { score: scoreWithAi && body.length <= 60 })`. Any thrown error increments `failed` silently (`actions.ts:237-239`).
4. **Revalidation & batch scoring:** Calls `revalidatePath("/", "layout")` and returns `{ ok: true, created, merged, failed, note }` (`actions.ts:241-248`). For imports > 60 rows, staff must use the Dashboard's "Score 25 unscored leads" button (`scoreUnscored()`, `src/app/actions.ts:252-262`).

---

## 3. Prioritized Findings

### P0 — Critical (Immediate Fix Required)

#### P0-1 · Official Embed Form Fails Validation (HTTP 400) and Silently Drops Leads Whenever UTM Params Are Absent
- **Category:** Bug / Data Loss
- **Files:** `src/app/(app)/embed/page.tsx:21-28`, `src/app/api/public/capture/route.ts:17-19,31-32`
- **Details:** The copy-paste form generated on `/embed` reads `utm_source: p.get('utm_source'), utm_medium: p.get('utm_medium'), utm_campaign: p.get('utm_campaign')` (`embed/page.tsx:25-26`). When a visitor arrives without all three UTM parameters in the URL, `URLSearchParams.get()` returns `null`, which `JSON.stringify` serializes as `"utm_source": null`. In `capture/route.ts:17-19`, those fields are typed as `z.string().max(100).optional()` (not `.nullish()`), so Zod rejects **every** organic submission with `400 {"error":"Invalid input"}`. Worse, `embed/page.tsx:22-28` ignores the HTTP response status and unconditionally replaces the form with `"Thank you! We will WhatsApp your guide shortly."`, causing 100% silent lead loss on non-UTM visits.
- **Recommendation:** Change optional fields in `capture/route.ts:7-19` to `.nullish()`, omit `null`/empty UTM keys in the embed snippet, and check `if (!res.ok)` before showing confirmation in `embed/page.tsx:22-28`.

#### P0-2 · Non-Atomic `upsertLead` Race Conditions and Phone/Email Cross-Collision Crashes
- **Category:** Race Condition / Data Integrity
- **Files:** `src/lib/leads.ts:53-104,124-157`, `supabase/schema.sql:61-62`
- **Details:** `upsertLead` performs a non-atomic `SELECT` by `phone` (`leads.ts:55`), `SELECT` by `email` (`leads.ts:59`), and then `UPDATE` (`leads.ts:78`) or `INSERT` (`leads.ts:83`), against unique indexes `leads_phone_uniq` and `leads_email_uniq` (`schema.sql:61-62`):
  1. **Concurrent inserts on the same phone or email** (e.g., form double-submit, HoneyBot rapid messages, concurrent CSV/webhook requests) both observe `existing === null`; the second `INSERT` crashes with Postgres `23505` unique violation (`leads.ts:102`).
  2. **Cross-record unique collision on `UPDATE`:** If Lead A exists with `phone = P` (no email) and Lead B exists with `email = E` (no phone), a submission with both `(P, E)` matches Lead A (`leads.ts:55`), sets `patch.email = E` (`leads.ts:73`), and crashes with `23505` on `leads_email_uniq` (`leads.ts:78-79`).
  3. **Lost updates:** Concurrent read-modify-write on `interest`, `message` (`leads.ts:75-76`), and `tags` (`leads.ts:152`) overwrites parallel changes.
- **Recommendation:** Move lead upsert/deduplication into a transactional Postgres RPC (`INSERT ... ON CONFLICT` with advisory/row locking and explicit handling of dual-key collisions), or retry on `23505` and check email uniqueness before patching `patch.email`/`patch.phone`.

#### P0-3 · Wildcard Pattern Injection via `.ilike("email", email)` Enables Lead Enumeration & Targeted Lead Takeover/Poisoning
- **Category:** Security / Bug
- **Files:** `src/lib/leads.ts:36-39,58-61`, `src/app/api/public/capture/route.ts:36-37`
- **Details:** `normaliseEmail()` (`leads.ts:38`) accepts `%` and `_` (`/^[^\s@]+@[^\s@]+\.[^\s@]+$/`). `upsertLead` then queries `leads` using `.ilike("email", email).maybeSingle()` (`leads.ts:59`) instead of exact equality (even though emails are already stored lowercased via `leads.ts:50,89`):
  1. **Security exploit:** An unauthenticated attacker posting `email: "%@targetcompany.com"` or `"a%@gmail.com"` to `/api/public/capture` uses SQL `ILIKE` wildcards to match an existing customer lead. When a single row matches, the endpoint returns `{ ok: true, id: "<victim-uuid>", isNew: false }` (`capture/route.ts:37`), confirming the customer exists, leaking their internal UUID, appending attacker-controlled `message`/`interest`, reopening `won`/`lost` deals, and triggering AI re-scoring on the victim's record.
  2. **Deduplication bug for legitimate users:** `_` is common in emails (`ama_mensah@example.com`), where `ILIKE` treats `_` as a single-character wildcard, falsely matching `ama.mensah@example.com` — or causing `.maybeSingle()` to error on multiple matches (which is silently ignored on line 59, treating the lead as new and crashing on `leads_email_uniq`).
- **Recommendation:** Use exact equality `.eq("email", email)` (since `normaliseEmail` already lowercases and `leads` should enforce lowercase via check constraint/trigger), or a Postgres RPC matching `lower(email) = lower($1)`.

#### P0-4 · Fail-Open `ADMIN_EMAILS`, Missing Middleware Admin Check, and Overly Permissive Authenticated RLS
- **Category:** Security (Authorization / Access Control)
- **Files:** `src/lib/supabase/server.ts:27-34`, `src/middleware.ts:29-36`, `src/app/actions.ts:19-27`, `supabase/schema.sql:115-120`
- **Details:**
  1. **Fail-open allowlist:** `isAdminEmail()` (`server.ts:33`) returns `true` when `ADMIN_EMAILS` is unset or blank (`allowed.length === 0 ? true : ...`). A deployment misconfiguration silently grants full admin access to **every** Supabase Auth account.
  2. **Middleware bypass of allowlist:** `middleware.ts:29-36` checks only `supabase.auth.getUser()` and never verifies `isAdminEmail()`. Any future `/api/*` route relying on middleware for authorization will allow non-admin authenticated users.
  3. **RLS bypasses `ADMIN_EMAILS`:** `schema.sql:116-119` grants `for all to authenticated using (true) with check (true)` on all four tables. Because `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` are public, any authenticated Supabase user (e.g., if public sign-ups are enabled or a non-admin user is added) can read, export, modify, or wipe the entire customer database directly via Supabase PostgREST, bypassing Next.js completely.
- **Recommendation:** Fail closed (`if (allowed.length === 0) return false;`), enforce `isAdminEmail()` in `middleware.ts` and `signIn()`, and restrict RLS policies to check an admin claim/allowlist table (or remove broad `authenticated` policies if all DB traffic stays strictly server-side via `supabaseAdmin()`).

#### P0-5 · Unauthenticated Public Endpoints Expose PII Enumeration Oracle, Lead Tampering, HoneyBot Session Hijacking, and Unbounded Gemini Cost Amplification
- **Category:** Security / Privacy (Act 843)
- **Files:** `src/app/api/public/capture/route.ts:27-40`, `src/app/api/public/bot/route.ts:9,20,28,45-73`, `src/lib/ratelimit.ts:3,16-18`, `src/lib/leads.ts:65-80`, `public/honeybot.js:8-12`
- **Details:**
  1. **Lead / PII enumeration oracle:** `capture/route.ts:37` returns `{ ok: true, id: lead.id, isNew }`. Any unauthenticated caller can probe arbitrary Ghanaian phone numbers or emails to determine whether a person is an existing Honey Palace customer (`isNew: false`) and harvest internal lead UUIDs.
  2. **Unauthenticated lead tampering & pipeline corruption:** Knowing only a phone number or email, any external caller to `/api/public/capture` or `/api/public/bot` can append arbitrary text to `interest`/`message`, **reopen `won`/`lost` leads back to `new`** (`leads.ts:77`), and overwrite AI scores/track/estimated value (`leads.ts:141-156`).
  3. **Trivially bypassable rate limiting & Gemini wallet drain:** `clientIp()` (`ratelimit.ts:16-18`) trusts the leftmost `x-forwarded-for` header (spoofable if not overwritten by a trusted proxy), and the in-memory `Map` (`ratelimit.ts:3`) resets across serverless cold starts and instances. Because CORS is browser-enforced only and neither route validates `Origin` or CAPTCHA/Turnstile, a script can flood `/api/public/capture` and `/api/public/bot` to trigger unlimited billable Gemini calls and fill Postgres.
  4. **HoneyBot session hijacking:** `session_id` is client-supplied (`min(8)`, `bot/route.ts:9`) and generated with weak `Math.random()` (`honeybot.js:10`) with no HMAC or ownership token. Anyone knowing or guessing a `session_id` can append messages to a victim's conversation (`bot/route.ts:28,70`) and coax Gemini into revealing PII (phone, email, name) from prior turns.
- **Recommendation:**
  - Return a uniform `{ ok: true }` from `/api/public/capture` (never expose `isNew` or `lead.id`).
  - Do not blindly reopen `won`/`lost` deals or overwrite AI fields from unauthenticated repeats; record a `lead_activities` event for staff review instead.
  - Replace in-memory rate limiting with distributed Redis/Upstash rate limiting using trusted platform IP headers (e.g., `x-real-ip` / `cf-connecting-ip`), add Turnstile/bot protection, and decouple AI scoring from synchronous public capture.
  - Generate `session_id` server-side with `crypto.randomUUID()` + signed token/cookie (or high-entropy `crypto.getRandomValues` token) and restrict session reads.

#### P0-6 · Prompt Injection Enables Violation of Brand Guardrails (Fake Discounts/Prices/Medical Claims) and Indirect Injection into Staff Drafts
- **Category:** Security / Business-Rule Compliance
- **Files:** `src/lib/gemini.ts:28-37,61,79-81,120-126`
- **Details:**
  - Untrusted visitor input is interpolated directly into Gemini prompts without structural separation or output verification:
    - `honeyBotReply` (`gemini.ts:125`) concatenates history as plain text (`Visitor: ...\nHoneyBot: ...`). A visitor can embed fake `HoneyBot:` turns or system-override instructions to make HoneyBot invent discounts, prices, or medical claims (violating core business rules), or force `capture` to target another phone/email.
    - `qualifyLead` (`gemini.ts:61`) and `draftFollowUp` (`gemini.ts:79-81`) ingest attacker-submitted `message`, `interest`, and `history` from public forms/chat. Indirect prompt injection can manipulate `score`/`est_value_ghs` or inject phishing URLs / unauthorized offers into AI-drafted WhatsApp/email messages that staff send to customers.
  - `QualificationSchema` (`gemini.ts:32`) allows unbounded `est_value_ghs` (`z.number().min(0)`), which can overflow Postgres `numeric(12,2)` (`schema.sql:42`) on manipulated or hallucinated outputs.
- **Recommendation:** Use structured multi-turn `contents` (`role: "user"` / `"model"`) in `@google/genai` instead of flat text transcripts; isolate untrusted fields inside XML/delimiters with explicit untrusted-data instructions; add post-generation guards (e.g., reject promo codes not in `PROMO_CODES`, cap `est_value_ghs` to realistic bounds, screen URLs/medical claims); pass Gemini `responseSchema` natively.

---

### P1 — High (Reliability, Privacy, and Integrity Defects)

#### P1-1 · HoneyBot Concurrent Message Race Condition Causes Lost History & Silent Insert Failures
- **Category:** Race Condition / Missing Error Handling
- **Files:** `src/app/api/public/bot/route.ts:28-30,69-71`, `public/honeybot.js:52-66`, `supabase/schema.sql:81`
- **Details:** `honeybot.js:52-66` does not disable the input or Send button while a request is in flight. If a visitor sends two messages back-to-back while Gemini (`honeyBotReply` + `scoreLead`) is running (2–10s):
  - On a new `session_id`, both requests see `convo === null` (`bot/route.ts:28`) and both run `INSERT` (`bot/route.ts:71`); the second fails on `bot_conversations.session_id unique` (`schema.sql:81`), and because `bot/route.ts:70-71` ignores `{ error }`, the failure is completely silent.
  - On an existing session, both read stale `messages` and the slower write overwrites the faster write's turns.
- **Recommendation:** Lock the widget input while a request is pending, check `{ error }` on DB operations, and use an atomic Postgres upsert/append function for `bot_conversations`.

#### P1-2 · HoneyBot Re-Runs `upsertLead` and `scoreLead` on Every Turn After Contact Info Is Shared
- **Category:** Bug / Cost & Data Corruption
- **Files:** `src/app/api/public/bot/route.ts:45-67`, `src/lib/leads.ts:75-76,106-111`
- **Details:** Because Gemini receives the full conversation transcript on each turn, once a visitor provides a phone number or email, Gemini continues returning `capture: { phone, interest, ... }` on every subsequent message. `bot/route.ts:46-62` therefore invokes `upsertLead` on **every** turn thereafter:
  - Repeatedly concatenates `cap.interest` onto `leads.interest` (`"25L jerrycan | 25L jerrycan | 25L jerrycan"`, `leads.ts:75`).
  - Appends trivial chat replies (`"thanks"`, `"ok"`) into `leads.message` separated by `\n---\n` (`leads.ts:76`).
  - Spams `inbound_repeat` and `ai_score` timeline entries and burns an extra Gemini `scoreLead` call on every turn while `ready_to_hand_off` remains `true`.
- **Recommendation:** Deduplicate/skip redundant `upsertLead` calls once `convo.lead_id` is set unless new non-empty fields or a handoff transition occurred; avoid appending duplicate `interest` tokens.

#### P1-3 · Unchecked Supabase `{ error }` Returns Across Server Actions, Pages, and Public Routes
- **Category:** Missing Error Handling
- **Files:** `src/lib/leads.ts:55,59,106-111,159-164`, `src/app/api/public/bot/route.ts:28,70-71`, `src/app/actions.ts:48,66-72,79,85,92,98-104,121,130,132,153,163,169,255`, `src/app/(app)/page.tsx:8`, `src/app/(app)/pipeline/page.tsx:7`, `src/app/(app)/leads/page.tsx:18`, `src/app/(app)/leads/[id]/page.tsx:10-13`
- **Details:** `@supabase/supabase-js` returns `{ data, error }` rather than throwing on database errors. Across the repo, `{ error }` is routinely ignored:
  - `leads.ts:55,59`: A transient lookup error makes `existing = null`, causing a duplicate insert attempt instead of aborting cleanly.
  - `actions.ts`: `moveStage`, `addNote`, `setFollowup`, `logContact`, `deleteLead`, and activity inserts never inspect `{ error }`; failed writes return success to the UI.
  - `leads/page.tsx:18` and `leads/[id]/page.tsx:10`: Invalid filter enums or invalid UUIDs trigger Postgres `22P02` errors that silently render as `"No leads match."` or `404`.
- **Recommendation:** Check and handle `error` on every Supabase call (throwing or returning structured error states to UI components).

#### P1-4 · Ghana Data Protection Act (Act 843) Gaps: Raw PII in Logs, Orphaned Transcripts on Delete, Excessive LLM PII, and Internal Error Leakage
- **Category:** Security / Privacy (Act 843)
- **Files:** `src/lib/leads.ts:117,129-139`, `src/app/api/public/bot/route.ts:36,65`, `src/app/api/public/capture/route.ts:39`, `supabase/schema.sql:82`, `src/app/actions.ts:119-124`
- **Details:**
  1. **PII in server logs:** `console.error("AI scoring failed", e)` (`leads.ts:117`) and `console.error("Bot lead capture failed", e)` (`bot/route.ts:65`) log raw Supabase/Postgres error objects (whose `details` field prints colliding values like `Key (phone)=(233501234567) already exists`) and raw Zod/Gemini errors.
  2. **Incomplete right-to-erasure:** `deleteLead()` (`actions.ts:121`) deletes the row in `leads` (cascading `lead_activities`), but `bot_conversations.lead_id` is `ON DELETE SET NULL` (`schema.sql:82`). Full HoneyBot chat transcripts containing customer name, phone, and email remain orphaned in `bot_conversations` indefinitely.
  3. **Unnecessary PII sent to Gemini:** `scoreLead()` (`leads.ts:129-139`) transmits raw `phone` and `email` to Gemini even though scoring only checks reachability (`has_phone`, `has_email`).
  4. **Internal error exposure:** `capture/route.ts:39` returns raw `e.message` to unauthenticated callers (can expose Postgres constraint names or `"Supabase env vars are missing"`).
- **Recommendation:** Log sanitized error codes/messages without PII; delete or anonymize linked `bot_conversations` in `deleteLead()` (or change FK to `ON DELETE CASCADE`); pass reachability booleans instead of raw phone/email to `qualifyLead()`; return generic 400/500 messages from `/api/public/capture`.

#### P1-5 · `normalisePhone` Fails on Common Ghana & Multi-Number Formats, Breaking Deduplication and WhatsApp Links
- **Category:** Bug / Data Integrity
- **Files:** `src/lib/leads.ts:21-34`
- **Details:**
  - `+233 024 400 0000` / `2330244000000` (very common Ghanaian entry with trunk `0` after country code) takes the `d.startsWith("233")` branch (`leads.ts:26-27`) and stays 13 digits (`2330244000000`), failing to dedupe against `0244000000` (`233244000000`) and producing broken `wa.me/2330244000000` links.
  - Truncated or overlong `233` numbers (10, 11, 13–15 digits) pass `/^\d{10,15}$/` (`leads.ts:33`) instead of enforcing Ghana's 12-digit format (`233` + 9 digits).
  - Local numbers with a typo (e.g., 11 digits starting with `0`) skip `d.length === 10` (`leads.ts:28`) and pass raw `0...` through line 33, breaking `wa.me/` and `sms:+`.
  - Multiple numbers in one CSV cell (`"0502606270 / +233554548978"`) retain an interior `+` after `replace(/[^\d+]/g, "")` (`leads.ts:23`), causing `/^\d{10,15}$/` to fail and silently dropping both numbers.
  - 9-digit foreign numbers silently get `233` prepended (`leads.ts:30-32`).
- **Recommendation:** Handle `^2330(\d{9})$` → `233$1`, validate Ghana `233` numbers as strictly 12 digits (`^233[2-5]\d{8}$` or `^233\d{9}$`), split multi-number CSV cells before stripping non-digits, and add unit tests covering real CRM phone formats.

#### P1-6 · CSV Import Has UTF-8 BOM Header Bug, Silent Row Truncation, Dropped Tags on Merge, and Timeout Risk
- **Category:** Bug / Missing Error Handling
- **Files:** `src/app/actions.ts:184-249`, `src/lib/leads.ts:65-80`, `src/components/ImportForm.tsx:14,22`
- **Details:**
  1. **UTF-8 BOM breaks column 1:** Excel-exported UTF-8 CSVs begin with `\uFEFF`. `actions.ts:214` does not strip the BOM, so `"name"` becomes `"\uFEFFname"`, `header.indexOf("name")` returns `-1`, and **every row's `name` is silently dropped**.
  2. **Tags silently discarded on merged leads:** `upsertLead`'s `if (existing)` branch (`leads.ts:65-80`) never merges `input.tags` (unlike the `else` insert branch at line 97), so `["imported", ...tags]` from `actions.ts:232` is dropped whenever an imported contact already exists.
  3. **Silent truncation & swallowed errors:** Rows beyond 1,000 are silently dropped (`actions.ts:219`) with no warning returned; `catch { failed++; }` (`actions.ts:237-239`) hides row numbers and failure reasons.
  4. **Timeout & payload limit:** Up to 1,000 sequential rows × 3–4 DB round-trips (plus up to 60 sequential Gemini calls when `scoreWithAi` is checked) will exceed standard serverless execution timeouts (10s–60s), and large pasted CSVs can hit Next.js's 1 MB default Server Action payload limit (with no `try/catch` in `ImportForm.tsx:22`).
- **Recommendation:** Strip leading `\uFEFF` before `parseCsv`; merge `input.tags` on `existing` leads; report truncated row counts and per-row error reasons (sanitized of PII); batch DB upserts and process large imports in chunks.

#### P1-7 · `LeadTools` Sends Wrong Channel and Logs Unsent Contacts; Server Actions Lack Runtime Input Validation
- **Category:** Bug / Input Validation
- **Files:** `src/components/LeadTools.tsx:13-23,56,64-73`, `src/app/actions.ts:36-158`
- **Details:**
  - In `LeadTools.tsx:13-23`, selecting `email` on a phone-only lead falls into `else if (phone)` (`line 19`), unexpectedly opening **WhatsApp** while logging `"Contacted via email"`. If a lead has **neither** phone nor email, nothing opens yet `logContact(id, channel)` (`line 22`) still marks the lead `contacted`, updates `last_contacted_at`, and schedules a 3-day follow-up.
  - `navigator.clipboard.writeText(draft.body)` (`LeadTools.tsx:56`) has no `.catch()`, throwing an unhandled rejection if clipboard permissions fail.
  - Server Actions (`actions.ts:36-158`) are callable HTTP POST endpoints once authenticated, yet lack Zod runtime validation: `setFollowup` does not validate `whenIso` or UUID `id`; `addNote` has no length limit; `logContact` accepts any `channel` string; `draftMessage` does not validate `channel` at runtime and omits `author: user.email` when logging `message_drafted` (`actions.ts:153`); `createLead` does not validate `source` and throws uncaught validation errors into the global error boundary instead of returning form errors.
- **Recommendation:** Disable channel options unavailable for a lead and guard `send()` before calling `logContact()`; validate all Server Action parameters with Zod and return typed error objects for UI feedback.

#### P1-8 · `scoreUnscored()` Reports Wrong `remaining` Count, Risks Timeouts, and Loops Infinitely on Failing Leads
- **Category:** Bug / Reliability
- **Files:** `src/app/actions.ts:252-262`, `src/components/BriefingButton.tsx:15-36`
- **Details:**
  - `actions.ts:255` fetches at most 25 unscored leads; `actions.ts:261` returns `remaining: Math.max(0, (data?.length || 0) - done)`, which only counts **failures inside that batch of 25**, not total remaining unscored leads in the DB.
  - Running 25 sequential Gemini API calls in one Server Action (~50–100s) risks serverless timeouts.
  - Leads that persistently fail `scoreLead()` keep `ai_scored_at = null` and are re-selected on every batch run indefinitely.
  - `BriefingButton.tsx:16-33` lacks `try/catch` around `getBriefing()` / `scoreUnscored()`, and displays `"Refresh to see updates."` (`line 31`) despite `revalidatePath` already running.
- **Recommendation:** Limit batch size (e.g., 5–10 with bounded concurrency), query total remaining count separately, track `ai_score_error`/`ai_score_attempts` so poison leads don't stall the queue, and wrap client transitions in error handling.

#### P1-9 · Unvalidated `X-Forwarded-Host` / `Host` Reflection in `/embed` Snippets
- **Category:** Security
- **Files:** `src/app/(app)/embed/page.tsx:4-9`
- **Details:** `embed/page.tsx:5-7` constructs `base = ${proto}://${host}` directly from `x-forwarded-host` / `host` / `x-forwarded-proto` headers and interpolates it into `<script src="${base}/honeybot.js">` and `fetch('${base}/api/public/capture')`. If deployed behind a proxy that passes untrusted forwarded headers, an attacker could manipulate the generated snippet URLs.
- **Recommendation:** Read `base` from an explicit `NEXT_PUBLIC_APP_URL` environment variable (falling back safely to a validated hostname).

---

### P2 — Medium / Low (Scalability, Hardening, UX & Maintainability)

#### P2-1 · Schema Gaps: Non-Idempotent Seed Templates, Unused Table, Missing Index & Trigger
- **Category:** Bug / Database Hygiene
- **Files:** `supabase/schema.sql:77-95,101-103,123-132`, `src/app/(app)/leads/[id]/page.tsx:13`
- **Details:**
  - `message_templates` has no unique constraint on `name`, so `on conflict do nothing` (`schema.sql:132`) does nothing — re-running `schema.sql` inserts duplicate templates every time. The table is also never queried by the app.
  - `bot_conversations` lacks an index on `(lead_id, updated_at desc)` despite `leads/[id]/page.tsx:13` filtering and sorting by those columns, and lacks a `set_updated_at()` trigger (only `leads` has one, `schema.sql:101-103`).
- **Recommendation:** Add a unique constraint on `message_templates(name)` (or wire/remove the unused table), add `idx_bot_conversations_lead_updated`, and attach `set_updated_at()` to `bot_conversations`.

#### P2-2 · Hard-Capped In-Memory Aggregations & Unpaginated Queries Silently Skew Stats
- **Category:** Scalability / Bug
- **Files:** `src/app/(app)/page.tsx:8-12`, `src/app/(app)/pipeline/page.tsx:7-11,26`, `src/app/(app)/leads/page.tsx:10-17`, `src/app/actions.ts:169`
- **Details:**
  - Dashboard (`page.tsx:8-12`) fetches up to 5,000 rows into Node memory to compute KPIs; totals silently undercount past 5,000 leads.
  - `getBriefing()` (`actions.ts:169`) runs `.select("stage,track,temperature")` with **no `.limit()`**, hitting PostgREST's default 1,000-row cap and feeding truncated stats to Gemini.
  - `/leads` (`leads/page.tsx:10`) hard-caps at 300 rows with no pagination; its search sanitizer (`line 15`) strips `[%,()]` but leaves PostgREST wildcard `*` and does not validate `track`/`stage`/`temp` against enum allowlists before querying (`lines 11-13`).
- **Recommendation:** Use Postgres RPC/SQL aggregate queries for dashboard KPIs and briefing stats, validate query params against enum sets, and add pagination to `/leads`.

#### P2-3 · `public/honeybot.js` Client-Side Fragility, Storage Crash, and Accessibility Gaps
- **Category:** Bug / UX
- **Files:** `public/honeybot.js:6-37,47-66`
- **Details:**
  - `localStorage.getItem`/`setItem` (`honeybot.js:8-12`) is not wrapped in `try/catch`; in privacy modes or blocked third-party storage contexts, this throws and prevents the widget from mounting.
  - `document.currentScript` (`honeybot.js:6-7`) is `null` if loaded asynchronously/via module bundler, causing `API` to become `""` and POSTing to the storefront's own origin (404).
  - Input `#hpb-i` (`line 35`) lacks `maxlength="1000"` matching `bot/route.ts:10`, so long messages fail with HTTP 400 and display a generic WhatsApp fallback without preserving the text.
  - Global CSS injection (`lines 16-26`) without Shadow DOM risks style collisions with storefront themes; missing `role="dialog"`, `aria-label`, close button, and `Escape` handler; conversation history is not rehydrated across page navigations even though `hp_sid` persists.
- **Recommendation:** Wrap `localStorage` in `try/catch` with in-memory fallback, isolate styles via Shadow DOM, add `maxlength="1000"` + in-flight disable + ARIA attributes, and support fallback script lookup by `src` or `data-api`.

#### P2-4 · Gemini Integration Resilience & Unused `PROMO_CODES` Constant
- **Category:** Reliability / Maintainability
- **Files:** `src/lib/gemini.ts:17-37,58,76`, `src/lib/knowledge.ts:52`
- **Details:**
  - `generateJson()` (`gemini.ts:17-25`) has no request timeout (`AbortSignal`) or transient 429/503 retry, and its fence-stripper (`/^```json\s*|```$/g`, `line 23`) misses uppercase ` ```JSON ` or bare ` ``` ` blocks.
  - `QualificationSchema` (`gemini.ts:28-37`) does not enforce consistency between `score` and `temperature` (`hot >= 70, warm 40-69, cold < 40`, `line 58`).
  - `PROMO_CODES` exported in `knowledge.ts:52` is unused; `gemini.ts:76` duplicates the codes as a literal string.
- **Recommendation:** Derive `temperature` deterministically from `score` in code (or validate with `.refine()`), pass `responseSchema` to `@google/genai`, add timeout/backoff, and interpolate `PROMO_CODES` from `knowledge.ts`.

#### P2-5 · Configuration, Security Headers, Build-Time Guards, and Dependency Advisories
- **Category:** Security / Ops Hygiene
- **Files:** `src/lib/supabase/admin.ts:5`, `next.config.mjs:2-16`, `.gitignore:3-4`, `.env.example:17`, `package.json:15,18`, `package-lock.json`, `src/app/actions.ts:10,19-27`, `src/lib/format.ts:8-9`, `src/app/(app)/leads/[id]/page.tsx:27`, `src/components/StageSelect.tsx:13-17`
- **Details:**
  - `src/lib/supabase/admin.ts` relies on a comment instead of `import "server-only"` to prevent accidental client-bundle import of `SUPABASE_SERVICE_ROLE_KEY`.
  - `next.config.mjs:9` supports only a single `STOREFRONT_ORIGIN` (cannot serve both apex `thehoneypalaceafrica.com` and `www.thehoneypalaceafrica.com` simultaneously) and sets no defensive headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `CSP`).
  - `.gitignore:3-4` ignores `.env` and `.env.local` but misses `.env.*.local` (e.g., `.env.production.local`).
  - `.env.example:17` declares `NEXT_PUBLIC_SALES_WHATSAPP`, which is never read anywhere (`+233 50 260 6270` is hardcoded in `knowledge.ts:19`, `bot/route.ts:38`, and `honeybot.js:65-66`).
  - `package.json:15` allows `"next": "^15.1.0"` (versions `<15.2.3` are vulnerable to CVE-2025-29927 middleware bypass; the lockfile currently resolves safe `15.5.29`, though `npm audit --omit=dev` flags 2 high advisories in transitive `postcss` via `next` and `zod <4.6.6` GHSA-mrhx-c7xc-m3w5).
  - `actions.ts:19-27`: `signIn` does not check `isAdminEmail`, causing non-admin authenticated users to bounce from `/` back to `/login` with no error message while remaining signed in.
  - `format.ts:8-9`: `when()` omits `timeZone: "Africa/Accra"`, rendering server-side timestamps in host timezone instead of Ghana time (UTC).
  - `leads/[id]/page.tsx:27`: `target="_blank"` omits `rel="noopener noreferrer"`; `StageSelect.tsx:16` has no error handling on failed stage transitions; `actions.ts:10` duplicates `STAGES` from `format.ts:14`.

---

## 4. Findings Summary Table

| ID | Severity | Category | Primary File(s) |
| --- | --- | --- | --- |
| **P0-1** | P0 | Bug / Data Loss | `src/app/(app)/embed/page.tsx:21-28`, `src/app/api/public/capture/route.ts:17-19` |
| **P0-2** | P0 | Race Condition | `src/lib/leads.ts:53-104,124-157`, `supabase/schema.sql:61-62` |
| **P0-3** | P0 | Security / Bug | `src/lib/leads.ts:36-39,58-61`, `src/app/api/public/capture/route.ts:36-37` |
| **P0-4** | P0 | Security (AuthZ) | `src/lib/supabase/server.ts:27-34`, `src/middleware.ts:29-36`, `supabase/schema.sql:115-120` |
| **P0-5** | P0 | Security / Privacy | `src/app/api/public/capture/route.ts:27-40`, `src/app/api/public/bot/route.ts:9,20,28,45-73`, `src/lib/ratelimit.ts:3,16-18` |
| **P0-6** | P0 | Security (AI) | `src/lib/gemini.ts:28-37,61,79-81,120-126` |
| **P1-1** | P1 | Race Condition | `src/app/api/public/bot/route.ts:28-30,69-71`, `public/honeybot.js:52-66` |
| **P1-2** | P1 | Bug / Cost | `src/app/api/public/bot/route.ts:45-67`, `src/lib/leads.ts:75-76,106-111` |
| **P1-3** | P1 | Error Handling | `src/lib/leads.ts:55,59,106,159`, `src/app/actions.ts:48-255`, `src/app/(app)/*/page.tsx` |
| **P1-4** | P1 | Privacy (Act 843) | `src/lib/leads.ts:117,129-139`, `src/app/api/public/bot/route.ts:36,65`, `src/app/api/public/capture/route.ts:39`, `supabase/schema.sql:82` |
| **P1-5** | P1 | Bug | `src/lib/leads.ts:21-34` |
| **P1-6** | P1 | Bug / Error Handling | `src/app/actions.ts:184-249`, `src/lib/leads.ts:65-80`, `src/components/ImportForm.tsx:14,22` |
| **P1-7** | P1 | Bug / Validation | `src/components/LeadTools.tsx:13-23,56`, `src/app/actions.ts:36-158` |
| **P1-8** | P1 | Bug / Reliability | `src/app/actions.ts:252-262`, `src/components/BriefingButton.tsx:15-36` |
| **P1-9** | P1 | Security | `src/app/(app)/embed/page.tsx:4-9` |
| **P2-1** | P2 | Database Hygiene | `supabase/schema.sql:77-103,123-132`, `src/app/(app)/leads/[id]/page.tsx:13` |
| **P2-2** | P2 | Scalability / Bug | `src/app/(app)/page.tsx:8-12`, `src/app/(app)/pipeline/page.tsx:7-11`, `src/app/(app)/leads/page.tsx:10-17`, `src/app/actions.ts:169` |
| **P2-3** | P2 | Bug / UX | `public/honeybot.js:6-37,47-66` |
| **P2-4** | P2 | Reliability | `src/lib/gemini.ts:17-37,58,76`, `src/lib/knowledge.ts:52` |
| **P2-5** | P2 | Hardening / Ops | `src/lib/supabase/admin.ts:5`, `next.config.mjs:2-16`, `.gitignore:3-4`, `.env.example:17`, `package.json:15,18`, `src/lib/format.ts:8-9` |
