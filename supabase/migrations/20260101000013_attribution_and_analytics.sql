-- Attribution (first-touch & last-touch UTM, landing page, referrer), promo code usage linking,
-- first_contacted_at response-time tracking, and server-side SQL analytics views.

-- ---------- 1. Attribution, response time & promo columns on leads ----------
alter table leads
  add column if not exists first_touch_utm_source text,
  add column if not exists first_touch_utm_medium text,
  add column if not exists first_touch_utm_campaign text,
  add column if not exists first_touch_landing_page text,
  add column if not exists first_touch_referrer text,
  add column if not exists first_touch_at timestamptz,
  add column if not exists last_touch_utm_source text,
  add column if not exists last_touch_utm_medium text,
  add column if not exists last_touch_utm_campaign text,
  add column if not exists last_touch_landing_page text,
  add column if not exists last_touch_referrer text,
  add column if not exists last_touch_at timestamptz,
  add column if not exists first_contacted_at timestamptz,
  add column if not exists promo_codes text[] not null default '{}';

-- Backfill first_touch / last_touch from legacy utm_* columns and first_contacted_at from last_contacted_at
update leads
set
  first_touch_utm_source = coalesce(first_touch_utm_source, utm_source),
  first_touch_utm_medium = coalesce(first_touch_utm_medium, utm_medium),
  first_touch_utm_campaign = coalesce(first_touch_utm_campaign, utm_campaign),
  first_touch_at = coalesce(first_touch_at, created_at),
  last_touch_utm_source = coalesce(last_touch_utm_source, utm_source),
  last_touch_utm_medium = coalesce(last_touch_utm_medium, utm_medium),
  last_touch_utm_campaign = coalesce(last_touch_utm_campaign, utm_campaign),
  last_touch_at = coalesce(last_touch_at, updated_at, created_at),
  first_contacted_at = coalesce(first_contacted_at, last_contacted_at)
where first_touch_at is null
   or last_touch_at is null
   or (first_contacted_at is null and last_contacted_at is not null);

-- Automatically preserve first_contacted_at whenever last_contacted_at is first set
create or replace function preserve_first_contacted_at() returns trigger as $$
begin
  if new.first_contacted_at is null and new.last_contacted_at is not null then
    new.first_contacted_at = new.last_contacted_at;
  end if;
  if tg_op = 'UPDATE' and old.first_contacted_at is not null then
    new.first_contacted_at = old.first_contacted_at;
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists leads_preserve_first_contact on leads;
create trigger leads_preserve_first_contact before insert or update on leads
for each row execute function preserve_first_contacted_at();

-- Indexes for fast aggregation across 10,000+ leads
create index if not exists leads_created_at_idx on leads(created_at desc);
create index if not exists leads_source_stage_idx on leads(source, stage);
create index if not exists leads_track_stage_idx on leads(track, stage);
create index if not exists leads_score_stage_idx on leads(score, stage);
create index if not exists leads_first_contact_idx on leads(first_contacted_at) where first_contacted_at is not null;
create index if not exists leads_first_campaign_idx on leads(first_touch_utm_campaign) where first_touch_utm_campaign is not null;
create index if not exists leads_last_campaign_idx on leads(last_touch_utm_campaign) where last_touch_utm_campaign is not null;
create index if not exists leads_promo_codes_gin_idx on leads using gin(promo_codes);

-- ---------- 2. Promo code usage attribution table ----------
create table if not exists lead_promo_usages (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  lead_id uuid not null references leads(id) on delete cascade,
  promo_code text not null check (promo_code in ('WELCOME10', 'PURE10', 'EXPO15')),
  context text not null default 'lead', -- quote | order | capture | lead
  reference_id text not null default '',
  order_value_ghs numeric(12,2) not null default 0,
  meta jsonb not null default '{}'::jsonb
);

create unique index if not exists lead_promo_usages_dedupe_idx
  on lead_promo_usages(lead_id, promo_code, context, reference_id);
