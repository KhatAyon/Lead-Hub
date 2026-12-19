-- Incremental one-way sync cursor & telemetry table for external sources (e.g. Firebase Firestore).

create table if not exists sync_state (
  source_key text primary key,
  collection_name text not null,
  last_synced_at timestamptz,
  last_doc_id text,
  last_run_at timestamptz not null default now(),
  last_status text not null default 'ok',
  last_created int not null default 0,
  last_merged int not null default 0,
  last_skipped int not null default 0,
  last_error text,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists sync_state_updated on sync_state;
create trigger sync_state_updated before update on sync_state
for each row execute function set_updated_at();

alter table sync_state enable row level security;

revoke all on table sync_state from anon, public;
grant select, insert, update, delete on table sync_state to authenticated;

drop policy if exists "sync_state staff select" on sync_state;
create policy "sync_state staff select" on sync_state
  for select to authenticated using (public.is_staff());

drop policy if exists "sync_state admin insert" on sync_state;
create policy "sync_state admin insert" on sync_state
  for insert to authenticated with check (public.is_admin());

drop policy if exists "sync_state admin update" on sync_state;
create policy "sync_state admin update" on sync_state
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "sync_state admin delete" on sync_state;
create policy "sync_state admin delete" on sync_state
  for delete to authenticated using (public.is_admin());
