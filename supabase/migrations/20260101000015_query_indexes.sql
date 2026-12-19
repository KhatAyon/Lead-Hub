-- Query-driven database indexes (verified with EXPLAIN ANALYZE on 10,000 leads)
-- and `saved_views` table for per-staff / shared saved filters.

create extension if not exists pg_trgm;

-- ---------- 1. Cursor pagination & filtered list indexes on leads ----------
-- Powers /leads cursor pagination: ORDER BY score DESC, created_at DESC, id DESC LIMIT 51
create index if not exists leads_cursor_score_idx
  on leads (score desc, created_at desc, id desc);

-- Powers filtered cursor pagination by track, stage, temperature, and assigned owner
create index if not exists leads_track_cursor_idx
  on leads (track, score desc, created_at desc, id desc);

create index if not exists leads_stage_cursor_idx
  on leads (stage, score desc, created_at desc, id desc);

create index if not exists leads_temp_cursor_idx
  on leads (temperature, score desc, created_at desc, id desc);

create index if not exists leads_assigned_cursor_idx
  on leads (assigned_to, score desc, created_at desc, id desc);

-- ---------- 2. Trigram GIN indexes for Command Palette & /leads ILIKE search ----------
-- Single stored generated search_text column lets Postgres execute a single GIN Bitmap Index Scan
-- instead of a 4-way OR sequential scan at 10k+ rows.
alter table leads
  add column if not exists search_text text
  generated always as (
    coalesce(name, '') || ' ' || coalesce(company, '') || ' ' || coalesce(phone, '') || ' ' || coalesce(email, '')
  ) stored;

create index if not exists leads_search_text_trgm_idx
  on leads using gin (search_text gin_trgm_ops);

create index if not exists leads_name_trgm_idx on leads using gin (name gin_trgm_ops);
create index if not exists leads_company_trgm_idx on leads using gin (company gin_trgm_ops);
create index if not exists leads_phone_trgm_idx on leads using gin (phone gin_trgm_ops);
create index if not exists leads_email_trgm_idx on leads using gin (email gin_trgm_ops);

-- ---------- 3. Saved filters / views ----------
create table if not exists saved_views (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  owner_email text not null,
  name text not null,
  filters jsonb not null default '{}'::jsonb,
  shared boolean not null default false
);

create index if not exists saved_views_owner_idx on saved_views(lower(owner_email), created_at desc);

drop trigger if exists saved_views_updated on saved_views;
create trigger saved_views_updated before update on saved_views
for each row execute function set_updated_at();

alter table saved_views enable row level security;
revoke all on table saved_views from anon, public;
grant select, insert, update, delete on table saved_views to authenticated;

drop policy if exists "saved_views staff select" on saved_views;
create policy "saved_views staff select" on saved_views
  for select to authenticated using (
    public.is_admin()
    or (public.is_staff() and (shared = true or lower(owner_email) = lower(coalesce(auth.jwt() ->> 'email', ''))))
  );

drop policy if exists "saved_views staff insert" on saved_views;
create policy "saved_views staff insert" on saved_views
  for insert to authenticated with check (
    public.is_staff() and lower(owner_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

drop policy if exists "saved_views owner or admin delete" on saved_views;
create policy "saved_views owner or admin delete" on saved_views
  for delete to authenticated using (
    public.is_admin()
    or (public.is_staff() and lower(owner_email) = lower(coalesce(auth.jwt() ->> 'email', '')))
  );
