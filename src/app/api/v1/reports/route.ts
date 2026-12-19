import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { getRequestId } from "@/lib/logger";
import { authenticateApiKey } from "@/modules/platform/service";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  const auth = await authenticateApiKey(req, "reports:read");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status, headers: { "x-request-id": requestId } });
  }

  const url = new URL(req.url);
  const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") || 12)));
  const sb = supabaseAdmin();
  const { data, error } = await sb
    .from("reports")
    .select("id,created_at,type,period_start,period_end,title,summary,data,delivered_at,delivery_channels")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) {
    return NextResponse.json({ error: "Failed to load reports" }, { status: 500, headers: { "x-request-id": requestId } });
  }

  return NextResponse.json(
    { ok: true, count: (data || []).length, reports: data || [], request_id: requestId },
    { headers: { "Cache-Control": "no-store", "x-request-id": requestId } }
  );
}
