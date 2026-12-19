import { NextResponse } from "next/server";
import { z } from "zod";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { upsertLead } from "@/lib/leads";
import { readJsonBody } from "@/lib/http";
import { getRequestId } from "@/lib/logger";
import { authenticateApiKey } from "@/modules/platform/service";

export const dynamic = "force-dynamic";

const CreateLeadV1Schema = z.object({
  name: z.string().max(160).optional(),
  company: z.string().max(160).optional(),
  phone: z.string().max(40).optional(),
  email: z.string().email().max(200).optional(),
  location: z.string().max(160).optional(),
  track: z.enum(["b2c", "horeca", "manufacturer", "csr_beekeeping", "unknown"]).optional(),
  interest: z.string().max(500).optional(),
  source: z.string().max(60).optional(),
  marketing_consent: z.boolean().optional(),
});

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  const auth = await authenticateApiKey(req, "leads:read");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status, headers: { "x-request-id": requestId } });
  }

  const url = new URL(req.url);
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 50)));
  const track = url.searchParams.get("track");
  const stage = url.searchParams.get("stage");

  const sb = supabaseAdmin();
  let query = sb
    .from("leads")
    .select("id,created_at,name,company,phone,email,location,track,stage,score,temperature,source,est_value_ghs,opted_out")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (track) query = query.eq("track", track);
  if (stage) query = query.eq("stage", stage);
  if (auth.workspaceId) query = query.eq("workspace_id", auth.workspaceId);

  const { data, error } = await query;
  if (error) {
    return NextResponse.json({ error: "Failed to query leads" }, { status: 500, headers: { "x-request-id": requestId } });
  }

  return NextResponse.json(
    { ok: true, count: (data || []).length, leads: data || [], request_id: requestId },
    { headers: { "Cache-Control": "no-store", "x-request-id": requestId } }
  );
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  const auth = await authenticateApiKey(req, "leads:write");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status, headers: { "x-request-id": requestId } });
  }

  const body = await readJsonBody(req, 16_384);
  if (!body.ok) return NextResponse.json({ error: body.error }, { status: body.status });
  const parsed = CreateLeadV1Schema.safeParse(body.data);
  if (!parsed.success) return NextResponse.json({ error: "Invalid request payload" }, { status: 400 });

  try {
    const { lead, isNew } = await upsertLead({
      ...parsed.data,
      source: parsed.data.source || "api_v1",
      marketing_consent: parsed.data.marketing_consent ?? false,
      consent_source: "api_v1",
    });
    return NextResponse.json(
      { ok: true, id: lead.id, isNew, lead, request_id: requestId },
      { status: isNew ? 201 : 200, headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to save lead" },
      { status: 400, headers: { "x-request-id": requestId } }
    );
  }
}
