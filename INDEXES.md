# Database Indexes & Query Plan Verification (`EXPLAIN ANALYZE`)

All indexes are created idempotently across `supabase/migrations/` (with the latest query-driven indexes in [20260101000015_query_indexes.sql](file:///Users/khatayon/Leads-Hub/supabase/migrations/20260101000015_query_indexes.sql)).

## Index Inventory by Query Pattern

| Table | Index | Columns / Type | Query Pattern Served |
|---|---|---|---|
| `leads` | `leads_cursor_score_idx` | `(score DESC, created_at DESC, id DESC)` B-tree | `/leads` cursor-based pagination (`LIMIT 51`, 50 per page, zero `OFFSET`) |
| `leads` | `leads_track_cursor_idx` | `(track, score DESC, created_at DESC, id DESC)` B-tree | `/leads?track=...` filtered cursor pagination |
| `leads` | `leads_stage_cursor_idx` | `(stage, score DESC, created_at DESC, id DESC)` B-tree | `/leads?stage=...` & `/pipeline` stage columns |
| `leads` | `leads_temp_cursor_idx` | `(temperature, score DESC, created_at DESC, id DESC)` B-tree | `/leads?temp=hot` priority views |
| `leads` | `leads_assigned_cursor_idx` | `(assigned_to, score DESC, created_at DESC, id DESC)` B-tree | `/my-leads` & agent RBAC scoping |
| `leads` | `leads_search_text_trgm_idx` (plus per-column `leads_*_trgm_idx`) | `GIN (search_text gin_trgm_ops)` on stored generated `search_text` column | `/api/leads/search` Command Palette & `/leads?q=...` `ILIKE '%q%'` substring search |
| `leads` | `leads_phone_uniq` / `leads_email_uniq` | Unique partial B-tree (`phone`, `lower(email)`) | `upsertLead` deduplication on capture, WhatsApp webhook, CSV import, Firestore sync |
| `leads` | `leads_unread_inbound_idx` | Partial `(last_inbound_at DESC) WHERE unread_inbound_count > 0` | `/inbox` unread WhatsApp conversations |
| `leads` | `leads_sla_due_idx` | Partial `(sla_due_at) WHERE stage NOT IN ('won','lost') AND opted_out = false` | Overdue SLA detection (1h hot / 24h others) |
| `leads` | `leads_created_at_idx`, `leads_source_stage_idx`, `leads_track_stage_idx`, `leads_score_stage_idx`, `leads_first_contact_idx`, `leads_promo_codes_gin_idx` | Composite B-tree & GIN | `/analytics` server-side SQL aggregate views |
| `saved_views` | `saved_views_owner_idx` | `(lower(owner_email), created_at DESC)` | Per-staff & shared saved filter views on `/leads` |
| `notifications` | `notifications_recipient_idx` | `(lower(recipient_email), read_at, created_at DESC)` | Unread badge count & `/notifications` feed |
| `lead_tasks` | `lead_tasks_lead_idx`, `lead_tasks_assignee_idx` | `(lead_id / lower(assigned_to), completed_at, due_at ASC)` | Lead detail task list & `/my-leads` open tasks |
| `messages` | `messages_lead_idx`, `messages_provider_idx`, `messages_lead_marketing_idx`, `messages_unread_inbound_idx` | Composite & partial B-tree | Lead timeline, webhook dedupe/delivery lookup, 48h SMS marketing frequency cap, unread inbox |
| `sequence_enrollments` | `sequence_enrollments_due_idx`, `sequence_enrollments_active_uniq` | Partial B-tree / Unique | `/api/cron/sequences` due-step runner & duplicate enrollment prevention |

## Verified `EXPLAIN (ANALYZE, BUFFERS)` on 10,000 Seeded Leads

Benchmarked on local PostgreSQL with all 15 migrations applied and `ANALYZE leads` after seeding 10,000 leads:

1. **All Leads Forward Cursor Pagination (`LIMIT 51` with coarse `score <= cursor.s` Index Cond):**
   - Plan: `Limit -> Index Scan using leads_cursor_score_idx on leads (Index Cond: score <= 80)`
   - Execution Time: **0.134 ms** (`shared hit=55`, down from `2,049` hits before adding the coarse `score <=` bound)
2. **All Leads Reverse Cursor Pagination (`dir=prev`, `LIMIT 51` with `score >= cursor.s` Index Cond):**
   - Plan: `Limit -> Index Scan Backward using leads_cursor_score_idx on leads (Index Cond: score >= 80)`
   - Execution Time: **0.299 ms** (`shared hit=152`, zero `OFFSET`)
3. **Filtered Cursor Pagination (`WHERE track = 'horeca'`):**
   - Plan: `Limit -> Index Scan using leads_track_cursor_idx on leads (Index Cond: track = 'horeca')`
   - Execution Time: **0.160 ms** (`shared hit=53`)
4. **Agent / My Leads Query (`WHERE assigned_to = '...'`):**
   - Plan: `Limit -> Index Scan using leads_assigned_cursor_idx on leads (Index Cond: assigned_to = ...)`
   - Execution Time: **0.141 ms** (`shared hit=53`)
5. **WhatsApp Inbox Unread Leads (`WHERE unread_inbound_count > 0`):**
   - Plan: `Limit -> Index Scan using leads_unread_inbound_idx on leads`
   - Execution Time: **0.134 ms** (`shared hit=51`)
6. **Command Palette & `/leads?q=` `search_text ILIKE` Search:**
   - Execution Time: **3.10–4.58 ms** at 10k rows (down from `15.15 ms` with 4-way `OR`; single GIN trigram index `leads_search_text_trgm_idx` switches to `Bitmap Index Scan` automatically as table size exceeds ~300 heap pages).
7. **All 8 `/analytics` SQL Aggregate Views (combined on 10,000 leads):**
   - Total sequential execution time across all 8 views: **125 ms** (runs in parallel via `Promise.all` in the Server Component).
