-- Outbound & inbound message log (SMS, WhatsApp, email) with Arkesel delivery status tracking.

create table if not exists messages (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  lead_id uuid not null references leads(id) on delete cascade,
  channel text not null default 'sms',
  direction text not null default 'outbound',
  purpose text not null default 'transactional',
  body text not null,
  status text not null default 'queued',
  provider_id text,
  error text,
  sent_at timestamptz
);

create index if not exists messages_lead_idx on messages(lead_id, created_at desc);
create index if not exists messages_provider_idx on messages(provider_id) where provider_id is not null;
create index if not exists messages_lead_marketing_idx on messages(lead_id, channel, purpose, sent_at desc)
  where direction = 'outbound';

drop trigger if exists messages_updated on messages;
create trigger messages_updated before update on messages
for each row execute function set_updated_at();

alter table messages enable row level security;

revoke all on table messages from anon, public;
grant select, insert, update, delete on table messages to authenticated;

drop policy if exists "messages staff select" on messages;
create policy "messages staff select" on messages
  for select to authenticated using (public.is_staff());

drop policy if exists "messages staff insert" on messages;
create policy "messages staff insert" on messages
  for insert to authenticated with check (public.is_staff());

drop policy if exists "messages staff update" on messages;
create policy "messages staff update" on messages
  for update to authenticated using (public.is_staff()) with check (public.is_staff());

drop policy if exists "messages admin delete" on messages;
create policy "messages admin delete" on messages
  for delete to authenticated using (public.is_admin());
