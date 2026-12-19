-- Phase 5 / Lead Profile, Research Intelligence & Hard Qualification Gate
-- Additive, idempotent migration adding structured contact intelligence, research dossier,
-- and 6-item qualification checklist + 5-factor /10 scoring rubric to public.leads.

alter table public.leads
  add column if not exists contact_role text,
  add column if not exists whatsapp_number text,
  add column if not exists industry text,
  add column if not exists website text,
  add column if not exists social_media text,
  add column if not exists decision_maker_status text not null default 'unknown',
  add column if not exists research_profile jsonb not null default '{}'::jsonb,
  add column if not exists qualification jsonb not null default '{}'::jsonb;

do $$ begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'leads_decision_maker_status_check'
      and conrelid = 'public.leads'::regclass
  ) then
    alter table public.leads
      add constraint leads_decision_maker_status_check
      check (decision_maker_status in ('unknown', 'owner', 'decision_maker', 'procurement', 'influencer', 'gatekeeper'));
  end if;
end $$;

-- Strictly keep anon / public privileges revoked on public.leads
revoke all on public.leads from anon, public;
