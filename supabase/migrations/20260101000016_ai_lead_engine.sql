-- AI Lead Discovery Engine: saved/generated prompts & scrape/discovery run history
-- Idempotent, strict RLS, zero anon/PUBLIC privileges.

-- ---------- 1. Saved & Generated Lead Discovery Prompts ----------
create table if not exists lead_prompts (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  owner_email text not null,
  title text not null,
  track text not null default 'horeca',
  location text not null default 'Accra, Ghana',
  niche text not null default '',
  prompt text not null,
  search_queries jsonb not null default '[]'::jsonb,
  outreach_angle text,
  shared boolean not null default true
);

create index if not exists lead_prompts_owner_idx
  on lead_prompts (lower(owner_email), created_at desc);

create index if not exists lead_prompts_track_idx
  on lead_prompts (track, created_at desc);

drop trigger if exists lead_prompts_updated on lead_prompts;
create trigger lead_prompts_updated before update on lead_prompts
for each row execute function set_updated_at();

alter table lead_prompts enable row level security;
revoke all on table lead_prompts from anon, public;
grant select, insert, update, delete on table lead_prompts to authenticated;

drop policy if exists "lead_prompts staff select" on lead_prompts;
create policy "lead_prompts staff select" on lead_prompts
  for select to authenticated using (
    public.is_admin()
    or (public.is_staff() and (shared = true or lower(owner_email) = lower(coalesce(auth.jwt() ->> 'email', ''))))
  );

drop policy if exists "lead_prompts staff insert" on lead_prompts;
create policy "lead_prompts staff insert" on lead_prompts
  for insert to authenticated with check (
    public.is_staff() and lower(owner_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

drop policy if exists "lead_prompts owner or admin delete" on lead_prompts;
create policy "lead_prompts owner or admin delete" on lead_prompts
  for delete to authenticated using (
    public.is_admin()
    or (public.is_staff() and lower(owner_email) = lower(coalesce(auth.jwt() ->> 'email', '')))
  );

-- ---------- 2. Lead Discovery & Scrape Run History ----------
create table if not exists discovery_runs (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  actor_email text not null,
  prompt text not null,
  track text not null default 'unknown',
  location text not null default 'Ghana',
  mode text not null default 'live_grounded',
  target_urls jsonb not null default '[]'::jsonb,
  urls_scraped int not null default 0,
  leads_found int not null default 0,
  leads_imported int not null default 0,
  results jsonb not null default '[]'::jsonb,
  notes text
);

create index if not exists discovery_runs_created_idx
  on discovery_runs (created_at desc);

create index if not exists discovery_runs_actor_idx
  on discovery_runs (lower(actor_email), created_at desc);

alter table discovery_runs enable row level security;
revoke all on table discovery_runs from anon, public;
grant select, insert, update, delete on table discovery_runs to authenticated;

drop policy if exists "discovery_runs staff select" on discovery_runs;
create policy "discovery_runs staff select" on discovery_runs
  for select to authenticated using (
    public.is_admin()
    or (public.is_staff() and lower(actor_email) = lower(coalesce(auth.jwt() ->> 'email', '')))
  );

drop policy if exists "discovery_runs staff insert" on discovery_runs;
create policy "discovery_runs staff insert" on discovery_runs
  for insert to authenticated with check (
    public.is_staff() and lower(actor_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

drop policy if exists "discovery_runs staff update" on discovery_runs;
create policy "discovery_runs staff update" on discovery_runs
  for update to authenticated using (
    public.is_admin()
    or (public.is_staff() and lower(actor_email) = lower(coalesce(auth.jwt() ->> 'email', '')))
  );

drop policy if exists "discovery_runs admin delete" on discovery_runs;
create policy "discovery_runs admin delete" on discovery_runs
  for delete to authenticated using (public.is_admin());
