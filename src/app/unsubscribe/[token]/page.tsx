import { optOutLeadById, verifyUnsubscribeToken } from "@/lib/email";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

export default async function UnsubscribePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const decoded = decodeURIComponent(token || "");
  const verified = verifyUnsubscribeToken(decoded);

  let status: "ok" | "invalid" | "error" = "invalid";
  if (verified) {
    try {
      const found = await optOutLeadById(verified.leadId, "Unsubscribed via signed email link", "email_unsubscribe");
      status = found ? "ok" : "invalid";
      logger.info("email.unsubscribed", { lead_id: verified.leadId, found });
    } catch (err) {
      logger.error("email.unsubscribe_failed", err, { lead_id: verified.leadId });
      status = "error";
    }
  }

  return (
    <div className="login-page">
      <div className="login" style={{ maxWidth: 460 }}>
        <div className="login-header">
          <div className="login-emblem" aria-hidden="true">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinejoin="round">
              <polygon points="12 2 21 7 21 17 12 22 3 17 3 7 12 2" />
              <polygon points="12 7.5 16.5 10 16.5 14 12 16.5 7.5 14 7.5 10 12 7.5" fill="currentColor" stroke="none" />
            </svg>
          </div>
          <h1>The Honey Palace Africa</h1>
          <p className="login-subtitle">Email Preferences · Act 843</p>
        </div>

        {status === "ok" && (
          <div>
            <h2 style={{ textAlign: "center" }}>You have been unsubscribed</h2>
            <p className="small muted" style={{ textAlign: "center" }}>
              Your contact record has been marked opted out and placed on our global suppression list. You will not receive
              further emails, SMS, or marketing follow-ups from The Honey Palace Africa Ltd.
            </p>
          </div>
        )}

        {status === "invalid" && (
          <div className="alert" style={{ textAlign: "center", marginBottom: 0 }}>
            This unsubscribe link is invalid or has expired. To opt out immediately, reply STOP or email
            hello@thehoneypalaceafrica.com.
          </div>
        )}

        {status === "error" && (
          <div className="alert" style={{ textAlign: "center", marginBottom: 0 }}>
            We could not process your request right now. Please email hello@thehoneypalaceafrica.com or WhatsApp +233 50 260 6270
            and we will opt you out immediately.
          </div>
        )}
      </div>
    </div>
  );
}
