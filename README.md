# Honey Palace Leads

AI-driven lead generation and management for The Honey Palace Africa.
Next.js 15 · Supabase (Postgres + Auth) · Gemini.

## What it does

- **Capture**: `HoneyBot` chat widget + `/api/public/capture` for forms, QR refill pages, expo sign-ups, lead magnets.
- **Dedupe**: leads merge by phone (normalised to 233…) then email.
- **AI qualification (Gemini)**: classifies each lead into one of your 4 tracks, scores 0-100, hot/warm/cold, estimates GHS value, gives a next action. Prompts are grounded in the facts from your dossier (`src/lib/knowledge.ts`).
- **Pipeline**: new → contacted → qualified → quoted → won/lost, kanban, timeline, follow-up dates, overdue tracking.
- **AI follow-up writer**: WhatsApp / SMS / email drafts per lead; one click opens WhatsApp/SMS/mail and logs the contact.
- **Daily AI briefing** and batch scoring of unscored leads.
- **CSV import** for your existing 358 contacts.

## Setup

1. Create a Supabase project, then log in and link it with the Supabase CLI (no global install required):
   ```bash
   npx --yes supabase login
   npx --yes supabase link --project-ref <YOUR-PROJECT-REF>
   ```
2. Push the versioned schema migrations (`supabase/migrations/`) to your linked Supabase project:
   ```bash
   npm run db:push
   ```
   To preview pending migrations first without applying them:
   ```bash
   npm run db:push -- --dry-run
   ```
3. *(Optional — dev/demo)* Load 12 fictional Ghanaian demo leads across all 4 tracks and all 6 pipeline stages (`supabase/seed.sql`, idempotent):
   ```bash
   npm run db:seed
   ```
   *(For local Supabase development with Docker, `npx --yes supabase db reset` applies all migrations in `supabase/migrations/` and automatically executes `supabase/seed.sql` via `supabase/config.toml`.)*
4. Supabase → Authentication: **disable public sign-ups**, then invite/create your staff users (Auth → Users → Add user).
5. Copy `.env.example` to `.env.local` and fill in the Supabase keys, `GEMINI_API_KEY` (from aistudio.google.com/apikey) and `ADMIN_EMAILS`.
6. `npm install && npm run dev` → http://localhost:3000 — sign in and verify the seeded demo leads appear on the dashboard (or import your contacts on the **Import contacts** page and click **Score unscored leads**).
7. Open **Capture & embed** and paste the HoneyBot script and form on thehoneypalaceafrica.com. Set `STOREFRONT_ORIGIN`.

Deploy anywhere that runs Next.js (Vercel is simplest); set the same env vars there.

## Security notes

- `SUPABASE_SERVICE_ROLE_KEY` is server-only; the browser never sees it. RLS is on for every table.
- The dashboard is behind Supabase Auth + an `ADMIN_EMAILS` allowlist.
- Public endpoints are rate-limited (in-memory per instance; swap for Upstash/Redis if you scale to several instances) and have a honeypot field.
- Customer data is personal data: keep the Supabase project private and don't paste exports into shared tools.

## Not built yet (good next steps)

