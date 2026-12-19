-- Automated multi-step nurture sequences across all 4 tracks.
-- Idempotent migration: safe to re-run without duplicating tables, policies, or seed rows.

create table if not exists sequences (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  slug text not null unique,
  name text not null,
  track lead_track not null,
  active boolean not null default true,
  description text
);

create index if not exists sequences_track_idx on sequences(track, active);

create table if not exists sequence_steps (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  sequence_id uuid not null references sequences(id) on delete cascade,
  step_order int not null check (step_order >= 0),
  day_offset int not null check (day_offset >= 0),
  channel text not null default 'sms' check (channel in ('sms', 'email')),
  purpose text not null default 'transactional' check (purpose in ('transactional', 'marketing')),
  subject text,
  template_id uuid references message_templates(id) on delete set null,
  template_body text,
  ai_prompt text,
  unique (sequence_id, step_order)
);

create index if not exists sequence_steps_seq_idx on sequence_steps(sequence_id, step_order asc);

create table if not exists sequence_enrollments (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sequence_id uuid not null references sequences(id) on delete cascade,
  lead_id uuid not null references leads(id) on delete cascade,
  step int not null default 0 check (step >= 0),
  enrolled_at timestamptz not null default now(),
  next_run_at timestamptz,
  last_run_at timestamptz,
  status text not null default 'active' check (status in ('active', 'paused', 'completed', 'stopped')),
  stopped_reason text
);

create index if not exists sequence_enrollments_due_idx on sequence_enrollments(status, next_run_at asc)
  where status = 'active';
create index if not exists sequence_enrollments_lead_idx on sequence_enrollments(lead_id, created_at desc);
create unique index if not exists sequence_enrollments_active_uniq
  on sequence_enrollments(lead_id, sequence_id)
  where status in ('active', 'paused');

drop trigger if exists sequences_updated on sequences;
create trigger sequences_updated before update on sequences
for each row execute function set_updated_at();

drop trigger if exists sequence_enrollments_updated on sequence_enrollments;
create trigger sequence_enrollments_updated before update on sequence_enrollments
for each row execute function set_updated_at();

-- ---------- RLS (no anon access) ----------
alter table sequences enable row level security;
alter table sequence_steps enable row level security;
alter table sequence_enrollments enable row level security;

revoke all on table sequences, sequence_steps, sequence_enrollments from anon, public;
grant select, insert, update, delete on table sequences, sequence_steps, sequence_enrollments to authenticated;

drop policy if exists "sequences staff select" on sequences;
create policy "sequences staff select" on sequences
  for select to authenticated using (public.is_staff());

drop policy if exists "sequences admin manage" on sequences;
create policy "sequences admin manage" on sequences
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "sequence_steps staff select" on sequence_steps;
create policy "sequence_steps staff select" on sequence_steps
  for select to authenticated using (public.is_staff());

drop policy if exists "sequence_steps admin manage" on sequence_steps;
create policy "sequence_steps admin manage" on sequence_steps
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "sequence_enrollments staff select" on sequence_enrollments;
create policy "sequence_enrollments staff select" on sequence_enrollments
  for select to authenticated using (public.is_staff());

drop policy if exists "sequence_enrollments staff insert" on sequence_enrollments;
create policy "sequence_enrollments staff insert" on sequence_enrollments
  for insert to authenticated with check (public.is_staff());

drop policy if exists "sequence_enrollments staff update" on sequence_enrollments;
create policy "sequence_enrollments staff update" on sequence_enrollments
  for update to authenticated using (public.is_staff()) with check (public.is_staff());

drop policy if exists "sequence_enrollments admin delete" on sequence_enrollments;
create policy "sequence_enrollments admin delete" on sequence_enrollments
  for delete to authenticated using (public.is_admin());

-- ---------- Seed 4 dossier sequences ----------
insert into sequences (slug, name, track, active, description) values
(
  'b2c_nurture',
  'Track 1: B2C Purity & Refill Nurture',
  'b2c',
  true,
  'Day 0 purity guide + WELCOME10, Day 3 five home purity tests, Day 7 personalised offer, Day 30 refill prompt.'
),
(
  'horeca_nurture',
  'Track 2: HoReCa & Retail Nurture',
  'horeca',
  true,
  'Wholesale rate card, tasting sample kit follow-up, and monthly restock check-in.'
),
(
  'manufacturer_nurture',
  'Track 3: Manufacturer & Institutional Nurture',
  'manufacturer',
  true,
  'Wholesale spec pack, FDA/GSA/Halal compliance pack, and volume quote chaser.'
),
(
  'csr_beekeeping_nurture',
  'Track 4: NGO / CSR & Beekeeping Nurture',
  'csr_beekeeping',
  true,
  'Impact brochure, GIZ & smallholder case study, and scoping call proposal.'
)
on conflict (slug) do nothing;

