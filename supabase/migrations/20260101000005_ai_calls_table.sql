-- Telemetry log for Gemini AI calls (token usage, latency, retries, fallback status).
-- Privacy rule (Ghana Data Protection Act, Act 843): NO PII is stored in this table
-- (no prompts, responses, lead names, phone numbers, or email addresses).

create table if not exists ai_calls (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  kind text not null,
  model text not null,
  ok boolean not null default true,
  fallback_used boolean not null default false,
  attempts int not null default 1 check (attempts >= 1),
  latency_ms int not null default 0 check (latency_ms >= 0),
  prompt_tokens int,
  output_tokens int,
  total_tokens int,
  error_code text
);

create index if not exists ai_calls_created_idx on ai_calls(created_at desc);
create index if not exists ai_calls_kind_idx on ai_calls(kind, created_at desc);

alter table ai_calls enable row level security;

revoke all on table ai_calls from anon, public;
grant select, insert, delete on table ai_calls to authenticated;

drop policy if exists "ai_calls staff select" on ai_calls;
create policy "ai_calls staff select" on ai_calls
  for select to authenticated using (public.is_staff());

drop policy if exists "ai_calls admin insert" on ai_calls;
create policy "ai_calls admin insert" on ai_calls
  for insert to authenticated with check (public.is_admin());

drop policy if exists "ai_calls admin delete" on ai_calls;
create policy "ai_calls admin delete" on ai_calls
  for delete to authenticated using (public.is_admin());
