-- Conversational Prompt Studio: persistent Gemini-style chat threads with prompt memory
-- Idempotent, strict RLS, zero anon/PUBLIC privileges.

create table if not exists prompt_chat_sessions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  owner_email text not null,
  title text not null,
  track text not null default 'horeca',
  location text not null default 'Accra, Ghana',
  messages jsonb not null default '[]'::jsonb
);

create index if not exists prompt_chat_sessions_owner_idx
  on prompt_chat_sessions (lower(owner_email), updated_at desc);

drop trigger if exists prompt_chat_sessions_updated on prompt_chat_sessions;
create trigger prompt_chat_sessions_updated before update on prompt_chat_sessions
for each row execute function set_updated_at();

alter table prompt_chat_sessions enable row level security;
revoke all on table prompt_chat_sessions from anon, public;
grant select, insert, update, delete on table prompt_chat_sessions to authenticated;

drop policy if exists "prompt_chat_sessions owner or admin select" on prompt_chat_sessions;
create policy "prompt_chat_sessions owner or admin select" on prompt_chat_sessions
  for select to authenticated using (
    public.is_admin()
    or (public.is_staff() and lower(owner_email) = lower(coalesce(auth.jwt() ->> 'email', '')))
  );

drop policy if exists "prompt_chat_sessions staff insert" on prompt_chat_sessions;
create policy "prompt_chat_sessions staff insert" on prompt_chat_sessions
  for insert to authenticated with check (
    public.is_staff() and lower(owner_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

drop policy if exists "prompt_chat_sessions owner or admin update" on prompt_chat_sessions;
create policy "prompt_chat_sessions owner or admin update" on prompt_chat_sessions
  for update to authenticated using (
    public.is_admin()
    or (public.is_staff() and lower(owner_email) = lower(coalesce(auth.jwt() ->> 'email', '')))
  );

drop policy if exists "prompt_chat_sessions owner or admin delete" on prompt_chat_sessions;
create policy "prompt_chat_sessions owner or admin delete" on prompt_chat_sessions
  for delete to authenticated using (
    public.is_admin()
    or (public.is_staff() and lower(owner_email) = lower(coalesce(auth.jwt() ->> 'email', '')))
  );
