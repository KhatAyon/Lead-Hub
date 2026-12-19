import Link from "next/link";
import { redirect } from "next/navigation";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { requireStaff } from "@/lib/supabase/server";
import { STAGES } from "@/lib/format";
import { sanitizeSingleLine } from "@/lib/sanitize";
import { isLegacyUnconfirmed } from "@/lib/compliance";
import { getLeadSlaStatus, listActiveStaff } from "@/lib/team";
import {
  buildLeadCursorFilter,
  buildLeadPrevCursorFilter,
  decodeLeadCursor,
  encodeLeadCursor,
} from "@/lib/pagination";

const DISPLAY_PAGE_SIZE = 10;
import SavedViewsBar, { type SavedViewItem } from "@/components/SavedViewsBar";
import LeadsFilterBar from "@/components/LeadsFilterBar";
import LeadsTableClient, { type LeadRowItem } from "@/components/LeadsTableClient";

const ALLOWED_TRACKS = new Set(["b2c", "horeca", "manufacturer", "csr_beekeeping", "unknown"]);
const ALLOWED_STAGES = new Set<string>(STAGES);
const ALLOWED_TEMPS = new Set(["hot", "warm", "cold"]);

type SP = {
  q?: string;
  track?: string;
  stage?: string;
  temp?: string;
  assigned?: string;
  cursor?: string;
  dir?: string;
  page?: string;
};

function buildPageHref(
  sp: SP,
  nextCursor?: string | null,
  nextPage?: number,
  dir?: "next" | "prev"
): string {
  const p = new URLSearchParams();
  if (sp.q) p.set("q", sp.q);
  if (sp.track) p.set("track", sp.track);
  if (sp.stage) p.set("stage", sp.stage);
  if (sp.temp) p.set("temp", sp.temp);
  if (sp.assigned) p.set("assigned", sp.assigned);
  if (nextCursor) p.set("cursor", nextCursor);
  if (dir === "prev" && nextCursor) p.set("dir", "prev");
  if (nextPage && nextPage > 1) p.set("page", String(nextPage));
  const qs = p.toString();
  return qs ? `/leads?${qs}` : "/leads";
}

