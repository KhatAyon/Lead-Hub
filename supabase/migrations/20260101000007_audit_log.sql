-- Append-only staff audit log recording who performed what action and when.
-- Privacy (Act 843): store entity IDs and non-PII summaries; do not log raw customer phone/email.

create table if not exists audit_log (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  request_id text,
  actor_email text not null,
  actor_role text,
  action text not null,
  entity_type text not null default 'lead',
  entity_id text,
  summary text not null,
  meta jsonb not null default '{}'::jsonb
);

create index if not exists audit_log_created_idx on audit_log(created_at desc);
create index if not exists audit_log_action_idx on audit_log(action, created_at desc);
create index if not exists audit_log_actor_idx on audit_log(actor_email, created_at desc);

alter table audit_log enable row level security;

revoke all on table audit_log from anon, public;
grant select, insert on table audit_log to authenticated;

drop policy if exists "audit_log staff select" on audit_log;
create policy "audit_log staff select" on audit_log
  for select to authenticated using (public.is_staff());

drop policy if exists "audit_log admin insert" on audit_log;
create policy "audit_log admin insert" on audit_log
  for insert to authenticated with check (public.is_admin());