create index if not exists lead_promo_usages_code_idx
  on lead_promo_usages(promo_code, created_at desc);
create index if not exists lead_promo_usages_lead_idx
  on lead_promo_usages(lead_id);

alter table lead_promo_usages enable row level security;

revoke all on table lead_promo_usages from anon, public;
grant select, insert, update, delete on table lead_promo_usages to authenticated;

drop policy if exists "promo_usages staff select" on lead_promo_usages;
create policy "promo_usages staff select" on lead_promo_usages
  for select to authenticated using (public.is_staff());

drop policy if exists "promo_usages staff insert" on lead_promo_usages;
create policy "promo_usages staff insert" on lead_promo_usages
  for insert to authenticated with check (public.is_staff());

drop policy if exists "promo_usages staff update" on lead_promo_usages;
create policy "promo_usages staff update" on lead_promo_usages
  for update to authenticated using (public.is_staff()) with check (public.is_staff());

drop policy if exists "promo_usages admin delete" on lead_promo_usages;
create policy "promo_usages admin delete" on lead_promo_usages
  for delete to authenticated using (public.is_admin());

-- ---------- 3. Server-side SQL aggregate analytics views ----------

-- 3a. Top-level KPI overview + Pearson correlation between AI score and actual won outcome
create or replace view analytics_overview with (security_invoker = true) as
with base as (
  select
    stage,
    score,
    coalesce(est_value_ghs, 0)::numeric as est_value_ghs,
    case
      when coalesce(first_contacted_at, last_contacted_at) is not null
       and coalesce(first_contacted_at, last_contacted_at) >= created_at
      then extract(epoch from (coalesce(first_contacted_at, last_contacted_at) - created_at)) / 60.0
      else null
    end as response_minutes
  from leads
)
select
  count(*)::int as total_leads,
  count(*) filter (where stage = 'won')::int as won_leads,
  count(*) filter (where stage = 'lost')::int as lost_leads,
  count(*) filter (where stage not in ('won', 'lost'))::int as open_leads,
  count(*) filter (where stage in ('won', 'lost'))::int as closed_leads,
  round(
    100.0 * count(*) filter (where stage = 'won') / nullif(count(*) filter (where stage in ('won', 'lost')), 0),
    1
  )::double precision as closed_win_rate_pct,
  round(
    100.0 * count(*) filter (where stage = 'won') / nullif(count(*), 0),
    1
  )::double precision as overall_win_rate_pct,
  coalesce(sum(est_value_ghs) filter (where stage = 'won'), 0)::double precision as won_revenue_ghs,
  coalesce(sum(est_value_ghs) filter (where stage not in ('won', 'lost')), 0)::double precision as pipeline_value_ghs,
  count(response_minutes)::int as contacted_leads,
  round(percentile_cont(0.5) within group (order by response_minutes)::numeric, 1)::double precision as median_response_minutes,
  round(avg(response_minutes)::numeric, 1)::double precision as avg_response_minutes,
  round(percentile_cont(0.9) within group (order by response_minutes)::numeric, 1)::double precision as p90_response_minutes,
  round(
    corr(
      score::double precision,
      case when stage = 'won' then 1.0 else 0.0 end
    ) filter (where stage in ('won', 'lost'))::numeric,
    3
  )::double precision as score_win_correlation
from base;

