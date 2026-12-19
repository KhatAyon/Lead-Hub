-- Phase 4: Analytics, Conversion & Scale
-- Additive, idempotent migration adding meeting/proposal stages, workspaces, booking_links,
-- meetings, reports, api_keys, and e-signature/Paystack columns on quotes with strict RLS.

-- ---------- 1. Add 'meeting' & 'proposal' to lead_stage enum ----------
do $$ begin
  alter type lead_stage add value if not exists 'meeting';
exception when duplicate_object then null; end $$;
do $$ begin
  alter type lead_stage add value if not exists 'proposal';
exception when duplicate_object then null; end $$;

-- ---------- 2. Multi-Workspace, White-Labelling & Multilingual Defaults ----------
create table if not exists workspaces (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  slug text not null unique,
  name text not null,
  brand_name text not null,
  primary_color text not null default '#09090b',
  logo_url text,
  custom_domain text,
  default_locale text not null default 'en' check (default_locale in ('en', 'tw', 'pcm', 'fr')),
  supported_locales text[] not null default array['en', 'tw', 'pcm', 'fr'],
  is_default boolean not null default false,
  status text not null default 'active' check (status in ('active', 'archived'))
);

drop trigger if exists workspaces_updated on workspaces;
create trigger workspaces_updated before update on workspaces
for each row execute function set_updated_at();

insert into workspaces (
  slug, name, brand_name, primary_color, custom_domain, default_locale, is_default, status
) values (
  'honey-palace',
  'The Honey Palace Africa Ltd',
  'The Honey Palace Africa',
  '#09090b',
  'leads.thehoneypalaceafrica.com',
  'en',
  true,
  'active'
)
on conflict (slug) do nothing;

alter table leads add column if not exists workspace_id uuid references workspaces(id) on delete set null;
alter table campaigns add column if not exists workspace_id uuid references workspaces(id) on delete set null;
alter table landing_pages add column if not exists workspace_id uuid references workspaces(id) on delete set null;
alter table workflows add column if not exists workspace_id uuid references workspaces(id) on delete set null;

-- ---------- 3. Booking Links & Meetings ----------
create table if not exists booking_links (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  slug text not null unique,
  title text not null,
  description text,
  host_email text not null,
  duration_minutes int not null default 30 check (duration_minutes between 10 and 180),
  calendar_provider text not null default 'google' check (calendar_provider in ('google', 'outlook', 'ics')),
  meeting_url text,
  active boolean not null default true
);

drop trigger if exists booking_links_updated on booking_links;
create trigger booking_links_updated before update on booking_links
for each row execute function set_updated_at();

insert into booking_links (slug, title, description, host_email, duration_minutes, calendar_provider, active) values (
  'wholesale-call',
  '30-Min Raw Honey Wholesale & Tasting Call',
  'Book a quick call with The Honey Palace Africa Ltd wholesale desk (25L HoReCa & Manufacturer supply, FDA/GSA/Halal certs, tasting sample logistics).',
  'sales@thehoneypalaceafrica.com',
  30,
  'google',
  true
)
on conflict (slug) do nothing;

create table if not exists meetings (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  workspace_id uuid references workspaces(id) on delete set null,
  booking_link_id uuid references booking_links(id) on delete set null,
  lead_id uuid references leads(id) on delete set null,
  host_email text not null,
  attendee_name text,
  attendee_email text,
  attendee_phone text,
  title text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  timezone text not null default 'Africa/Accra',
  calendar_provider text not null default 'google' check (calendar_provider in ('google', 'outlook', 'ics')),
  calendar_url text,
  status text not null default 'booked' check (status in ('booked', 'completed', 'cancelled', 'no_show')),
  handoff_notes text,
  reminder_24h_sent_at timestamptz,
  reminder_1h_sent_at timestamptz
);

create index if not exists meetings_booked_starts_idx on meetings (starts_at asc) where status = 'booked';
create index if not exists meetings_lead_idx on meetings (lead_id, starts_at desc);

drop trigger if exists meetings_updated on meetings;
create trigger meetings_updated before update on meetings
for each row execute function set_updated_at();

-- ---------- 4. Extend quotes for E-Signature & Paystack / Mobile Money ----------
alter table quotes
  add column if not exists esign_status text not null default 'pending' check (esign_status in ('pending', 'signed', 'declined')),
  add column if not exists esign_signer_name text,
  add column if not exists esign_signer_email text,
  add column if not exists esign_signed_at timestamptz,
  add column if not exists esign_ip text,
  add column if not exists esign_token text,
  add column if not exists paystack_reference text,
  add column if not exists paystack_status text not null default 'unpaid' check (paystack_status in ('unpaid', 'pending', 'paid', 'failed')),
  add column if not exists payment_method text default 'paystack' check (payment_method in ('paystack', 'mobile_money', 'bank_transfer')),
  add column if not exists momo_network text;

create unique index if not exists quotes_esign_token_uniq on quotes (esign_token) where esign_token is not null;
create index if not exists quotes_paystack_ref_idx on quotes (paystack_reference) where paystack_reference is not null;

-- ---------- 5. Automated Weekly / Monthly Reports ----------
create table if not exists reports (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  workspace_id uuid references workspaces(id) on delete set null,
  type text not null check (type in ('weekly', 'monthly', 'custom')),
  period_start timestamptz not null,
  period_end timestamptz not null,
  title text not null,
  summary text not null,
  data jsonb not null default '{}'::jsonb,
  generated_by text not null default 'analyst',
  bot_run_id uuid references bot_runs(id) on delete set null,
  delivered_at timestamptz,
  delivery_channels text[] not null default '{}'
);

create index if not exists reports_type_created_idx on reports (type, created_at desc);

-- ---------- 6. Admin-Only Scoped Public API Keys (Hashed Only) ----------
create table if not exists api_keys (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  workspace_id uuid references workspaces(id) on delete set null,
  name text not null,
  key_prefix text not null,
  key_hash text not null unique,
  scopes text[] not null default array['leads:read', 'reports:read'],
  created_by text not null,
  last_used_at timestamptz,
  revoked_at timestamptz
);

create index if not exists api_keys_hash_active_idx on api_keys (key_hash) where revoked_at is null;

-- ---------- 7. Strict RLS & Zero Anon Privileges ----------
do $$
declare
  t text;
begin
  foreach t in array array['workspaces', 'booking_links', 'meetings', 'reports', 'api_keys'] loop
    execute format('alter table %I enable row level security;', t);
    execute format('revoke all on table %I from anon, public;', t);
    execute format('grant select, insert, update, delete on table %I to authenticated;', t);
    execute format('drop policy if exists "%s staff select" on %I;', t, t);
    execute format('create policy "%s staff select" on %I for select to authenticated using (public.is_staff());', t, t);
    execute format('drop policy if exists "%s staff write" on %I;', t, t);
    execute format('create policy "%s staff write" on %I for all to authenticated using (public.current_staff_role() in (''admin'',''manager'',''marketer'',''agent'')) with check (public.current_staff_role() in (''admin'',''manager'',''marketer'',''agent''));', t, t);
  end loop;
end $$;

-- Lock api_keys (including SELECT!) and workspaces writes strictly to admin
drop policy if exists "api_keys staff select" on api_keys;
drop policy if exists "api_keys staff write" on api_keys;
drop policy if exists "api_keys admin all" on api_keys;
create policy "api_keys admin all" on api_keys
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "workspaces staff write" on workspaces;
drop policy if exists "workspaces admin write" on workspaces;
create policy "workspaces admin write" on workspaces
  for all to authenticated using (public.is_admin()) with check (public.is_admin());
