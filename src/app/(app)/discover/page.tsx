import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { sanitizeSingleLine, sanitizeText } from "@/lib/sanitize";
import LeadEngineStudio, {
  type DiscoveryRunSummary,
  type PromptChatSessionItem,
  type SavedLeadPromptItem,
} from "@/components/LeadEngineStudio";
import type { DiscoveredLead, DiscoveryMode, PromptChatMessage } from "@/lib/lead-engine";
import type { Track } from "@/lib/knowledge";

export default async function DiscoverPage() {
  const staff = await requireStaff();
  if (!staff) redirect("/login");

  const sb = supabaseAdmin();
  const safeEmail = staff.email.replace(/[,()]/g, "");

  const [promptsRes, chatsRes, runsRes] = await Promise.all([
    sb
      .from("lead_prompts")
      .select("id,created_at,owner_email,title,track,location,niche,prompt,search_queries,outreach_angle,shared")
      .or(`shared.eq.true,owner_email.ilike.${safeEmail}`)
      .order("created_at", { ascending: false })
      .limit(30),
    (staff.role === "admin"
      ? sb.from("prompt_chat_sessions").select("id,created_at,updated_at,owner_email,title,track,location,messages")
      : sb
          .from("prompt_chat_sessions")
          .select("id,created_at,updated_at,owner_email,title,track,location,messages")
          .ilike("owner_email", staff.email)
    )
      .order("updated_at", { ascending: false })
      .limit(25),
    (staff.role === "admin"
      ? sb.from("discovery_runs").select("id,created_at,actor_email,prompt,track,location,mode,urls_scraped,leads_found,leads_imported,results,notes")
      : sb
          .from("discovery_runs")
          .select("id,created_at,actor_email,prompt,track,location,mode,urls_scraped,leads_found,leads_imported,results,notes")
          .ilike("actor_email", staff.email)
    )
      .order("created_at", { ascending: false })
      .limit(15),
  ]);

  const savedPrompts: SavedLeadPromptItem[] = (promptsRes.data || []).map((p) => ({
    id: String(p.id),
    created_at: String(p.created_at),
    owner_email: sanitizeSingleLine(p.owner_email, 200),
    title: sanitizeSingleLine(p.title, 120),
    track: (sanitizeSingleLine(p.track, 30) || "horeca") as Track,
    location: sanitizeSingleLine(p.location, 120) || "Accra, Ghana",
    niche: sanitizeSingleLine(p.niche, 120),
    prompt: sanitizeText(p.prompt, 1500),
    search_queries: Array.isArray(p.search_queries)
      ? p.search_queries.map((q: unknown) => sanitizeSingleLine(String(q), 200)).filter(Boolean)
      : [],
    outreach_angle: p.outreach_angle ? sanitizeText(p.outreach_angle, 500) : null,
    shared: Boolean(p.shared),
  }));

  const chatSessions: PromptChatSessionItem[] = (chatsRes.data || []).map((c) => ({
    id: String(c.id),
    created_at: String(c.created_at),
    updated_at: String(c.updated_at || c.created_at),
    title: sanitizeSingleLine(c.title, 100) || "Untitled chat",
    track: (sanitizeSingleLine(c.track, 30) || "horeca") as Track,
    location: sanitizeSingleLine(c.location, 120) || "Accra, Ghana",
    messages: Array.isArray(c.messages) ? (c.messages as PromptChatMessage[]) : [],
  }));

  const recentRuns: DiscoveryRunSummary[] = (runsRes.data || []).map((r) => ({
    id: String(r.id),
    created_at: String(r.created_at),
    actor_email: sanitizeSingleLine(r.actor_email, 200),
    prompt: sanitizeText(r.prompt, 1500),
    track: (sanitizeSingleLine(r.track, 30) || "unknown") as Track,
    location: sanitizeSingleLine(r.location, 120) || "Ghana",
    mode: (sanitizeSingleLine(r.mode, 30) || "demo_simulated") as DiscoveryMode,
    urls_scraped: Number(r.urls_scraped || 0),
    leads_found: Number(r.leads_found || 0),
    leads_imported: Number(r.leads_imported || 0),
    notes: r.notes ? sanitizeText(r.notes, 500) : "",
    results: Array.isArray(r.results) ? (r.results as Array<DiscoveredLead & { in_crm?: boolean }>) : [],
  }));

  const liveAiEnabled = Boolean(process.env.GEMINI_API_KEY?.trim());

  return (
    <LeadEngineStudio
      initialSavedPrompts={savedPrompts}
      initialChatSessions={chatSessions}
      initialRuns={recentRuns}
      liveAiEnabled={liveAiEnabled}
      currentUserEmail={staff.email}
      isAdmin={staff.role === "admin"}
    />
  );
}
