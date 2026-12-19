-- Enable Row Level Security and configure staff access policies
-- All server-side access uses the service-role key (bypasses RLS) or authenticated staff sessions.
-- Restrict sign-ups in Supabase Auth settings (disable public signups) so only invited staff exist.

alter table leads enable row level security;
alter table lead_activities enable row level security;
alter table bot_conversations enable row level security;
alter table message_templates enable row level security;

do $$ begin
  create policy "staff all leads" on leads for all to authenticated using (true) with check (true);
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "staff all activities" on lead_activities for all to authenticated using (true) with check (true);
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "staff all bot" on bot_conversations for all to authenticated using (true) with check (true);
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "staff all templates" on message_templates for all to authenticated using (true) with check (true);
exception when duplicate_object then null; end $$;
