-- WhatsApp Business Cloud API inbox & 24-hour session window support.
-- Idempotent migration: safe to re-run.

alter table leads
  add column if not exists unread_inbound_count int not null default 0 check (unread_inbound_count >= 0),
  add column if not exists last_inbound_at timestamptz,
  add column if not exists ai_suggested_reply text,
  add column if not exists ai_suggested_reply_at timestamptz;

create index if not exists leads_unread_inbound_idx
  on leads(last_inbound_at desc)
  where unread_inbound_count > 0;

alter table messages
  add column if not exists read_at timestamptz,
  add column if not exists template_name text;

create index if not exists messages_unread_inbound_idx
  on messages(lead_id, created_at desc)
  where direction = 'inbound' and read_at is null;
