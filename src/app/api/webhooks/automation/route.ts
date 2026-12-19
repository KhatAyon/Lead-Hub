import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getRequestId, logger } from "@/lib/logger";
import { readJsonBody } from "@/lib/http";
import { triggerWorkflowsForEvent, WORKFLOW_TRIGGERS, type WorkflowTrigger } from "@/modules/workflows/engine";

export const dynamic = "force-dynamic";

const WebhookBodySchema = z.object({
  trigger: z.enum(WORKFLOW_TRIGGERS).default("webhook"),
  lead_id: z.string().uuid().optional(),
  payload: z.record(z.unknown()).optional(),
});

function verifyAutomationSecret(req: Request): boolean {
  const expected = process.env.AUTOMATION_WEBHOOK_SECRET?.trim();
  if (!expected) return false;
  const provided =
    req.headers.get("x-automation-secret")?.trim() ||
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim() ||
    "";
  if (!provided || provided.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  if (!process.env.AUTOMATION_WEBHOOK_SECRET?.trim()) {
    return NextResponse.json(
      { error: "AUTOMATION_WEBHOOK_SECRET is not configured" },
      { status: 503, headers: { "x-request-id": requestId } }
    );
  }
  if (!verifyAutomationSecret(req)) {
    logger.warn("webhook.automation.unauthorized", {}, requestId);
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "x-request-id": requestId } });
  }

  const body = await readJsonBody(req, 32_768);
  if (!body.ok) return NextResponse.json({ error: body.error }, { status: body.status });

  const parsed = WebhookBodySchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid automation webhook payload" }, { status: 400 });
  }

  const res = await triggerWorkflowsForEvent({
    triggerType: parsed.data.trigger as WorkflowTrigger,
    leadId: parsed.data.lead_id || null,
    payload: parsed.data.payload,
  });

  logger.info("webhook.automation.triggered", res, requestId);
  return NextResponse.json({ ok: true, ...res, request_id: requestId }, { headers: { "x-request-id": requestId } });
}
