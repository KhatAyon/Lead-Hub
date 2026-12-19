import { NextResponse } from "next/server";
import { requireStaff } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { sanitizeSingleLine } from "@/lib/sanitize";
import { getRequestId } from "@/lib/logger";

export const dynamic = "force-dynamic";

/** Authenticated quick search for the Command Palette (backed by trigram indexes). */
export async function GET(req: Request) {
  const requestId = getRequestId(req);
  const staff = await requireStaff();
  if (!staff) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "x-request-id": requestId } });
  }

  const url = new URL(req.url);
  const raw = sanitizeSingleLine(url.searchParams.get("q") || "", 80).replace(/[%,()*\\]/g, " ").trim();

  const sb = supabaseAdmin();
  let query = sb
    .from("leads")
    .select("id,name,company,phone,email,track,stage,temperature,score,assigned_to")
    .order("score", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(10);

  if (staff.role === "agent") {
    const safeEmail = staff.email.replace(/[,()]/g, "");
    query = query.or(`assigned_to.is.null,assigned_to.ilike.${safeEmail}`);
  }

  if (raw) {
    query = query.ilike("search_text", `%${raw}%`);
  }

  const { data } = await query;
  const items = (data || []).map((l) => ({
    id: String(l.id),
    name: sanitizeSingleLine(l.name, 120) || sanitizeSingleLine(l.phone, 40) || "Unnamed lead",
    company: sanitizeSingleLine(l.company, 120) || null,
    phone: sanitizeSingleLine(l.phone, 40) || null,
    track: sanitizeSingleLine(l.track, 40),
    stage: sanitizeSingleLine(l.stage, 30),
    temperature: sanitizeSingleLine(l.temperature, 20),
    score: Number(l.score || 0),
  }));

  return NextResponse.json(
    { items },
    { headers: { "Cache-Control": "no-store", "x-request-id": requestId } }
  );
}
