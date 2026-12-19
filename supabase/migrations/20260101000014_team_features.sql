-- Team features: round-robin assignment by track, SLA due timestamps,
-- in-app notifications (hot leads, assignments, @mentions), and per-lead tasks.

-- ---------- 1. Staff metadata on admin_users for round-robin & @mentions ----------
alter table admin_users
  add column if not exists display_name text,
  add column if not exists tracks text[] not null default '{}';

-- ---------- 2. Round-robin pointer per track ----------
create table if not exists round_robin_state (
  track text primary key,
  last_assigned_email text,
  updated_at timestamptz not null default now()
);

drop trigger if exists round_robin_state_updated on round_robin_state;
create trigger round_robin_state_updated before update on round_robin_state
for each row execute function set_updated_at();

alter table round_robin_state enable row level security;
revoke all on table round_robin_state from anon, public;
grant select, insert, update, delete on table round_robin_state to authenticated;

drop policy if exists "round_robin staff select" on round_robin_state;
create policy "round_robin staff select" on round_robin_state
  for select to authenticated using (public.is_staff());

drop policy if exists "round_robin admin manage" on round_robin_state;
create policy "round_robin admin manage" on round_robin_state
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- ---------- 3. Assignment timestamp & SLA due timestamp on leads ----------
alter table leads
  add column if not exists assigned_at timestamptz,
  add column if not exists sla_due_at timestamptz;

-- Backfill sla_due_at (1h for hot leads, 24h for others)
update leads
set sla_due_at = case
  when temperature = 'hot' then created_at + interval '1 hour'
  else created_at + interval '24 hours'
end
where sla_due_at is null;

create index if not exists leads_assigned_to_idx on leads(lower(assigned_to)) where assigned_to is not null;
create index if not exists leads_sla_due_idx on leads(sla_due_at)
  where stage not in ('won', 'lost') and opted_out = false;

-- ---------- 4. In-app Notification Centre ----------
create table if not exists notifications (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  recipient_email text not null,
  kind text not null default 'hot_lead', -- hot_lead | lead_assigned | mention | sla_overdue | task_due
  title text not null,
  body text not null,
  lead_id uuid references leads(id) on delete cascade,
  read_at timestamptz,
  meta jsonb not null default '{}'::jsonb
);

create index if not exists notifications_recipient_idx
  on notifications(lower(recipient_email), read_at, created_at desc);

alter table notifications enable row level security;
revoke all on table notifications from anon, public;
grant select, insert, update, delete on table notifications to authenticated;

drop policy if exists "notifications self or admin select" on notifications;
create policy "notifications self or admin select" on notifications
  for select to authenticated using (
    public.is_admin()
    or (public.is_staff() and lower(recipient_email) = lower(coalesce(auth.jwt() ->> 'email', '')))
  );

drop policy if exists "notifications staff insert" on notifications;
create policy "notifications staff insert" on notifications
  for insert to authenticated with check (public.is_staff());

drop policy if exists "notifications self or admin update" on notifications;
create policy "notifications self or admin update" on notifications
  for update to authenticated using (
    public.is_admin()
    or (public.is_staff() and lower(recipient_email) = lower(coalesce(auth.jwt() ->> 'email', '')))
  ) with check (
    public.is_admin()
    or (public.is_staff() and lower(recipient_email) = lower(coalesce(auth.jwt() ->> 'email', '')))
  );

drop policy if exists "notifications admin delete" on notifications;
create policy "notifications admin delete" on notifications
  for delete to authenticated using (public.is_admin());

-- ---------- 5. Per-lead Task List with due dates ----------
create table if not exists lead_tasks (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  lead_id uuid not null references leads(id) on delete cascade,
  title text not null,
  assigned_to text,
  due_at timestamptz,
  completed_at timestamptz,
  created_by text
);

create index if not exists lead_tasks_lead_idx on lead_tasks(lead_id, completed_at, due_at asc);
create index if not exists lead_tasks_assignee_idx on lead_tasks(lower(assigned_to), completed_at, due_at asc)
  where assigned_to is not null;

drop trigger if exists lead_tasks_updated on lead_tasks;
create trigger lead_tasks_updated before update on lead_tasks
for each row execute function set_updated_at();

alter table lead_tasks enable row level security;
revoke all on table lead_tasks from anon, public;
grant select, insert, update, delete on table lead_tasks to authenticated;

drop policy if exists "lead_tasks staff select" on lead_tasks;
create policy "lead_tasks staff select" on lead_tasks
  for select to authenticated using (public.is_staff());

drop policy if exists "lead_tasks staff insert" on lead_tasks;
create policy "lead_tasks staff insert" on lead_tasks
  for insert to authenticated with check (public.is_staff());

drop policy if exists "lead_tasks staff update" on lead_tasks;
create policy "lead_tasks staff update" on lead_tasks
  for update to authenticated using (public.is_staff()) with check (public.is_staff());

drop policy if exists "lead_tasks staff delete" on lead_tasks;
create policy "lead_tasks staff delete" on lead_tasks
  for delete to authenticated using (public.is_staff());
