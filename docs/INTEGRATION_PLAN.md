# Phase 0 — Platform Integration Plan

This plan maps every module, component, and table in the **Marketing & Lead Generation Platform Specification** onto the existing **Honey Palace Leads** MVP (`Next.js 15 App Router + TypeScript + Supabase Postgres + Vercel Schedules + JICM Coms Monochrome UI`), strictly following **Extend, Don't Rewrite**.

---

## 1. Architectural Integration Strategy

| Core Component | Decision | How It Integrates Without Rewriting |
|---|---|---|
| **Web & API Runtime** | **Reuse** | Stay on Next.js 15 App Router (`src/app/(app)/*` dashboard, `src/app/actions.ts` Server Actions, `src/app/api/*` route handlers) and the monochrome CSS system ([src/app/globals.css](file:///Users/khatayon/Leads-Hub/src/app/globals.css)). Organize new domain logic into clean module folders under `src/modules/<module>/` while keeping existing `src/lib/*` imports working cleanly. |
| **Database & Migrations** | **Reuse & Extend** | Continue additive, idempotent SQL migrations under `supabase/migrations/` (`20260101000018+`), enforcing strict RLS and zero `anon`/`PUBLIC` grants on every new table. |
| **Job Queue & Scheduler** | **Extend** | Avoid forcing an external Redis server on Vercel. Build a **Postgres-backed idempotent job queue** (`background_jobs` table with `idempotency_key`, `status`, `attempts`, `max_attempts`, `run_at`, `locked_at`, `last_error`) drained by a Vercel Schedule (`POST /api/cron/worker`, every 1–5 min on Pro or 15 min on Hobby) alongside existing schedules (`nurture-sequences`, `firestore-sync`, plus new `lead-researcher`, `weekly-report`). Cleanly swappable to Vercel Queues later without changing callers. |
| **Internal Event Bus** | **New** | Create `src/modules/events/bus.ts` (typed async dispatcher + `domain_events` audit/outbox log) emitting `lead.created`, `lead.scored`, `draft.created`, `draft.approved`, `draft.rejected`, `message.sent`, `reply.received`, `stage.changed`, `meeting.booked`. |
| **AI Service Wrapper (Claude)** | **New (Coexists with Gemini)** | Create `src/modules/ai/claude.ts` using `@anthropic-ai/sdk` (single wrapper, zero scattered calls), reading `ANTHROPIC_API_KEY` (or Bedrock config), configurable model tiers (`haiku` / `sonnet` / `opus`), DB-versioned prompt templates (`prompt_templates`), prompt-injection wrapping (reusing patterns from [src/lib/gemini.ts](file:///Users/khatayon/Leads-Hub/src/lib/gemini.ts)), and hard per-bot + global monthly USD spend caps (`ai_spend_settings` + `bot_runs` + `ai_calls`). Keep existing Gemini module working for backward compatibility or route behind a provider flag once verified. |
| **Messaging Adapter Interface** | **Extend** | Create `src/modules/messaging/adapter.ts` implementing `send(draft) -> result`, `receive(webhook) -> normalized_message`, `verify_recipient(address) -> status`. Wrap existing [sms.ts](file:///Users/khatayon/Leads-Hub/src/lib/sms.ts), [email.ts](file:///Users/khatayon/Leads-Hub/src/lib/email.ts), and [whatsapp.ts](file:///Users/khatayon/Leads-Hub/src/lib/whatsapp.ts) as adapters; add **separate outreach domain/mailbox config** (`outreach_mailboxes`), plus new **Telegram**, **Slack** (internal approvals), and **LinkedIn (draft/export)** adapters. |
| **Approval Gate Service** | **New (Mandatory Enforcement)** | Create `src/modules/approvals/` (`drafts` table). Enforce at the **code level** inside the Messaging Adapter dispatcher and Content Publisher that **no outbound message or post can transition to `sent`/`published` without a valid `draft_id` with `status IN ('approved', 'edited')`, non-null `reviewer_id`, and `reviewed_at`**. Update sequence execution so due steps generate `pending` drafts (or execute only pre-approved personalized drafts per lead) — never bypassing human approval. |
| **Auth & Roles** | **Extend** | Keep Supabase Auth + `admin_users`. Extend `StaffRole` from `admin | agent` to `admin | manager | marketer | agent | viewer` (`agent` retained as alias/role so zero existing accounts break). Non-admins remain blocked from API keys, spend caps, and destructive deletes. |

---

## 2. Module-by-Module Mapping (Section 5)

| Spec Module | Classification | Existing Assets to Reuse | New / Extended Work Required | Target Phase |
|---|---|---|---|---|
| **5.1 Lead Discovery & Capture** | **Extend** | `/api/public/capture`, `upsertLead` phone/email dedupe, `public/honeybot.js` + `/api/public/bot`, CSV import, 6 landing pages, `/discover` AI Prompt Chat + SSRF-safe URL scraper, Firestore sync | Add `contacts`, `companies`, `lead_scores` (`fit_score` + `intent_score` + reasons), fuzzy name+company & domain dedupe, automated email (MX/syntax) & phone verification flags, Telegram inbound capture, dynamic `segments`, and Lead Researcher bot scheduling. | Phase 1 |
| **5.2 CRM & Pipeline** | **Extend** | `/pipeline` optimistic DnD Kanban, `/leads` cursor-paginated 50/page table + bulk actions + saved views, `/leads/[id]` timeline, `lead_tasks`, round-robin + SLA in [team.ts](file:///Users/khatayon/Leads-Hub/src/lib/team.ts), `/my-leads` | Add editable `pipeline_stages` (defaulting to New → Contacted → Replied → Meeting → Proposal → Won/Lost while mapping existing `qualified`/`quoted` cleanly), `deals` forecasting table, custom fields JSONB, and auto stage transitions on `reply.received`, `meeting.booked`, and configurable cold-lead inactivity. | Phase 1 |
| **5.3 Outreach Automation** | **Extend** | `sequences`, `sequence_steps`, `sequence_enrollments`, `messages`, Arkesel/Resend/WhatsApp dry-run & webhooks, Africa/Accra quiet hours, 48h SMS cap | Enforce **mandatory Approval Gate** before any send; add **separate outreach sending domain & mailbox rotation/warm-up/daily cap** config (`outreach_mailboxes`); add AI reply classification (`interested/not_now/wrong_person/unsubscribe/ooo/other`) with human correction UI; add `"never say"` violation scanner before drafts reach approver; add LinkedIn draft/export step type. | Phase 2 |
| **5.4 Content Marketing & Social** | **New** | Monochrome dashboard UI & AppShell, Knowledge Base rules | Build `content_items`, Content Writer bot, repurposing drafts (1 update → LinkedIn/X/FB/IG/blog/newsletter drafts), editorial calendar UI (`draft/approved/scheduled/published`), approval-gated publishing, competitor/trend monitor summary, and Social Inbox draft replies. | Phase 3 |
| **5.5 Email Marketing & Newsletters** | **Extend** | Resend branded HTML builder ([email.ts](file:///Users/khatayon/Leads-Hub/src/lib/email.ts)), signed `/unsubscribe/[token]`, bounce webhook | Add block-based email builder UI, `campaigns`, dynamic `segments` evaluator, behaviour-triggered drip rules (open/click/pricing visit/abandoned form), and A/B test variant splitting + automatic winner selection. | Phase 3 |
| **5.6 Landing Pages, Website & SEO** | **Extend** | 6 fast public landing pages + `public/landing.js` + QR SVG generator | Add DB-backed `forms` / `landing_pages` builder, automatic lead magnet delivery on submit, SEO keyword/content suggestions, consent-gated returning visitor tracking, and exit-intent popup snippet. | Phase 3 |
| **5.7 Marketing Automation Workflows** | **New** | Event bus (Phase 1) + Postgres job queue (Phase 1) | Build visual trigger → condition → action workflow builder (`workflows`, `workflow_versions`, `workflow_runs`) with pause/versioning/retry error view and outbound/inbound webhook connectors (Zapier/n8n/Make). | Phase 3 |
| **5.8 AI Agent Team** | **New** | `ai_calls` telemetry, `/discover` Lead Engine, `audit_log` | Build `bots` and `bot_runs` tables + Admin Bot Control Center UI for the 4 least-privilege bots (**Lead Researcher**, **Content Writer**, **Outreach Drafter**, **Analyst**), Claude model selector, schedule, per-bot & global spend caps, pause toggle, and complete run input/output/cost logs. | Phase 1 (Lead Researcher pilot) → Phase 2–4 |
| **5.9 Knowledge Base** | **Extend** | Static [src/lib/knowledge.ts](file:///Users/khatayon/Leads-Hub/src/lib/knowledge.ts) & [src/lib/catalogue.ts](file:///Users/khatayon/Leads-Hub/src/lib/catalogue.ts) | Create versioned `knowledge_base` table (`voice`, `offer`, `faq`, `objection`, `never_say`, `figures`, `boilerplate`), seed it from `knowledge.ts` + `catalogue.ts`, build Admin KB editor with version history, inject latest approved version into all bots, and run automated `"never say"` checks on every draft. | Phase 1 |
| **5.10 Approval Gate** | **New** | `notifications` table, `audit_log` | Create unified `/approvals` queue (`drafts` table) for outreach, content, and reply drafts with Approve / Edit & Approve / Reject (with reason) / Bulk Approve (enforcing suppression, consent & caps), `edit_diff` tracking, rejection-reason feedback store, and authenticated one-click Slack & Telegram approval notifications. | Phase 1 |
| **5.11 Meetings & Conversion** | **Extend** | Pro-Forma Quote Builder ([quotes.ts](file:///Users/khatayon/Leads-Hub/src/lib/quotes.ts)), Paystack URL field | Add booking links + Google/Outlook calendar sync (`meetings` table), automated no-show reminders, auto stage move to `Meeting` + sequence cancel + AI handoff summary note, e-signature capture, and direct Paystack / Mobile Money payment link generation & webhook confirmation. | Phase 4 |
| **5.12 Analytics & Reporting** | **Extend** | `/analytics` page + 8 server-side SQL views | Add `reports` table, Analyst bot generating automated weekly & monthly reports (reconciled against raw tables), campaign open/click/reply/bounce/unsub metrics, AI-spend-inclusive CPL & CAC, social/web metrics, and PDF/CSV/Excel exports. | Phase 2 (basic) → Phase 4 (full) |
| **5.13 Security, Compliance & Control** | **Extend** | RLS with 0 `anon` grants, `audit_log`, Act 843 export/delete, opt-out, input sanitization, CSP headers, `env.ts` validator | Add dedicated `suppression_list` & `consent_records` tables (checked on every send path even after lead erasure), extend RBAC roles (`admin/manager/marketer/agent/viewer`), encrypted/masked `integrations` config vault (never echoing secrets), and prompt-injection tests across all bots. | Phase 1 |
| **5.14 Admin & Platform** | **Extend** | Mobile-first 375px shell, in-app notifications, `/audit`, `/api/health` | Add `workspaces` tenancy model (defaulting all existing rows to `"The Honey Palace Africa"` workspace so Phase 1–3 remain seamless, ready for multi-brand/white-label in Phase 4), Slack/Telegram notifications, Public REST API (`/api/v1/*`) with scoped API keys + docs, and multilingual content support (English + Twi/Pidgin/French). | Phase 4 |

---

## 3. Data Model Reuse vs New Migrations Map (Section 4)

To preserve 100% backward compatibility with all existing 21 tables, 122 tests, and seeded data:

### Reused & Extended Existing Tables (Zero Breaking Renames)
| Spec Table | Existing MVP Table | Integration Action |
|---|---|---|
| `leads` | `leads` | **Reuse & Extend:** Keep all existing columns (`id`, `source`, `stage`, `score`, `track`, `assigned_to`, etc.); add nullable foreign keys `contact_id`, `company_id`, `stage_id`, `workspace_id`, `custom_fields jsonb`, `last_activity_at` so existing routes and new normalized entities stay synchronized. |
| `activities` | `lead_activities` | **Reuse & Extend:** Keep `lead_activities` as the activity store; add `actor_type` (`user` \| `bot` \| `system`) and `bot_id` columns. |
| `tasks` | `lead_tasks` | **Reuse & Extend:** Keep `lead_tasks`; add `status` (`open` \| `done` \| `cancelled`) synced with `completed_at` and `created_by_bot_id`. |
| `sequences` | `sequences` + `sequence_steps` | **Reuse & Extend:** Add `stop_rules jsonb`, `require_approval boolean default true`, `mailbox_id`, and `status` (`active` \| `paused` \| `draft`). |
| `sequence_enrollments` | `sequence_enrollments` | **Reuse:** Already has `sequence_id`, `lead_id`, `current_step`, `status`, `next_run_at`. |
| `messages` | `messages` | **Reuse & Extend:** Add `draft_id uuid`, `approved_by text`, `approved_at timestamptz`, `reply_classification text`, `reply_corrected_by text`, `mailbox_id uuid`. |
| `audit_log` | `audit_log` | **Reuse & Extend:** Add `before_state jsonb`, `after_state jsonb`, `actor_type` (`user` \| `bot` \| `system`). |

### New Additive Tables to Create by Phase
- **Phase 1 Migrations (`20260101000018+`):**
  - `contacts` (normalised person record with `verified_email`, `verified_phone`, `linkedin_url`, `whatsapp`, `consent_status`, backfilled from existing `leads`)
  - `companies` (normalised org record with `domain`, `website`, `industry`, `size`, `location`, `notes`, backfilled from `leads.company`)
  - `lead_scores` (`lead_id`, `fit_score`, `intent_score`, `total`, `reasons jsonb`, `scored_at`)
  - `pipeline_stages` (`id`, `slug`, `name`, `sort_order`, `is_terminal`, seeded with New → Contacted → Replied → Meeting → Proposal → Won / Lost, mapping legacy `qualified`/`quoted` cleanly)
  - `deals` (`lead_id`, `stage_id`, `value`, `currency default 'GHS'`, `expected_close`, `outcome`)
  - `knowledge_base` (`type`, `title`, `body`, `version`, `approved`, `updated_by`, seeded from `src/lib/knowledge.ts` + `src/lib/catalogue.ts`)
  - `prompt_templates` (`key`, `version`, `model_tier`, `system_prompt`, `user_template`, `active`)
  - `bots` & `bot_runs` (4 managed bots, monthly `spend_cap_usd`, `tokens_in`, `tokens_out`, `cost_usd`, `output_ref`)
  - `drafts` (mandatory human approval queue: `entity_type`, `lead_id`, `channel`, `subject`, `original_body`, `edited_body`, `edit_diff`, `status`, `created_by`, `bot_run_id`, `never_say_flags jsonb`, `reviewer_id`, `reviewed_at`, `rejection_reason`)
  - `suppression_list` (global normalised email/phone suppression surviving lead deletion, backfilled from `leads.opted_out = true`)
  - `consent_records` (per-channel immutable Act 843 / GDPR consent ledger)
  - `background_jobs` & `domain_events` (Postgres-backed idempotent job queue + event log)
  - `integrations` (provider config references, masked status — never raw secrets)
- **Phase 2 Migrations:** `outreach_mailboxes` (separate sending domain, warm-up state, daily send cap, bounce/complaint metrics).
- **Phase 3 Migrations:** `content_items`, `campaigns`, `segments`, `forms`, `landing_pages`, `workflows`, `workflow_versions`, `workflow_runs`.
- **Phase 4 Migrations:** `reports`, `meetings`, `workspaces`, `api_keys`.

---

## 4. Assumptions & Open Questions (Confirm Before Phase 1)

### Assumptions We Will Proceed With Unless You Prefer Otherwise
1. **Anthropic Claude Model IDs:** Spec Section 3.3 lists `claude-haiku-5-5`, `claude-sonnet-5-5`, `claude-opus-5-5` with a note to verify against current Anthropic docs. We will configure model IDs via environment variables (`CLAUDE_MODEL_HAIKU`, `CLAUDE_MODEL_SONNET`, `CLAUDE_MODEL_OPUS`) defaulting to the verified current Anthropic API identifiers at implementation time, and keep existing Gemini code functional for HoneyBot/fallback until you ask to retire it.
2. **Job Queue Infrastructure:** We will build a Postgres-backed idempotent job queue (`background_jobs`) processed by Vercel Schedules so the entire platform deploys cleanly on your existing Vercel + Supabase stack with **zero extra Redis hosting cost**.
3. **Separate Outreach Domain:** Cold outreach emails will require `OUTREACH_EMAIL_DOMAIN` / `OUTREACH_EMAIL_FROM` (e.g., `sales@outreach.thehoneypalaceafrica.com`) and will reject sending outreach from the apex domain `thehoneypalaceafrica.com` when configured as primary.
4. **Multi-Workspace Tenancy:** Phase 1–3 will operate under a default workspace (`The Honey Palace Africa Ltd`) with an additive `workspace_id` column planned for Phase 4 white-labelling so zero existing queries break.
5. **Default Monthly AI Spend Cap:** `$50/month` global default (`$20/month` per bot), editable by `admin` in the Bot Control Center.

### Open Questions for Your Approval
1. **Claude vs Gemini Scope:** Should Phase 1 introduce `@anthropic-ai/sdk` for the new **AI Agent Team (Lead Researcher, Content Writer, Outreach Drafter, Analyst)** while keeping `@google/genai` only for existing HoneyBot/fallback, OR migrate all AI features (including scoring & HoneyBot) to Claude?
2. **Outreach Sending Domain:** Which dedicated sending subdomain/domain will you use for cold outreach (e.g., `mail.thehoneypalacegh.com` or `outreach.thehoneypalaceafrica.com`)?
3. **Approval Notification Channel:** For Phase 1 Approval Gate notifications, do you want **both Slack and Telegram** wired in Phase 1, or **Telegram first** (very popular in Ghana) + in-app queue?
4. **Existing Sequence Auto-Send:** Confirm that existing nurture sequences (`/api/cron/sequences`) should be updated in Phase 1/2 to **generate pending approval drafts** (or only send drafts already approved by a human) rather than auto-sending unapproved copy, strictly matching Spec Rule 0.5.
