-- Phase 2: Outreach Engine
-- Additive, idempotent migration extending sequences, messages, drafts, and leads,
-- and adding dedicated outreach_mailboxes with strict RLS and zero anon grants.

-- ---------- 1. Add 'replied' to lead_stage enum ----------
do $$ begin
  alter type lead_stage add value if not exists 'replied';
exception when duplicate_object then null; end $$;

-- ---------- 2. Separate Outreach Sending Domain Mailboxes & Warm-up ----------
create table if not exists outreach_mailboxes (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  email text not null unique,
  display_name text not null default 'The Honey Palace Outreach',
  domain text not null,
  provider text not null default 'resend' check (provider in ('resend', 'smtp')),
  status text not null default 'warming' check (status in ('active', 'warming', 'paused', 'disabled')),
  warmup_enabled boolean not null default true,
  warmup_started_at timestamptz not null default now(),
  warmup_day int not null default 1 check (warmup_day >= 1),
  warmup_daily_start int not null default 10 check (warmup_daily_start >= 1),
  warmup_daily_increment int not null default 5 check (warmup_daily_increment >= 0),
  daily_cap int not null default 50 check (daily_cap >= 1),
  sent_today int not null default 0 check (sent_today >= 0),
  sent_today_date date not null default (now() at time zone 'Africa/Accra')::date,
  total_sent int not null default 0 check (total_sent >= 0),
  total_bounced int not null default 0 check (total_bounced >= 0),
  total_complained int not null default 0 check (total_complained >= 0),
  bounce_rate_pct numeric(5,2) not null default 0,
  complaint_rate_pct numeric(5,2) not null default 0,
  last_used_at timestamptz
);

create index if not exists outreach_mailboxes_status_used_idx
  on outreach_mailboxes (status, last_used_at asc nulls first);

drop trigger if exists outreach_mailboxes_updated on outreach_mailboxes;
create trigger outreach_mailboxes_updated before update on outreach_mailboxes
for each row execute function set_updated_at();

-- Seed default dedicated subdomain mailbox (never apex domain)
insert into outreach_mailboxes (
  email, display_name, domain, provider, status,
  warmup_enabled, warmup_day, warmup_daily_start, warmup_daily_increment, daily_cap
) values (
  'sales@outreach.thehoneypalaceafrica.com',
  'The Honey Palace Africa Outreach',
  'outreach.thehoneypalaceafrica.com',
  'resend',
  'warming',
  true,
  1,
  10,
  5,
  50
)
on conflict (email) do nothing;

-- ---------- 3. Extend sequences & sequence_steps ----------
alter table sequences
  add column if not exists require_approval boolean not null default true,
  add column if not exists stop_rules jsonb not null default '{"on_reply":true,"on_booking":true,"on_unsubscribe":true,"on_bounce":true,"on_manual_pause":true}'::jsonb,
  add column if not exists mailbox_id uuid references outreach_mailboxes(id) on delete set null,
  add column if not exists send_window_start int not null default 7,
  add column if not exists send_window_end int not null default 20,
  add column if not exists timezone text not null default 'Africa/Accra';

alter table sequence_steps drop constraint if exists sequence_steps_channel_check;
alter table sequence_steps add constraint sequence_steps_channel_check
  check (channel in ('sms', 'email', 'whatsapp', 'telegram', 'linkedin'));

-- ---------- 4. Extend messages for reply classification & mailbox telemetry ----------
alter table messages
  add column if not exists reply_classification text check (
    reply_classification in ('interested', 'not_now', 'wrong_person', 'unsubscribe', 'out_of_office', 'other')
  ),
  add column if not exists reply_confidence numeric(4,3),
  add column if not exists reply_corrected_by text,
  add column if not exists reply_corrected_at timestamptz,
  add column if not exists mailbox_id uuid references outreach_mailboxes(id) on delete set null,
  add column if not exists spam_score int,
  add column if not exists provider_event jsonb;

create index if not exists messages_reply_class_idx
  on messages (reply_classification, created_at desc)
  where direction = 'inbound';

create index if not exists messages_mailbox_sent_idx
  on messages (mailbox_id, sent_at desc)
  where direction = 'outbound';

-- ---------- 5. Extend drafts for sequences, spam check, mailbox & delivery errors ----------
alter table drafts
  add column if not exists purpose text not null default 'transactional' check (purpose in ('transactional', 'marketing')),
  add column if not exists sequence_enrollment_id uuid references sequence_enrollments(id) on delete set null,
  add column if not exists sequence_step_order int,
  add column if not exists mailbox_id uuid references outreach_mailboxes(id) on delete set null,
  add column if not exists spam_score int not null default 0,
  add column if not exists spam_warnings jsonb not null default '[]'::jsonb,
  add column if not exists send_error text;

create index if not exists drafts_approved_send_idx
  on drafts (status, scheduled_for asc)
  where status in ('approved', 'edited', 'scheduled');

-- ---------- 6. Extend leads for recipient timezone & Telegram capture ----------
alter table leads
  add column if not exists timezone text not null default 'Africa/Accra',
  add column if not exists telegram_chat_id text;

create index if not exists leads_telegram_chat_idx
  on leads (telegram_chat_id)
  where telegram_chat_id is not null;

-- ---------- 7. Strict RLS on outreach_mailboxes (Zero anon/PUBLIC) ----------
alter table outreach_mailboxes enable row level security;
revoke all on table outreach_mailboxes from anon, public;
grant select, insert, update, delete on table outreach_mailboxes to authenticated;

drop policy if exists "outreach_mailboxes staff select" on outreach_mailboxes;
create policy "outreach_mailboxes staff select" on outreach_mailboxes
  for select to authenticated using (public.is_staff());

drop policy if exists "outreach_mailboxes admin write" on outreach_mailboxes;
create policy "outreach_mailboxes admin write" on outreach_mailboxes
  for all to authenticated using (public.is_admin()) with check (public.is_admin());
