-- Phase 3: Content, Social & Automation
-- Additive, idempotent migration with strict RLS and zero anon/PUBLIC privileges.

-- ---------- 1. Content Items (Calendar, Repurposing, Approval-Gated Publishing) ----------
create table if not exists content_items (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  type text not null default 'social_post' check (type in ('social_post', 'blog', 'newsletter', 'thread', 'graphic_card')),
  platform text not null check (platform in ('linkedin', 'x', 'facebook', 'instagram', 'blog', 'newsletter')),
  title text,
  body text not null,
  media jsonb not null default '{}'::jsonb,
  hashtags text[] not null default '{}',
  seo_keywords text[] not null default '{}',
  source_update_id uuid,
  draft_id uuid references drafts(id) on delete set null,
  status text not null default 'draft' check (status in ('draft', 'approved', 'scheduled', 'published', 'rejected')),
  scheduled_at timestamptz,
  published_at timestamptz,
  published_external_id text,
  publish_error text,
  created_by text not null default 'content_writer',
  bot_run_id uuid references bot_runs(id) on delete set null
);

create index if not exists content_items_status_sched_idx on content_items (status, scheduled_at asc);
create index if not exists content_items_draft_idx on content_items (draft_id);

drop trigger if exists content_items_updated on content_items;
create trigger content_items_updated before update on content_items
for each row execute function set_updated_at();

-- ---------- 2. Social Inbox Items ----------
create table if not exists social_inbox_items (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  platform text not null check (platform in ('linkedin', 'x', 'facebook', 'instagram')),
  kind text not null default 'comment' check (kind in ('comment', 'dm', 'mention')),
  external_id text unique,
  author_name text,
  author_handle text,
  post_ref text,
  body text not null,
  lead_id uuid references leads(id) on delete set null,
  status text not null default 'open' check (status in ('open', 'draft_ready', 'replied', 'ignored')),
  reply_draft_id uuid references drafts(id) on delete set null,
  received_at timestamptz not null default now()
);

create index if not exists social_inbox_status_idx on social_inbox_items (status, received_at desc);

drop trigger if exists social_inbox_items_updated on social_inbox_items;
create trigger social_inbox_items_updated before update on social_inbox_items
for each row execute function set_updated_at();

-- ---------- 3. Dynamic Audience Segments ----------
create table if not exists segments (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  slug text not null unique,
  name text not null,
  description text,
  rules jsonb not null default '{}'::jsonb,
  dynamic boolean not null default true,
  created_by text not null default 'system'
);

drop trigger if exists segments_updated on segments;
create trigger segments_updated before update on segments
for each row execute function set_updated_at();

insert into segments (slug, name, description, rules, dynamic, created_by) values
  ('horeca_buyers', 'HoReCa & Bulk Hospitality Buyers', 'Consented hotels, restaurants, and bakeries.', '{"tracks":["horeca"],"requireMarketingConsent":true}', true, 'system'),
  ('consented_b2c_refills', 'Consented B2C Refill Households', 'Consented household honey buyers eligible for refill campaigns.', '{"tracks":["b2c"],"requireMarketingConsent":true}', true, 'system'),
  ('hot_uncontacted_leads', 'Hot Consented Prospects (Score 70+)', 'High-scoring consented leads across all tracks.', '{"minScore":70,"requireMarketingConsent":true}', true, 'system')
on conflict (slug) do nothing;

-- ---------- 4. Email Marketing Campaigns, Drip, Behaviour Triggers & A/B Tests ----------
create table if not exists campaigns (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  name text not null,
  type text not null default 'newsletter' check (type in ('newsletter', 'drip', 'behaviour_trigger', 'ab_test')),
  audience_segment_id uuid references segments(id) on delete set null,
  status text not null default 'draft' check (status in ('draft', 'approved', 'scheduled', 'running', 'completed', 'paused')),
  subject text not null,
  blocks jsonb not null default '[]'::jsonb,
  rendered_html text,
  rendered_text text,
  trigger_event text check (trigger_event in ('email_opened', 'email_clicked', 'pricing_visited', 'form_abandoned')),
  ab_enabled boolean not null default false,
  ab_metric text not null default 'open_rate' check (ab_metric in ('open_rate', 'click_rate', 'reply_rate')),
  ab_min_sample_size int not null default 20 check (ab_min_sample_size >= 2),
  ab_variant_a jsonb not null default '{}'::jsonb,
  ab_variant_b jsonb not null default '{}'::jsonb,
  ab_winner text check (ab_winner in ('A', 'B')),
  ab_winner_decided_at timestamptz,
  approval_draft_id uuid references drafts(id) on delete set null,
  metrics jsonb not null default '{"sent":0,"delivered":0,"opened":0,"clicked":0,"replied":0,"bounced":0,"unsubscribed":0}'::jsonb,
  scheduled_at timestamptz,
  created_by text not null default 'system'
);

create index if not exists campaigns_status_idx on campaigns (status, created_at desc);

drop trigger if exists campaigns_updated on campaigns;
create trigger campaigns_updated before update on campaigns
for each row execute function set_updated_at();