-- 3b. Funnel conversion by track
create or replace view analytics_funnel_by_track with (security_invoker = true) as
select
  track::text as track,
  count(*)::int as total_leads,
  count(*) filter (where stage = 'new')::int as stage_new,
  count(*) filter (where stage in ('contacted', 'qualified', 'quoted', 'won'))::int as reached_contacted,
  count(*) filter (where stage in ('qualified', 'quoted', 'won'))::int as reached_qualified,
  count(*) filter (where stage in ('quoted', 'won'))::int as reached_quoted,
  count(*) filter (where stage = 'won')::int as won_leads,
  count(*) filter (where stage = 'lost')::int as lost_leads,
  round(
    100.0 * count(*) filter (where stage = 'won') / nullif(count(*) filter (where stage in ('won', 'lost')), 0),
    1
  )::double precision as closed_win_rate_pct,
  round(
    100.0 * count(*) filter (where stage = 'won') / nullif(count(*), 0),
    1
  )::double precision as overall_win_rate_pct,
  coalesce(sum(est_value_ghs) filter (where stage = 'won'), 0)::double precision as won_revenue_ghs,
  coalesce(sum(est_value_ghs) filter (where stage not in ('won', 'lost')), 0)::double precision as pipeline_value_ghs,
  round(avg(score)::numeric, 1)::double precision as avg_score
from leads
group by track
order by count(*) desc;

-- 3c. Funnel conversion, win rate & revenue by source
create or replace view analytics_funnel_by_source with (security_invoker = true) as
with base as (
  select
    coalesce(nullif(trim(source), ''), 'unknown') as source,
    stage,
    coalesce(est_value_ghs, 0)::numeric as est_value_ghs,
    case
      when coalesce(first_contacted_at, last_contacted_at) is not null
       and coalesce(first_contacted_at, last_contacted_at) >= created_at
      then extract(epoch from (coalesce(first_contacted_at, last_contacted_at) - created_at)) / 60.0
      else null
    end as response_minutes
  from leads
)
select
  source,
  count(*)::int as total_leads,
  count(*) filter (where stage in ('contacted', 'qualified', 'quoted', 'won'))::int as reached_contacted,
  count(*) filter (where stage in ('qualified', 'quoted', 'won'))::int as reached_qualified,
  count(*) filter (where stage in ('quoted', 'won'))::int as reached_quoted,
  count(*) filter (where stage = 'won')::int as won_leads,
  count(*) filter (where stage = 'lost')::int as lost_leads,
  count(*) filter (where stage not in ('won', 'lost'))::int as open_leads,
  round(
    100.0 * count(*) filter (where stage = 'won') / nullif(count(*) filter (where stage in ('won', 'lost')), 0),
    1
  )::double precision as closed_win_rate_pct,
  round(
    100.0 * count(*) filter (where stage = 'won') / nullif(count(*), 0),
    1
  )::double precision as overall_win_rate_pct,
  coalesce(sum(est_value_ghs) filter (where stage = 'won'), 0)::double precision as won_revenue_ghs,
  coalesce(sum(est_value_ghs) filter (where stage not in ('won', 'lost')), 0)::double precision as pipeline_value_ghs,
  round(coalesce(avg(est_value_ghs) filter (where stage = 'won'), 0)::numeric, 2)::double precision as avg_won_deal_ghs,
  round(percentile_cont(0.5) within group (order by response_minutes)::numeric, 1)::double precision as median_response_minutes
from base
group by source
order by won_revenue_ghs desc, total_leads desc;

-- 3d. Response time (created_at -> first contact) distribution by track
create or replace view analytics_response_time with (security_invoker = true) as
with resp as (
  select
    track::text as track,
    extract(epoch from (coalesce(first_contacted_at, last_contacted_at) - created_at)) / 60.0 as minutes
  from leads
  where coalesce(first_contacted_at, last_contacted_at) is not null
    and coalesce(first_contacted_at, last_contacted_at) >= created_at
)
select
  track,
  count(*)::int as contacted_count,
  count(*) filter (where minutes <= 15)::int as within_15m,
  count(*) filter (where minutes > 15 and minutes <= 60)::int as within_1h,
  count(*) filter (where minutes > 60 and minutes <= 1440)::int as within_24h,
  count(*) filter (where minutes > 1440)::int as over_24h,
  round(percentile_cont(0.5) within group (order by minutes)::numeric, 1)::double precision as median_minutes,
  round(avg(minutes)::numeric, 1)::double precision as avg_minutes,
  round(percentile_cont(0.9) within group (order by minutes)::numeric, 1)::double precision as p90_minutes