- Phase 2–4 platform roadmap in [docs/INTEGRATION_PLAN.md](file:///Users/khatayon/Leads-Hub/docs/INTEGRATION_PLAN.md) (outreach domain warm-up/rotation, reply classification, social/email campaign builder, automated weekly reports).

## Phase 1 Marketing Platform Additions

- **Audit & Integration Plan:** [docs/MVP_AUDIT.md](file:///Users/khatayon/Leads-Hub/docs/MVP_AUDIT.md) and [docs/INTEGRATION_PLAN.md](file:///Users/khatayon/Leads-Hub/docs/INTEGRATION_PLAN.md).
- **Mandatory Human Approval Gate (`/approvals`):** All bot drafts enter `drafts` (`pending`), are scanned against Knowledge Base `never_say` rules, and require recorded human approval/edit before sending. Optional Slack (`SLACK_APPROVAL_WEBHOOK_URL`) and Telegram (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_APPROVAL_CHAT_ID`) one-click approval links supported.
- **Versioned Knowledge Base (`/knowledge`):** Editable, versioned brand voice, offer, objection, and Never-Say rules stored in `knowledge_base`.
- **AI Agent Team & Spend Caps (`/bots`):** Single Claude wrapper ([src/modules/ai/claude.ts](file:///Users/khatayon/Leads-Hub/src/modules/ai/claude.ts)) with per-bot & global monthly spend caps (`AI_MONTHLY_SPEND_CAP_USD=50`), least-privilege tool lists, and Lead Researcher pilot.
- **Background Worker & Events:** Postgres idempotent job queue (`background_jobs`) drained via `POST /api/cron/worker` (protected by `CRON_SECRET`), plus internal event bus (`domain_events`).
- **Verification & Tests:**
  ```bash
  npm run typecheck
  npm test            # Vitest suite (unit, integration, Phase 1-2 & E2E QA)
  npm run test:ai     # Gemini resilience & prompt-injection tests
  npm run build       # Next.js 15 production build
  ```

## Phase 2 Outreach Engine Additions

- **Outreach Control & Deliverability (`/outreach`):**
  - Separate outreach sending domain & warm-up mailbox rotation (`outreach_mailboxes`), hard-blocking apex `thehoneypalaceafrica.com`.
  - Auto-pauses mailboxes if hard bounce rate exceeds 8% or spam complaint rate exceeds 0.5% (after >= 10 sends).
  - Pre-flight spam score heuristic (`scoreMessageSpam`) + Knowledge Base Never-Say guardrail before drafts reach approvers.
- **Code-Level Mandatory Approval Gate & Messaging Adapters (`src/modules/messaging/adapter.ts`):**
  - Unified `send(draft)` / `receive(webhook)` / `verify_recipient(address)` interface for Email, SMS, WhatsApp, Telegram (`/api/webhooks/telegram`), LinkedIn (export task), and Slack.
  - Enforces recorded `reviewer_id` & `reviewed_at` on `drafts`, suppression checks, 07:00–20:00 recipient timezone send windows, and daily channel caps (`OUTREACH_DAILY_CAP_*`), with `OUTREACH_DRY_RUN=true` dry-run support.
- **Approval-Gated Sequences & Reply Classification (`src/modules/outreach/replies.ts`):**
  - Sequence steps generate `pending` drafts first (`require_approval = true`), dispatch only after human approval, and automatically halt on reply, unsubscribe, or bounce/complaint.
  - Inbound replies are classified (`interested`, `not_now`, `wrong_person`, `unsubscribe`, `out_of_office`, `other`) with staff override in `/outreach` and a KB-grounded suggested reply queued in `/approvals`.
- **Outreach Drafter Bot:** Generates personalized 1:1 outreach drafts into `/approvals` (subject to monthly Claude spend caps) and never auto-sends.

## Phase 3 Content, Social & Automation Additions

- **Content Studio & Social Inbox (`/content`):**
  - Content Writer bot (`runContentWriterBot`) repurposes updates across LinkedIn, X, Facebook, Instagram, Blog & Newsletter into `pending` drafts + `content_items` calendar entries.
  - Publishing (`publishApprovedContentItem`) enforces `assertDraftApprovedForSend()` at the code level — unapproved items cannot publish. Supports `SOCIAL_PUBLISH_DRY_RUN=true`.
  - Social Inbox ingests comments/DMs/mentions and queues KB-grounded reply drafts in `/approvals`.
- **Email Campaigns, Dynamic Segments & A/B Testing (`/campaigns`):**
  - Block-based newsletter builder, dynamic segment evaluator, behaviour-triggered drafts (`email_opened`, `email_clicked`, `pricing_visited`, `form_abandoned`), and A/B test winner selector (`evaluateCampaignAbWinner`).
  - Strictly enforces `marketing_consent === true` and `suppression_list` before every campaign send.
- **Landing Pages Builder, Lead Magnets & Consent Tracking (`/pages` & `/lp/[slug]`):**
  - Publish dynamic lead-magnet funnels at `/lp/[slug]` with automatic transactional lead-magnet delivery, exit-intent offers, and SEO keyword suggestions.
  - Visitor tracking (`/api/public/track`) is strictly consent-gated (`consent_granted: true` required).
- **Visual Automation Workflows (`/workflows` & `/api/webhooks/automation`):**
  - Trigger → Condition → Action builder with immutable version history (`workflow_versions`), instant pause toggles, backoff retry queue (`retryDueWorkflowRuns`), and HMAC-authenticated Zapier/n8n/Make webhooks.

## Phase 4 Analytics, Conversion & Scale Additions

- **Automated Weekly & Monthly Analyst Reports (`/reports` & `/api/reports/[id]/export`):**
  - Reconciles funnel (`new` → `contacted` → `replied` → `meeting` → `proposal` → `won`), revenue, AI spend (`bot_runs`), CPL/CAC, channel ROI, social posts, and web events directly from raw tables.
  - Exportable to **CSV**, **Excel (`.xls`)**, and **print-ready PDF**, with automated Slack & Telegram weekly delivery (`0 7 * * 1` Africa/Accra).
- **Meetings, Calendar Sync, E-Sign & Paystack / Mobile Money (`/meetings`, `/book/[slug]`, `/proposal/[token]`):**
  - Public booking auto-moves leads to `meeting`, halts remaining nurture sequences, generates pre-call handoff notes, and creates Google/Outlook calendar links + `.ics` files, with automated 24h & 1h reminders.
  - Pro-forma quotes support e-signature links (`/proposal/[token]`) and live or dry-run Paystack / Mobile Money payment links (`PAYSTACK_SECRET_KEY`) + `/api/webhooks/paystack` auto-win reconciliation.
- **Workspaces, White-Labelling, Multilingual & Public API (`/settings`, `/api/v1/*`, [docs/API.md](file:///Users/khatayon/Leads-Hub/docs/API.md)):**
  - Admin-only scoped SHA-256 API keys (`leads:read`, `leads:write`, `reports:read`), multi-workspace brand settings, and `en`/`tw`/`pcm`/`fr` localization helpers.
