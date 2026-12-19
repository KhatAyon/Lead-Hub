-- Ghana Data Protection Act, 2012 (Act 843) compliance:
--   1. Consent metadata on leads (marketing_consent, consent_status, consent_source, consent_text, consent_at)
--   2. Global opt-out suppression fields (opted_out, opted_out_at, opted_out_reason)
--   3. Cascade delete from leads -> bot_conversations so erasure removes lead, activities, and bot transcripts.

do $$ begin
  create type consent_status as enum ('granted', 'declined', 'unknown');
exception when duplicate_object then null; end $$;

alter table leads
  add column if not exists marketing_consent boolean,
  add column if not exists consent_status consent_status not null default 'unknown',
  add column if not exists consent_source text,
  add column if not exists consent_text text,
  add column if not exists consent_at timestamptz,
  add column if not exists opted_out boolean not null default false,
  add column if not exists opted_out_at timestamptz,
  add column if not exists opted_out_reason text;

create index if not exists leads_opted_out_idx on leads(opted_out) where opted_out = true;
create index if not exists leads_consent_status_idx on leads(consent_status);

-- Ensure deleting a lead cascades to bot_conversations (replaces ON DELETE SET NULL).
do $$
declare
  v_constraint text;
begin
  select tc.constraint_name
    into v_constraint
    from information_schema.table_constraints tc
    join information_schema.key_column_usage kcu
      on tc.constraint_name = kcu.constraint_name
     and tc.table_schema = kcu.table_schema
   where tc.table_schema = 'public'
     and tc.table_name = 'bot_conversations'
     and tc.constraint_type = 'FOREIGN KEY'
     and kcu.column_name = 'lead_id'
   limit 1;

  if v_constraint is not null then
    execute format('alter table public.bot_conversations drop constraint %I', v_constraint);
  end if;

  alter table public.bot_conversations
    add constraint bot_conversations_lead_id_fkey
    foreign key (lead_id) references public.leads(id) on delete cascade;
end $$;