-- ---------- Seed sequence_steps (idempotent via unique (sequence_id, step_order)) ----------
-- 1. B2C steps (Day 0, Day 3, Day 7, Day 30)
insert into sequence_steps (sequence_id, step_order, day_offset, channel, purpose, subject, template_id, template_body, ai_prompt)
select
  s.id,
  v.step_order,
  v.day_offset,
  v.channel,
  v.purpose,
  v.subject,
  (select t.id from message_templates t where t.name = v.template_name limit 1),
  v.template_body,
  v.ai_prompt
from sequences s
cross join (
  values
  (
    0, 0, 'sms', 'transactional', null, 'B2C welcome + coupon',
    'Hi {{name}}! Thanks for reaching out to The Honey Palace Africa. Here is your 5 Home Tests to Spot Fake Honey guide + 10% off your first order with code WELCOME10. Raw, Ghana FDA & Halal certified honey. Reply STOP to opt out.',
    null
  ),
  (
    1, 3, 'sms', 'transactional', null, null,
    'Hi {{name}}, quick tip from The Honey Palace Africa: test any honey at home with our 5 purity checks (water glass, swirl, thumb bead, paper towel, matchstick). Ours is cold-extracted (<18% moisture) & FDA/GSA/Halal certified. Questions? WhatsApp +233 50 260 6270.',
    null
  ),
  (
    2, 7, 'sms', 'marketing', null, null,
    'Hi {{name}}, ready for pure raw Ghanaian honey? Our 1L bestseller is GHS 80 and Family Value Pack is GHS 265.50 — use WELCOME10 for 10% off with same-day/24h Accra delivery. Reply STOP to opt out.',
    'Write a warm, concise B2C SMS offer referencing our 1L bestseller (GHS 80) or Family Value Pack (GHS 265.50), code WELCOME10, and same-day/24h Accra delivery.'
  ),
  (
    3, 30, 'sms', 'marketing', null, null,
    'Hi {{name}}, time for a raw honey refill? Order your next 1L (GHS 80) or 2.5L gallon (GHS 170) from The Honey Palace Africa with code PURE10. Same-day Accra & 1-3 day nationwide delivery. Reply STOP to opt out.',
    null
  )
) as v(step_order, day_offset, channel, purpose, subject, template_name, template_body, ai_prompt)
where s.slug = 'b2c_nurture'
on conflict (sequence_id, step_order) do nothing;

-- 2. HoReCa steps (Day 0 rate card, Day 3 sample kit follow-up, Day 28 monthly restock check)
insert into sequence_steps (sequence_id, step_order, day_offset, channel, purpose, subject, template_id, template_body, ai_prompt)
select
  s.id,
  v.step_order,
  v.day_offset,
  v.channel,
  v.purpose,
  v.subject,
  (select t.id from message_templates t where t.name = v.template_name limit 1),
  v.template_body,
  v.ai_prompt
from sequences s
cross join (
  values
  (
    0, 0, 'email', 'transactional', 'The Honey Palace Africa — Wholesale Rate Card & Sample Kit', 'HoReCa sample offer',
    'Hello {{name}}, thank you for contacting The Honey Palace Africa. We supply Ghana FDA, GSA, and 100% Halal certified raw honey to hotels, cafes, bakeries, and supermarkets (25L jerrycan GHS 1,500 / promo GHS 1,380; Honey Sachet Box GHS 225) with Pro Forma and Commercial Tax Invoices. May we send a tasting sample kit?',
    null
  ),
  (
    1, 3, 'sms', 'transactional', null, null,
    'Hello {{name}}, following up from The Honey Palace Africa — would you like us to drop off a complimentary tasting sample kit and wholesale rate card for {{company}}? WhatsApp +233 50 260 6270.',
    'Write a concise HoReCa follow-up SMS offering to deliver a tasting sample kit and confirm monthly restock preferences.'
  ),
  (
    2, 28, 'email', 'transactional', 'Monthly Honey Restock Check-In — The Honey Palace Africa', null,
    'Hello {{name}}, checking in from The Honey Palace Africa ahead of next month''s kitchen and buffet schedule. Let us know if you would like to book your next 25L jerrycan or Honey Sachet Box delivery with an official tax invoice.',
    null
  )
) as v(step_order, day_offset, channel, purpose, subject, template_name, template_body, ai_prompt)
where s.slug = 'horeca_nurture'
on conflict (sequence_id, step_order) do nothing;