export default async function Leads({ searchParams }: { searchParams: Promise<SP> }) {
  const staff = await requireStaff();
  if (!staff) redirect("/login");
  const sp = await searchParams;
  const sb = supabaseAdmin();

  const decodedCursor = decodeLeadCursor(sp.cursor);
  const isPrev = Boolean(decodedCursor && sp.dir === "prev");
  const pageNum = Math.max(1, Number.parseInt(sp.page || "1", 10) || 1);

  let query = sb
    .from("leads")
    .select(
      "id,name,company,phone,email,track,stage,temperature,score,est_value_ghs,source,assigned_to,created_at,first_contacted_at,last_contacted_at,sla_due_at,next_followup_at,opted_out,marketing_consent,consent_status,tags"
    )
    .order("score", { ascending: isPrev })
    .order("created_at", { ascending: isPrev })
    .order("id", { ascending: isPrev })
    .limit(DISPLAY_PAGE_SIZE + 1);

  if (staff.role === "agent") {
    const safeEmail = staff.email.replace(/[,()]/g, "");
    query = query.or(`assigned_to.is.null,assigned_to.ilike.${safeEmail}`);
  }

  if (sp.track && ALLOWED_TRACKS.has(sp.track)) query = query.eq("track", sp.track);
  if (sp.stage && ALLOWED_STAGES.has(sp.stage)) query = query.eq("stage", sp.stage);
  if (sp.temp && ALLOWED_TEMPS.has(sp.temp)) query = query.eq("temperature", sp.temp);
  if (sp.assigned === "unassigned") {
    query = query.is("assigned_to", null);
  } else if (sp.assigned && sp.assigned.includes("@") && staff.role === "admin") {
    query = query.ilike("assigned_to", sanitizeSingleLine(sp.assigned, 200));
  }

  if (sp.q) {
    const q = sanitizeSingleLine(sp.q, 100).replace(/[%,()*\\]/g, " ").trim();
    if (q) {
      query = query.ilike("search_text", `%${q}%`);
    }
  }

  if (decodedCursor) {
    // Coarse B-tree Index Cond bound eliminates scanning prior score buckets on leads_cursor_score_idx
    query = isPrev
      ? query.gte("score", decodedCursor.s).or(buildLeadPrevCursorFilter(decodedCursor))
      : query.lte("score", decodedCursor.s).or(buildLeadCursorFilter(decodedCursor));
  }

  const [leadsRes, staffList, viewsRes, seqRes] = await Promise.all([
    query,
    listActiveStaff(sb),
    sb
      .from("saved_views")
      .select("id,name,owner_email,shared,filters")
      .or(`shared.eq.true,owner_email.ilike.${staff.email.replace(/[,()]/g, "")}`)
      .order("created_at", { ascending: false })
      .limit(20),
    staff.role === "admin"
      ? sb.from("sequences").select("id,name,track").eq("active", true).order("track", { ascending: true })
      : Promise.resolve({ data: [] }),
  ]);

  const rawRows = leadsRes.data || [];
  const hasExtra = rawRows.length > DISPLAY_PAGE_SIZE;
  const slicedRows = hasExtra ? rawRows.slice(0, DISPLAY_PAGE_SIZE) : rawRows;
  const pageRows = isPrev ? [...slicedRows].reverse() : slicedRows;

  const hasPrev = isPrev ? hasExtra : Boolean(decodedCursor);
  const hasNext = isPrev ? pageRows.length > 0 : hasExtra;

  const prevCursor =
    hasPrev && pageRows.length > 0
      ? encodeLeadCursor({
          score: Number(pageRows[0].score || 0),
          created_at: String(pageRows[0].created_at),
          id: String(pageRows[0].id),
        })
      : null;

  const nextCursor =
    hasNext && pageRows.length > 0
      ? encodeLeadCursor({
          score: Number(pageRows[pageRows.length - 1].score || 0),
          created_at: String(pageRows[pageRows.length - 1].created_at),
          id: String(pageRows[pageRows.length - 1].id),
        })
      : null;

  const now = new Date();
  const items: LeadRowItem[] = pageRows.map((l) => {
    const sla = getLeadSlaStatus(l, now);
    return {
      id: String(l.id),
      name: sanitizeSingleLine(l.name, 120) || "Unnamed",
      company: sanitizeSingleLine(l.company, 120) || null,
      phone: sanitizeSingleLine(l.phone, 40) || null,
      email: sanitizeSingleLine(l.email, 200) || null,
      track: sanitizeSingleLine(l.track, 40) || "unknown",
      stage: sanitizeSingleLine(l.stage, 30) || "new",
      temperature: sanitizeSingleLine(l.temperature, 20) || "cold",
      score: Number(l.score || 0),
      est_value_ghs: Number(l.est_value_ghs || 0),
      source: sanitizeSingleLine(l.source, 60) || "manual",
      assigned_to: l.assigned_to ? sanitizeSingleLine(l.assigned_to, 120) : null,
      next_followup_at: l.next_followup_at ? String(l.next_followup_at) : null,
      opted_out: Boolean(l.opted_out),
      legacy_unconfirmed: isLegacyUnconfirmed(l),
      sla_overdue: sla.overdue,
      sla_label: sla.label,
    };
  });

  const savedViews: SavedViewItem[] = (viewsRes.data || []).map((v) => ({
    id: String(v.id),
    name: sanitizeSingleLine(v.name, 80),
    owner_email: sanitizeSingleLine(v.owner_email, 200),
    shared: Boolean(v.shared),
    filters: (v.filters && typeof v.filters === "object" ? v.filters : {}) as SavedViewItem["filters"],
  }));

  const staffOptions =
    staffList.length > 0
      ? staffList.map((m) => ({ email: m.email, display_name: m.display_name }))
      : [{ email: staff.email, display_name: null }];

  const sequences = (seqRes.data || []).map((s) => ({
    id: String(s.id),
    name: sanitizeSingleLine(s.name, 120),
    track: sanitizeSingleLine(s.track, 40),
  }));

  return (
    <>
      <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
        <div>
          <h1>All leads</h1>
          <p className="small muted" style={{ margin: 0 }}>
            Page {pageNum} · Showing {items.length} leads (10 per page — click any row for full details).
          </p>
        </div>
        <Link href="/leads/new" className="btn">
          + Add lead
        </Link>
      </div>

      <SavedViewsBar
        currentFilters={{
          q: sp.q,
          track: sp.track,
          stage: sp.stage,
          temp: sp.temp,
          assigned: sp.assigned,
        }}
        savedViews={savedViews}
        isAdmin={staff.role === "admin"}
        currentUserEmail={staff.email}
      />

      <LeadsFilterBar
        initialFilters={{
          q: sp.q,
          track: sp.track,
          stage: sp.stage,
          temp: sp.temp,
          assigned: sp.assigned,
        }}
        isAdmin={staff.role === "admin"}
        staffOptions={staffOptions}
      />

      <LeadsTableClient
        leads={items}
        staffOptions={staffOptions}
        sequences={sequences}
        isAdmin={staff.role === "admin"}
        currentUserEmail={staff.email}
      />

      <nav className="row" aria-label="Pagination" style={{ justifyContent: "space-between", marginTop: 14 }}>
        <div className="row" style={{ gap: 6 }}>
          {hasPrev && pageNum > 2 && (
            <Link href={buildPageHref(sp, null, 1)} className="btn ghost">
              ⇤ First
            </Link>
          )}
          {hasPrev && (
            <Link
              href={
                pageNum <= 2
                  ? buildPageHref(sp, null, 1)
                  : buildPageHref(sp, prevCursor, Math.max(1, pageNum - 1), "prev")
              }
              className="btn ghost"
            >
              ← Previous 10
            </Link>
          )}
        </div>
        <span className="small muted">Page {pageNum}</span>
        <div>
          {nextCursor && (
            <Link href={buildPageHref(sp, nextCursor, pageNum + 1, "next")} className="btn">
              Next 10 →
            </Link>
          )}
        </div>
      </nav>
    </>
  );
}
