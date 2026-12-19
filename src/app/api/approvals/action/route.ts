import { NextResponse } from "next/server";
import { approveDraft, rejectDraft, verifyApprovalToken } from "@/modules/approvals/service";
import { sanitizeSingleLine } from "@/lib/sanitize";

export const dynamic = "force-dynamic";

function renderHtmlPage(title: string, message: string, ok: boolean): NextResponse {
  const safeTitle = sanitizeSingleLine(title, 120);
  const safeMsg = sanitizeSingleLine(message, 400);
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${safeTitle} — Honey Palace Leads</title>
  <style>
    body{margin:0;background:#fff;color:#000;font-family:'Poppins',-apple-system,BlinkMacSystemFont,"Inter",sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:20px}
    .card{max-width:440px;width:100%;border:1px solid #000;border-radius:20px;padding:28px;background:#fff}
    .pill{display:inline-block;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:700;background:${ok ? "#000" : "#f4f4f5"};color:${ok ? "#fff" : "#000"};border:1px solid #000}
    h1{font-size:20px;margin:12px 0 8px}
    p{font-size:14px;color:#404040;line-height:1.5;margin:0 0 18px}
    a.btn{display:inline-block;padding:10px 16px;border-radius:12px;background:#000;color:#fff;text-decoration:none;font-weight:600;font-size:13px}
  </style>
</head>
<body>
  <div class="card">
    <span class="pill">${ok ? "Recorded" : "Action Blocked"}</span>
    <h1>${safeTitle}</h1>
    <p>${safeMsg}</p>
    <a class="btn" href="/approvals">Open Approval Queue →</a>
  </div>
</body>
</html>`;
  return new NextResponse(html, {
    status: ok ? 200 : 400,
    headers: { "content-type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/** Handles authenticated one-click Approve/Reject links sent to Slack/Telegram. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const token = url.searchParams.get("token") || "";
  const verified = verifyApprovalToken(token);
  if (!verified) {
    return renderHtmlPage("Invalid or Expired Approval Link", "Please open the dashboard Approval Queue to review this draft.", false);
  }

  if (verified.decision === "approve") {
    const res = await approveDraft({
      draftId: verified.draftId,
      reviewerEmail: verified.reviewerHint,
    });
    if (!res.ok) {
      return renderHtmlPage("Draft Could Not Be Approved", res.error, false);
    }
    return renderHtmlPage("Draft Approved", "The draft has been approved, audited, and marked ready for sending.", true);
  }

  const rej = await rejectDraft({
    draftId: verified.draftId,
    reviewerEmail: verified.reviewerHint,
    reason: "Rejected via external one-click link",
  });
  if (!rej.ok) {
    return renderHtmlPage("Draft Could Not Be Rejected", rej.error, false);
  }
  return renderHtmlPage("Draft Rejected", "The draft has been rejected and recorded as feedback for the AI bots.", true);
}