-- ---------- 5. DB-Backed Landing Pages, Forms & Lead Magnets ----------
create table if not exists landing_pages (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  slug text not null unique,
  title text not null,
  headline text not null,
  subheadline text,
  cta_label text not null default 'Get Free Guide',
  track lead_track not null default 'b2c',
  fields jsonb not null default '["name","phone","email","company"]'::jsonb,
  theme text not null default 'monochrome' check (theme in ('monochrome', 'honey_gold', 'minimal')),
  lead_magnet_title text,
  lead_magnet_url text,
  lead_magnet_summary text,
  exit_intent_offer text,
  seo_keywords text[] not null default '{}',
  status text not null default 'draft' check (status in ('draft', 'published', 'archived')),
  visits_count int not null default 0,
  submissions_count int not null default 0,
  created_by text not null default 'system'
);

drop trigger if exists landing_pages_updated on landing_pages;
create trigger landing_pages_updated before update on landing_pages
for each row execute function set_updated_at();

insert into landing_pages (
  slug, title, headline, subheadline, cta_label, track, theme,
  lead_magnet_title, lead_magnet_url, lead_magnet_summary, exit_intent_offer, seo_keywords, status, created_by
) values (
  'free-purity-guide',
  'Free Ghanaian Honey Purity Guide',
  '5 Proven Home Tests to Spot Fake vs 100% Pure Raw Honey',
  'Download The Honey Palace Africa Ltd illustrated guide + claim 10% off your first raw Ghanaian honey jar with code WELCOME10.',
  'Send Me the Free Guide',
  'b2c',
  'monochrome',
  '5 Home Tests to Spot Pure vs Fake Ghanaian Honey',
  '/purity-guide',
  'Learn the thumb test, water-dissolve test, flame test, vinegar foam test, and natural crystallisation check — backed by Ghana FDA, GSA & Halal standards.',
  'Use WELCOME10 for 10% off your first raw honey order (250ml to 5L or 25L bulk)',
  array['pure raw honey ghana', 'test real honey at home', 'fda certified honey accra', 'bulk raw honey ghana'],
  'published',
  'system'
)
on conflict (slug) do nothing;

-- ---------- 6. Consent-Gated Visitor & Behaviour Tracking ----------
create table if not exists visitor_events (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  visitor_id text not null,
  lead_id uuid references leads(id) on delete set null,
  event_type text not null check (event_type in (
    'page_view', 'pricing_visited', 'form_started', 'form_abandoned', 'form_submitted',
    'lead_magnet_delivered', 'email_opened', 'email_clicked'
  )),
  page_path text,
  landing_page_slug text,
  consent_granted boolean not null default false,
  metadata jsonb not null default '{}'::jsonb
);

create index if not exists visitor_events_lead_idx on visitor_events (lead_id, created_at desc);
create index if not exists visitor_events_type_idx on visitor_events (event_type, created_at desc);

-- ---------- 7. Visual Automation Workflows, Versions & Retry Runs ----------
create table if not exists workflows (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  name text not null,
  description text,
  status text not null default 'draft' check (status in ('active', 'paused', 'draft')),
  current_version int not null default 1 check (current_version >= 1),
  trigger_type text not null check (trigger_type in (
    'new_lead', 'score_change', 'reply_received', 'form_submit', 'no_response_days', 'stage_change', 'webhook'
  )),
  definition jsonb not null default '{"conditions":[],"actions":[]}'::jsonb,
  created_by text not null default 'system'
);

create index if not exists workflows_trigger_status_idx on workflows (trigger_type, status);

drop trigger if exists workflows_updated on workflows;
create trigger workflows_updated before update on workflows
for each row execute function set_updated_at();

create table if not exists workflow_versions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  workflow_id uuid not null references workflows(id) on delete cascade,
  version int not null check (version >= 1),
  trigger_type text not null,
  definition jsonb not null,
  created_by text not null default 'system',
  unique (workflow_id, version)
);

create table if not exists workflow_runs (
  id uuid primary key default gen_random_uuid(),
  workflow_id uuid not null references workflows(id) on delete cascade,
  workflow_version int not null,
  lead_id uuid references leads(id) on delete set null,
  trigger_event text not null,
  status text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'retrying', 'failed', 'skipped_paused')),
  attempts int not null default 0 check (attempts >= 0),
  max_attempts int not null default 3 check (max_attempts >= 1),
  next_retry_at timestamptz,
  action_results jsonb not null default '[]'::jsonb,
  error text,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);

create index if not exists workflow_runs_wf_started_idx on workflow_runs (workflow_id, started_at desc);
create index if not exists workflow_runs_retry_idx on workflow_runs (next_retry_at asc) where status = 'retrying';

-- ---------- 8. Strict RLS & Zero Anon Privileges ----------
do $$
declare
  t text;
begin
  foreach t in array array[
    'content_items', 'social_inbox_items', 'segments', 'campaigns',
    'landing_pages', 'visitor_events', 'workflows', 'workflow_versions', 'workflow_runs'
  ] loop
    execute format('alter table %I enable row level security;', t);
    execute format('revoke all on table %I from anon, public;', t);
    execute format('grant select, insert, update, delete on table %I to authenticated;', t);
    execute format('drop policy if exists "%s staff select" on %I;', t, t);
    execute format('create policy "%s staff select" on %I for select to authenticated using (public.is_staff());', t, t);
    execute format('drop policy if exists "%s staff write" on %I;', t, t);
    execute format('create policy "%s staff write" on %I for all to authenticated using (public.current_staff_role() in (''admin'',''manager'',''marketer'',''agent'')) with check (public.current_staff_role() in (''admin'',''manager'',''marketer'',''agent''));', t, t);
  end loop;
end $$;