from resp
group by track
order by contacted_count desc;

-- 3e. Weekly lead cohorts (last 16 active weeks)
create or replace view analytics_weekly_cohorts with (security_invoker = true) as
with base as (
  select
    date_trunc('week', created_at)::date as cohort_week,
    stage,
    score,
    coalesce(est_value_ghs, 0)::numeric as est_value_ghs,
    case
      when coalesce(first_contacted_at, last_contacted_at) is not null
       and coalesce(first_contacted_at, last_contacted_at) >= created_at
      then extract(epoch from (coalesce(first_contacted_at, last_contacted_at) - created_at)) / 60.0
      else null
    end as response_minutes
  from leads
)
select
  cohort_week::text as cohort_week,
  count(*)::int as leads_created,
  count(*) filter (where stage in ('contacted', 'qualified', 'quoted', 'won'))::int as contacted_leads,
  count(*) filter (where stage in ('qualified', 'quoted', 'won'))::int as qualified_leads,
  count(*) filter (where stage in ('quoted', 'won'))::int as quoted_leads,
  count(*) filter (where stage = 'won')::int as won_leads,
  count(*) filter (where stage = 'lost')::int as lost_leads,
  round(
    100.0 * count(*) filter (where stage = 'won') / nullif(count(*) filter (where stage in ('won', 'lost')), 0),
    1
  )::double precision as closed_win_rate_pct,
  coalesce(sum(est_value_ghs) filter (where stage = 'won'), 0)::double precision as won_revenue_ghs,
  round(avg(score)::numeric, 1)::double precision as avg_score,
  round(percentile_cont(0.5) within group (order by response_minutes)::numeric, 1)::double precision as median_response_minutes
from base
group by cohort_week
order by cohort_week desc
limit 16;

-- 3f. AI score buckets vs actual win rate (calibration check)
create or replace view analytics_score_vs_win with (security_invoker = true) as
with bucketed as (
  select
    case
      when score < 20 then 1
      when score < 40 then 2
      when score < 60 then 3
      when score < 80 then 4
      else 5
    end as bucket_order,
    case
      when score < 20 then '0-19'
      when score < 40 then '20-39'
      when score < 60 then '40-59'
      when score < 80 then '60-79'
      else '80-100'
    end as score_bucket,
    score,
    stage,
    coalesce(est_value_ghs, 0)::numeric as est_value_ghs
  from leads
)
select
  bucket_order,
  score_bucket,
  count(*)::int as total_leads,
  count(*) filter (where stage in ('won', 'lost'))::int as closed_leads,
  count(*) filter (where stage = 'won')::int as won_leads,
  count(*) filter (where stage = 'lost')::int as lost_leads,
  round(
    100.0 * count(*) filter (where stage = 'won') / nullif(count(*) filter (where stage in ('won', 'lost')), 0),
    1
  )::double precision as closed_win_rate_pct,
  round(
    100.0 * count(*) filter (where stage = 'won') / nullif(count(*), 0),
    1
  )::double precision as overall_win_rate_pct,
  round(avg(score)::numeric, 1)::double precision as avg_score,
  coalesce(sum(est_value_ghs) filter (where stage = 'won'), 0)::double precision as won_revenue_ghs
from bucketed
group by bucket_order, score_bucket
order by bucket_order asc;

