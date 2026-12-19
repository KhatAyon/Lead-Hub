-- The Honey Palace Africa — Initial leads platform schema
-- Idempotent migration: safe to re-run against an existing database.

create extension if not exists "pgcrypto";

-- ---------- Enums ----------
do $$ begin
  create type lead_track as enum ('b2c','horeca','manufacturer','csr_beekeeping','unknown');
exception when duplicate_object then null; end $$;

do $$ begin
  create type lead_stage as enum ('new','contacted','qualified','quoted','won','lost');
exception when duplicate_object then null; end $$;

do $$ begin
  create type lead_temp as enum ('hot','warm','cold');
exception when duplicate_object then null; end $$;

-- ---------- Leads ----------
create table if not exists leads (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  name text,
  company text,
  phone text,               -- normalised to 233XXXXXXXXX
  email text,
  location text,

  track lead_track not null default 'unknown',
  stage lead_stage not null default 'new',
  temperature lead_temp not null default 'cold',
  score int not null default 0 check (score between 0 and 100),

  source text not null default 'manual',   -- website_form, honeybot, bulk_quote, newsletter, qr_refill, expo, import, manual
  utm_source text,
  utm_medium text,
  utm_campaign text,

  interest text,            -- what they want, free text
  est_value_ghs numeric(12,2) default 0,
  message text,

  ai_summary text,
  ai_next_action text,
  ai_reasons jsonb default '[]'::jsonb,
  ai_scored_at timestamptz,

  assigned_to text,
  next_followup_at timestamptz,
  last_contacted_at timestamptz,
  lost_reason text,
  tags text[] default '{}'
);

create index if not exists leads_stage_idx on leads(stage);
create index if not exists leads_track_idx on leads(track);
create index if not exists leads_score_idx on leads(score desc);
create index if not exists leads_followup_idx on leads(next_followup_at);
create unique index if not exists leads_phone_uniq on leads(phone) where phone is not null;
create unique index if not exists leads_email_uniq on leads(lower(email)) where email is not null;

-- ---------- Activities (timeline) ----------
create table if not exists lead_activities (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references leads(id) on delete cascade,
  created_at timestamptz not null default now(),
  kind text not null,       -- note, stage_change, ai_score, message_drafted, message_sent, inbound, call, import
  body text,
  meta jsonb default '{}'::jsonb,
  author text
);

create index if not exists lead_activities_lead_idx on lead_activities(lead_id, created_at desc);

-- ---------- HoneyBot conversations ----------
create table if not exists bot_conversations (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  session_id text not null unique,
  lead_id uuid references leads(id) on delete set null,
  messages jsonb not null default '[]'::jsonb,
  page_url text
);

create index if not exists bot_conversations_lead_idx on bot_conversations(lead_id, updated_at desc);

-- ---------- Message templates ----------
create table if not exists message_templates (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  name text not null,
  track lead_track,
  channel text not null default 'whatsapp',  -- whatsapp, sms, email
  body text not null
);

create unique index if not exists message_templates_name_uniq on message_templates(name);

-- ---------- updated_at trigger ----------
create or replace function set_updated_at() returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists leads_updated on leads;
create trigger leads_updated before update on leads
for each row execute function set_updated_at();

drop trigger if exists bot_conversations_updated on bot_conversations;
create trigger bot_conversations_updated before update on bot_conversations
for each row execute function set_updated_at();
