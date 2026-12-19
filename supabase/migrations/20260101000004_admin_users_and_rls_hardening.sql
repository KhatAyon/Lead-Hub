-- Add role-based staff directory (admin_users) and lock down RLS across all tables.
-- Guarantees:
--   1. The anon and public roles have NO read or write access to any table.
--   2. Authenticated users only gain access if they are active in admin_users
--      (role = 'admin' or 'agent') OR carry app_metadata.role in ('admin', 'agent').
--   3. Destructive operations (deleting leads/activities/conversations, managing
--      templates and admin_users) are restricted to the 'admin' role.

do $$ begin
  create type staff_role as enum ('admin', 'agent');
exception when duplicate_object then null; end $$;

create table if not exists admin_users (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  user_id uuid unique references auth.users(id) on delete cascade,
  email text not null,
  role staff_role not null default 'agent',
  active boolean not null default true
);

create unique index if not exists admin_users_email_uniq on admin_users(lower(email));

drop trigger if exists admin_users_updated on admin_users;
create trigger admin_users_updated before update on admin_users
for each row execute function set_updated_at();

-- Helper functions for RLS policies (SECURITY DEFINER to read admin_users safely without recursion).
create or replace function public.current_staff_role()
returns staff_role
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role staff_role;
  v_active boolean;
  v_email text;
  v_meta_role text;
begin
  if auth.uid() is null then
    return null;
  end if;

  v_email := lower(coalesce(auth.jwt() ->> 'email', ''));

  select a.role, a.active
    into v_role, v_active
    from public.admin_users a
   where a.user_id = auth.uid()
      or (v_email <> '' and lower(a.email) = v_email)
   order by (a.user_id = auth.uid()) desc
   limit 1;

  if found then
    if v_active then
      return v_role;
    end if;
    return null;
  end if;

  v_meta_role := lower(coalesce(auth.jwt() -> 'app_metadata' ->> 'role', ''));
  if v_meta_role = 'admin' then
    return 'admin'::staff_role;
  elsif v_meta_role = 'agent' then
    return 'agent'::staff_role;
  end if;

  return null;
end;
$$;

create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.current_staff_role() in ('admin'::staff_role, 'agent'::staff_role);
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.current_staff_role() = 'admin'::staff_role;
$$;

revoke all on function public.current_staff_role() from public, anon;
revoke all on function public.is_staff() from public, anon;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.current_staff_role() to authenticated;
grant execute on function public.is_staff() to authenticated;
grant execute on function public.is_admin() to authenticated;

-- ---------- Enable RLS & revoke all anon/public privileges on every table ----------
alter table leads enable row level security;
alter table lead_activities enable row level security;
alter table bot_conversations enable row level security;
alter table message_templates enable row level security;
alter table admin_users enable row level security;

revoke all on table leads, lead_activities, bot_conversations, message_templates, admin_users from anon, public;
grant select, insert, update, delete on table leads, lead_activities, bot_conversations, message_templates, admin_users to authenticated;

-- ---------- Drop legacy overly-broad policies ----------
drop policy if exists "staff all leads" on leads;
drop policy if exists "staff all activities" on lead_activities;
drop policy if exists "staff all bot" on bot_conversations;
drop policy if exists "staff all templates" on message_templates;

-- ---------- Role-scoped RLS policies ----------
-- leads: admin & agent can read/create/update; only admin can delete
drop policy if exists "leads staff select" on leads;
create policy "leads staff select" on leads
  for select to authenticated using (public.is_staff());

drop policy if exists "leads staff insert" on leads;
create policy "leads staff insert" on leads
  for insert to authenticated with check (public.is_staff());

drop policy if exists "leads staff update" on leads;
create policy "leads staff update" on leads
  for update to authenticated using (public.is_staff()) with check (public.is_staff());

drop policy if exists "leads admin delete" on leads;
create policy "leads admin delete" on leads
  for delete to authenticated using (public.is_admin());

-- lead_activities: admin & agent can read/append; only admin can modify/delete
drop policy if exists "activities staff select" on lead_activities;
create policy "activities staff select" on lead_activities
  for select to authenticated using (public.is_staff());

drop policy if exists "activities staff insert" on lead_activities;
create policy "activities staff insert" on lead_activities
  for insert to authenticated with check (public.is_staff());

drop policy if exists "activities admin update" on lead_activities;
create policy "activities admin update" on lead_activities
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "activities admin delete" on lead_activities;
create policy "activities admin delete" on lead_activities
  for delete to authenticated using (public.is_admin());

-- bot_conversations: admin & agent can read/write; only admin can delete
drop policy if exists "bot staff select" on bot_conversations;
create policy "bot staff select" on bot_conversations
  for select to authenticated using (public.is_staff());

drop policy if exists "bot staff insert" on bot_conversations;
create policy "bot staff insert" on bot_conversations
  for insert to authenticated with check (public.is_staff());

drop policy if exists "bot staff update" on bot_conversations;
create policy "bot staff update" on bot_conversations
  for update to authenticated using (public.is_staff()) with check (public.is_staff());

drop policy if exists "bot admin delete" on bot_conversations;
create policy "bot admin delete" on bot_conversations
  for delete to authenticated using (public.is_admin());

-- message_templates: admin & agent can read; only admin can manage
drop policy if exists "templates staff select" on message_templates;
create policy "templates staff select" on message_templates
  for select to authenticated using (public.is_staff());

drop policy if exists "templates admin insert" on message_templates;
create policy "templates admin insert" on message_templates
  for insert to authenticated with check (public.is_admin());

drop policy if exists "templates admin update" on message_templates;
create policy "templates admin update" on message_templates
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "templates admin delete" on message_templates;
create policy "templates admin delete" on message_templates
  for delete to authenticated using (public.is_admin());

-- admin_users: staff can read their own row; only admin can read all or modify
drop policy if exists "admin_users self or admin select" on admin_users;
create policy "admin_users self or admin select" on admin_users
  for select to authenticated using (
    public.is_admin()
    or user_id = auth.uid()
    or lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

drop policy if exists "admin_users admin insert" on admin_users;
create policy "admin_users admin insert" on admin_users
  for insert to authenticated with check (public.is_admin());

drop policy if exists "admin_users admin update" on admin_users;
create policy "admin_users admin update" on admin_users
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "admin_users admin delete" on admin_users;
create policy "admin_users admin delete" on admin_users
  for delete to authenticated using (public.is_admin());