-- 3g. Promo code usage & revenue attribution (fan-out free)
create or replace view analytics_promo_attribution with (security_invoker = true) as
with codes(promo_code) as (
  values ('WELCOME10'), ('PURE10'), ('EXPO15')
),
lead_links as (
  select distinct id as lead_id, unnest(promo_codes) as promo_code
  from leads
  where cardinality(promo_codes) > 0
  union
  select distinct lead_id, promo_code
  from lead_promo_usages
),
lead_agg as (
  select
    ll.promo_code,
    count(*)::int as linked_leads,
    count(*) filter (where l.stage = 'won')::int as won_leads,
    count(*) filter (where l.stage in ('won', 'lost'))::int as closed_leads,
    coalesce(sum(l.est_value_ghs) filter (where l.stage = 'won'), 0)::double precision as won_revenue_ghs
  from lead_links ll
  join leads l on l.id = ll.lead_id
  group by ll.promo_code
),
usage_agg as (
  select
    promo_code,
    count(*)::int as usage_events,
    coalesce(sum(order_value_ghs), 0)::double precision as recorded_quote_order_ghs
  from lead_promo_usages
  group by promo_code
)
select
  c.promo_code,
  coalesce(u.usage_events, 0)::int as usage_events,
  coalesce(la.linked_leads, 0)::int as linked_leads,
  coalesce(la.won_leads, 0)::int as won_leads,
  round(
    100.0 * coalesce(la.won_leads, 0) / nullif(coalesce(la.closed_leads, 0), 0),
    1
  )::double precision as closed_win_rate_pct,
  coalesce(la.won_revenue_ghs, 0)::double precision as won_revenue_ghs,
  coalesce(u.recorded_quote_order_ghs, 0)::double precision as recorded_quote_order_ghs
from codes c
left join lead_agg la on la.promo_code = c.promo_code
left join usage_agg u on u.promo_code = c.promo_code
order by linked_leads desc, c.promo_code asc;

-- 3h. First-touch & last-touch campaign attribution (top 20)
create or replace view analytics_campaign_attribution with (security_invoker = true) as
with first_touch as (
  select
    'first_touch'::text as touch_model,
    coalesce(nullif(trim(first_touch_utm_campaign), ''), nullif(trim(utm_campaign), ''), '(direct / none)') as campaign,
    coalesce(nullif(trim(first_touch_utm_source), ''), nullif(trim(utm_source), ''), source) as channel_source,
    count(*)::int as total_leads,
    count(*) filter (where stage = 'won')::int as won_leads,
    round(
      100.0 * count(*) filter (where stage = 'won') / nullif(count(*) filter (where stage in ('won', 'lost')), 0),
      1
    )::double precision as closed_win_rate_pct,
    coalesce(sum(est_value_ghs) filter (where stage = 'won'), 0)::double precision as won_revenue_ghs
  from leads
  group by 1, 2, 3
),
last_touch as (
  select
    'last_touch'::text as touch_model,
    coalesce(nullif(trim(last_touch_utm_campaign), ''), nullif(trim(utm_campaign), ''), '(direct / none)') as campaign,
    coalesce(nullif(trim(last_touch_utm_source), ''), nullif(trim(utm_source), ''), source) as channel_source,
    count(*)::int as total_leads,
    count(*) filter (where stage = 'won')::int as won_leads,
    round(
      100.0 * count(*) filter (where stage = 'won') / nullif(count(*) filter (where stage in ('won', 'lost')), 0),
      1
    )::double precision as closed_win_rate_pct,
    coalesce(sum(est_value_ghs) filter (where stage = 'won'), 0)::double precision as won_revenue_ghs
  from leads
  group by 1, 2, 3
)
select * from (
  (select * from first_touch order by won_revenue_ghs desc, total_leads desc limit 12)
  union all
  (select * from last_touch order by won_revenue_ghs desc, total_leads desc limit 12)
) combined;

-- Revoke anon/public access on all analytics views; allow authenticated staff (enforced via security_invoker + RLS)
revoke all on
  analytics_overview,
  analytics_funnel_by_track,
  analytics_funnel_by_source,
  analytics_response_time,
  analytics_weekly_cohorts,
  analytics_score_vs_win,
  analytics_promo_attribution,
  analytics_campaign_attribution
from anon, public;

grant select on
  analytics_overview,
  analytics_funnel_by_track,
  analytics_funnel_by_source,
  analytics_response_time,
  analytics_weekly_cohorts,
  analytics_score_vs_win,
  analytics_promo_attribution,
  analytics_campaign_attribution
to authenticated;
