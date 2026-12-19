import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { sanitizeSingleLine, sanitizeText } from "@/lib/sanitize";
import ContentStudioClient, { type ContentCalendarItem, type SocialInboxRow } from "@/components/ContentStudioClient";

export default async function ContentPage() {
  const staff = await requireStaff();
  if (!staff) redirect("/login");

  const sb = supabaseAdmin();
  const [itemsRes, socialRes] = await Promise.all([
    sb.from("content_items").select("*").order("created_at", { ascending: false }).limit(100),
    sb.from("social_inbox_items").select("*").order("received_at", { ascending: false }).limit(60),
  ]);

  const items: ContentCalendarItem[] = (itemsRes.data || []).map((c) => ({
    id: String(c.id),
    created_at: String(c.created_at),
    type: sanitizeSingleLine(c.type, 30),
    platform: sanitizeSingleLine(c.platform, 30),
    title: c.title ? sanitizeSingleLine(c.title, 180) : null,
    body: sanitizeText(c.body, 2000),
    hashtags: Array.isArray(c.hashtags) ? (c.hashtags as string[]) : [],
    status: sanitizeSingleLine(c.status, 30),
    scheduled_at: c.scheduled_at ? String(c.scheduled_at) : null,
    published_at: c.published_at ? String(c.published_at) : null,
    published_external_id: c.published_external_id ? sanitizeSingleLine(c.published_external_id, 120) : null,
    draft_id: c.draft_id ? String(c.draft_id) : null,
    created_by: sanitizeSingleLine(c.created_by, 120),
  }));

  const inbox: SocialInboxRow[] = (socialRes.data || []).map((s) => ({
    id: String(s.id),
    platform: sanitizeSingleLine(s.platform, 30),
    kind: sanitizeSingleLine(s.kind, 30),
    author_name: s.author_name ? sanitizeSingleLine(s.author_name, 120) : null,
    author_handle: s.author_handle ? sanitizeSingleLine(s.author_handle, 120) : null,
    body: sanitizeText(s.body, 1000),
    status: sanitizeSingleLine(s.status, 30),
    reply_draft_id: s.reply_draft_id ? String(s.reply_draft_id) : null,
    received_at: String(s.received_at),
  }));

  return <ContentStudioClient initialItems={items} initialInbox={inbox} canWrite={staff.role !== "viewer"} />;
}