-- 3. Manufacturer steps (Day 0 spec pack, Day 4 compliance pack, Day 10 volume quote chaser)
insert into sequence_steps (sequence_id, step_order, day_offset, channel, purpose, subject, template_id, template_body, ai_prompt)
select
  s.id,
  v.step_order,
  v.day_offset,
  v.channel,
  v.purpose,
  v.subject,
  (select t.id from message_templates t where t.name = v.template_name limit 1),
  v.template_body,
  v.ai_prompt
from sequences s
cross join (
  values
  (
    0, 0, 'email', 'transactional', 'Wholesale Spec Pack — The Honey Palace Africa', 'Manufacturer spec pack',
    'Dear {{name}}, thank you for your enquiry. We supply cold-extracted raw Ghanaian honey (<18% moisture, unpasteurised, never heated above 35-40C) in 25L jerrycans through to metric-ton drums, plus pure beeswax. What monthly volume are you planning?',
    null
  ),
  (
    1, 4, 'email', 'transactional', 'FDA, GSA & Halal Compliance Pack — The Honey Palace Africa', null,
    'Dear {{name}}, sharing our compliance overview for your QA and procurement review: The Honey Palace Africa is Ghana FDA licensed & certified, Ghana Standards Authority (GSA) certified, and 100% Halal certified, issuing official Pro Forma and Commercial Tax Invoices.',
    null
  ),
  (
    2, 10, 'email', 'transactional', 'Following Up on Your Bulk Volume Quote', null,
    'Dear {{name}}, following up on your bulk honey and beeswax requirements. Reply with your target monthly volume and preferred delivery location so our B2B desk (purchases@thehoneypalaceafrica.com) can issue a custom Pro Forma quote.',
    'Write a concise B2B manufacturer quote-chaser email asking for their target monthly volume and preferred packaging (25L jerrycans or drums) so we can prepare a custom Pro Forma Invoice.'
  )
) as v(step_order, day_offset, channel, purpose, subject, template_name, template_body, ai_prompt)
where s.slug = 'manufacturer_nurture'
on conflict (sequence_id, step_order) do nothing;

-- 4. CSR / Beekeeping steps (Day 0 impact brochure, Day 5 case study, Day 12 call proposal)
insert into sequence_steps (sequence_id, step_order, day_offset, channel, purpose, subject, template_id, template_body, ai_prompt)
select
  s.id,
  v.step_order,
  v.day_offset,
  v.channel,
  v.purpose,
  v.subject,
  (select t.id from message_templates t where t.name = v.template_name limit 1),
  v.template_body,
  v.ai_prompt
from sequences s
cross join (
  values
  (
    0, 0, 'email', 'transactional', 'Impact & Turnkey Apiary Brochure — The Honey Palace Africa', 'CSR / beekeeping intro',
    'Dear {{name}}, thank you for connecting with The Honey Palace Africa. We have trained 3,000+ smallholder beekeepers and deployed 5,000+ modern hives across Ghana with partners including GIZ, Tullow Oil, and the Forestry Commission. We would love to share our impact brochure.',
    null
  ),
  (
    1, 5, 'email', 'transactional', 'Case Study: Rural Women & Youth Beekeeping Impact', null,
    'Dear {{name}}, here is a brief highlight from our rural livelihood work: in partnership with GIZ, we trained 200 women and youth beekeepers with Kenya Top Bar and Langstroth hives, protective wear, and fair-trade 100% off-take buy-back so communities earn reliable income.',
    null
  ),
  (
    2, 12, 'email', 'transactional', 'Scoping Call Proposal — Turnkey Apiary & ESG Programme', null,
    'Dear {{name}}, would you have 20 minutes next week for a scoping call on a turnkey apiary establishment, outgrower programme, or commercial beekeeping training tailored to your community goals?',
    'Write a warm, professional CSR/ESG email proposing a 20-minute scoping call to design a turnkey apiary establishment or rural beekeeping livelihood programme.'
  )
) as v(step_order, day_offset, channel, purpose, subject, template_name, template_body, ai_prompt)
where s.slug = 'csr_beekeeping_nurture'
on conflict (sequence_id, step_order) do nothing;
