-- Pro-forma quotes table + latest quote reference & Paystack link stored on leads.

alter table leads
  add column if not exists latest_quote_id text,
  add column if not exists latest_quote_paystack_url text,
  add column if not exists latest_quote_total_pesewas int,
  add column if not exists latest_quote_at timestamptz;

create table if not exists quotes (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  lead_id uuid not null references leads(id) on delete cascade,
  quote_number text not null unique,
  erp_quote_id text,
  paystack_url text,
  mode text not null default 'html_fallback',
  status text not null default 'issued',
  currency text not null default 'GHS',
  items jsonb not null default '[]'::jsonb,
  subtotal_pesewas int not null default 0 check (subtotal_pesewas >= 0),
  discount_type text not null default 'none',
  discount_value numeric(10,2) not null default 0,
  discount_pesewas int not null default 0 check (discount_pesewas >= 0),
  discount_reason text,
  delivery_method text not null default 'accra',
  delivery_address text,
  delivery_fee_pesewas int not null default 0 check (delivery_fee_pesewas >= 0),
  total_pesewas int not null default 0 check (total_pesewas >= 0),
  cover_note text,
  valid_until timestamptz,
  created_by text
);

create index if not exists quotes_lead_idx on quotes(lead_id, created_at desc);

drop trigger if exists quotes_updated on quotes;
create trigger quotes_updated before update on quotes
for each row execute function set_updated_at();

alter table quotes enable row level security;

revoke all on table quotes from anon, public;
grant select, insert, update, delete on table quotes to authenticated;

drop policy if exists "quotes staff select" on quotes;
create policy "quotes staff select" on quotes
  for select to authenticated using (public.is_staff());

drop policy if exists "quotes staff insert" on quotes;
create policy "quotes staff insert" on quotes
  for insert to authenticated with check (public.is_staff());

drop policy if exists "quotes staff update" on quotes;
create policy "quotes staff update" on quotes
  for update to authenticated using (public.is_staff()) with check (public.is_staff());

drop policy if exists "quotes admin delete" on quotes;
create policy "quotes admin delete" on quotes
  for delete to authenticated using (public.is_admin());
