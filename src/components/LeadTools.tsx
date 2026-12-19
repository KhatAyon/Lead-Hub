"use client";
import { useState, useTransition } from "react";
import {
  addNote,
  deleteLead,
  draftMessage,
  exportLeadData,
  logContact,
  rescore,
  sendEmailDraft,
  sendSmsDraft,
  sendWhatsAppReply,
  setFollowup,
  setOptOut,
  updateMarketingConsent,
} from "@/app/actions";
import { mailtoLink, smsLink, waLink } from "@/lib/format";
import type { ConsentStatus, OutboundPurpose } from "@/lib/compliance";

export default function LeadTools({
  id,
  phone,
  email,
  canDelete = false,
  canExport = false,
  optedOut = false,
  marketingConsent = null,
  consentStatus = "unknown",
  whatsAppEnabled = false,
  within24hWindow = false,
  defaultWhatsAppTemplate = "honey_palace_followup",
  aiSuggestedReply = null,
  section = "all",
}: {
  id: string;
  phone: string | null;
  email: string | null;
  canDelete?: boolean;
  canExport?: boolean;
  optedOut?: boolean;
  marketingConsent?: boolean | null;
  consentStatus?: ConsentStatus;
  whatsAppEnabled?: boolean;
  within24hWindow?: boolean;
  defaultWhatsAppTemplate?: string;
  aiSuggestedReply?: string | null;
  section?: "all" | "activity" | "management";
}) {
  const [channel, setChannel] = useState<"whatsapp" | "sms" | "email">(phone ? "whatsapp" : "email");
  const [purpose, setPurpose] = useState<OutboundPurpose>("transactional");
  const [goal, setGoal] = useState("");
  const [draft, setDraft] = useState<{ subject?: string; body: string } | null>(
    aiSuggestedReply && !optedOut ? { body: aiSuggestedReply } : null
  );
  const [waTemplate, setWaTemplate] = useState(defaultWhatsAppTemplate);
  const [err, setErr] = useState("");
  const [info, setInfo] = useState("");
  const [note, setNote] = useState("");
  const [pending, start] = useTransition();

  const marketingBlocked = purpose === "marketing" && marketingConsent !== true;
  const outboundBlocked = optedOut || marketingBlocked;

  const send = () => {
    if (!draft || outboundBlocked) return;
    setErr("");
    let href: string | null = null;
    if (channel === "email") {
      href = mailtoLink(email, draft.subject, draft.body);
    } else if (channel === "sms") {
      href = smsLink(phone, draft.body);
    } else {
      href = waLink(phone, draft.body);
    }
    if (!href) {
      setErr(`No valid ${channel === "email" ? "email address" : "phone number"} on file for this lead.`);
      return;
    }
    window.open(href, "_blank", "noopener,noreferrer");
    start(async () => {
      try {
        await logContact(id, channel, purpose);
      } catch (e: unknown) {
        setErr(e instanceof Error ? e.message : "Could not log contact.");
      }
    });
  };

  const sendViaArkeselSms = () => {
    if (!draft || outboundBlocked || !phone) return;
    const confirmed = confirm(
      `Send this ${purpose} SMS via Arkesel (${draft.body.length} chars)?\n\n"${draft.body.slice(0, 200)}${draft.body.length > 200 ? "…" : ""}"`
    );
    if (!confirmed) return;
    setErr("");
    setInfo("");
    start(async () => {
      const r = await sendSmsDraft(id, draft.body, purpose);
      if ("error" in r && r.error) {
        setErr(r.error);
      } else if ("ok" in r && r.ok) {
        setInfo(
          r.dryRun
            ? `Dry-run SMS logged (status: ${r.status}). Check Timeline below.`
            : `SMS sent via Arkesel (status: ${r.status}).`
        );
      }
    });
  };

  const sendViaResendEmail = () => {
    if (!draft || outboundBlocked || !email) return;
    const subject = draft.subject?.trim() || "Following up from The Honey Palace Africa";
    const confirmed = confirm(
      `Send this ${purpose} email via Resend?\n\nSubject: ${subject}\n\n"${draft.body.slice(0, 200)}${draft.body.length > 200 ? "…" : ""}"`
    );
    if (!confirmed) return;
    setErr("");
    setInfo("");
    start(async () => {
      const r = await sendEmailDraft(id, subject, draft.body, purpose);
      if ("error" in r && r.error) {
        setErr(r.error);
      } else if ("ok" in r && r.ok) {
        setInfo(
          r.dryRun
            ? `Dry-run email logged from ${r.from} (status: ${r.status}). Check Timeline below.`
            : `Email sent via Resend from ${r.from} (status: ${r.status}).`
        );
      }
    });
  };

  const sendViaWhatsAppCloud = () => {
    if (!draft || outboundBlocked || !phone || !whatsAppEnabled) return;
    const modeLabel = within24hWindow
      ? "free-form WhatsApp reply (24h window open)"
      : `WhatsApp template "${waTemplate.trim() || defaultWhatsAppTemplate}" (outside 24h window)`;
    const confirmed = confirm(
      `Send this ${purpose} ${modeLabel}?\n\n"${draft.body.slice(0, 200)}${draft.body.length > 200 ? "…" : ""}"`
    );
    if (!confirmed) return;
    setErr("");
    setInfo("");
    start(async () => {
      const r = await sendWhatsAppReply(id, draft.body, purpose, within24hWindow ? null : waTemplate.trim() || defaultWhatsAppTemplate);
      if ("error" in r && r.error) {
        setErr(r.error);
      } else if ("ok" in r && r.ok) {
        setInfo(
          r.dryRun
            ? `Dry-run WhatsApp ${r.usedTemplate ? `template (${r.templateName})` : "reply"} logged (status: ${r.status}).`
            : `WhatsApp ${r.usedTemplate ? `template (${r.templateName})` : "reply"} sent (status: ${r.status}).`
        );
      }
    });
  };

  const handleExport = () => {
    setErr("");
    setInfo("");
    start(async () => {
      const res = await exportLeadData(id);
      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }
      if ("data" in res && res.data) {
        const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `lead-data-${id.slice(0, 8)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        setInfo("Lead data export downloaded (JSON).");
      }
    });
  };

  const showActivity = section === "all" || section === "activity";
  const showManagement = section === "all" || section === "management";

  return (
    <div className="grid">
      {showActivity && (
        <>
          <div className="card">
        <h2>✦ AI Follow-up Writer</h2>
        {optedOut ? (
          <div className="alert" style={{ marginBottom: 0 }}>
            Outbound messaging is disabled because this lead is opted out (globally suppressed).
          </div>
        ) : (
          <>
            <div className="row">
              <select style={{ width: "auto" }} value={channel} onChange={(e) => setChannel(e.target.value as "whatsapp" | "sms" | "email")}>
                <option value="whatsapp">WhatsApp</option>
                <option value="sms">SMS</option>
                <option value="email">Email</option>
              </select>
              <select style={{ width: "auto" }} value={purpose} onChange={(e) => setPurpose(e.target.value as OutboundPurpose)}>
                <option value="transactional">Transactional / 1:1</option>
                <option value="marketing">Marketing / promo</option>
              </select>
              <input placeholder="Goal (optional): e.g. send rate card, chase quote" value={goal} onChange={(e) => setGoal(e.target.value)} style={{ flex: 1, minWidth: 160 }} />
              <button
                className="btn"
                disabled={pending || outboundBlocked}
                onClick={() =>
                  start(async () => {
                    setErr("");
                    const r = await draftMessage(id, channel, goal, purpose);
                    if ("error" in r && r.error) setErr(r.error);
                    else if ("body" in r && r.body) setDraft({ subject: r.subject, body: r.body });
                  })
                }
              >
                {pending ? "Writing…" : "Draft"}
              </button>
            </div>
            {marketingBlocked && (
              <p className="small muted" style={{ marginTop: 8 }}>
                Bulk/marketing messages are blocked while marketing consent is <b>{consentStatus}</b>. Switch to Transactional / 1:1 or confirm marketing consent below.
              </p>
            )}
            {err && <div className="alert" style={{ marginTop: 10 }}>{err}</div>}
            {draft && (
              <>
                {(channel === "email" || draft.subject || email) && (
                  <input
                    placeholder="Email subject"
                    value={draft.subject || ""}
                    onChange={(e) => setDraft({ ...draft, subject: e.target.value })}
                    style={{ marginTop: 10 }}
                  />
                )}
                <textarea value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} style={{ marginTop: 8 }} />
                {whatsAppEnabled && phone && !within24hWindow && (
                  <div style={{ marginTop: 8 }}>
                    <label className="small muted" style={{ marginTop: 0 }}>
                      WhatsApp template name (outside 24h customer window)
                    </label>
                    <input
                      value={waTemplate}
                      onChange={(e) => setWaTemplate(e.target.value)}
                      placeholder={defaultWhatsAppTemplate}
                    />
                  </div>
                )}
                <div className="row" style={{ marginTop: 8 }}>
                  {whatsAppEnabled && phone && (
                    <button className="btn" onClick={sendViaWhatsAppCloud} disabled={pending || outboundBlocked || !draft.body.trim()}>
                      {within24hWindow ? "Send via WhatsApp" : "Send WhatsApp Template"}
                    </button>
                  )}
                  {phone && (
                    <button className="btn" onClick={sendViaArkeselSms} disabled={pending || outboundBlocked || !draft.body.trim()}>
                      Send via SMS
                    </button>
                  )}
                  {email && (
                    <button className="btn" onClick={sendViaResendEmail} disabled={pending || outboundBlocked || !draft.body.trim()}>
                      Send email
                    </button>
                  )}
                  <button className="btn ghost" onClick={send} disabled={pending || outboundBlocked}>Open in {channel} &amp; log contact</button>
                  <button
                    className="btn ghost"
                    onClick={() => navigator.clipboard.writeText(draft.body).catch(() => setErr("Could not copy to clipboard."))}
                  >
                    Copy
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </div>

      <div className="card">
        <h2>Actions</h2>
        <div className="row">
          <button className="btn ghost" disabled={pending || optedOut} onClick={() => start(async () => { const r = await rescore(id); if (r?.error) setErr(r.error); })}>Re-run AI scoring</button>
          <button className="btn ghost" disabled={pending || optedOut} onClick={() => start(() => setFollowup(id, new Date(Date.now() + 86400_000).toISOString()))}>Follow up tomorrow</button>
          <button className="btn ghost" disabled={pending || optedOut} onClick={() => start(() => setFollowup(id, new Date(Date.now() + 7 * 86400_000).toISOString()))}>Follow up in 7 days</button>
        </div>
        <label htmlFor="lead-note-input">Add a note (use @name or @email to mention a teammate)</label>
        <textarea id="lead-note-input" name="note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Type note… e.g. @ama please send the HoReCa sample kit" />
        <p><button className="btn" disabled={pending || !note.trim()} onClick={() => start(async () => { await addNote(id, note); setNote(""); })}>Save note</button></p>
      </div>
        </>
      )}

      {showManagement && (
      <div className="card">
        <h2>Privacy &amp; Compliance (Act 843)</h2>
        {info && <p className="small" style={{ fontWeight: 600 }}>{info}</p>}
        <div className="row" style={{ marginBottom: 10 }}>
          {!optedOut && consentStatus !== "granted" && (
            <button
              className="btn ghost"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  setErr("");
                  const r = await updateMarketingConsent(id, true);
                  if (r?.error) setErr(r.error);
                  else setInfo("Marketing consent confirmed.");
                })
              }
            >
              Confirm marketing consent
            </button>
          )}
          {!optedOut && consentStatus !== "declined" && (
            <button
              className="btn ghost"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  setErr("");
                  const r = await updateMarketingConsent(id, false);
                  if (r?.error) setErr(r.error);
                  else setInfo("Marketing consent marked declined (transactional only).");
                })
              }
            >
              Decline marketing
            </button>
          )}
          {!optedOut ? (
            <button
              className="btn ghost"
              disabled={pending}
              onClick={() => {
                if (confirm("Opt out this lead? All outbound messaging will be globally suppressed.")) {
                  start(() => setOptOut(id, true, "Opted out via dashboard"));
                }
              }}
            >
              Opt out (suppress)
            </button>
          ) : (
            <button
              className="btn ghost"
              disabled={pending}
              onClick={() => {
                if (confirm("Lift opt-out suppression? Only do this if the contact explicitly requested to re-engage.")) {
                  start(() => setOptOut(id, false));
                }
              }}
            >
              Lift suppression
            </button>
          )}
        </div>
        <div className="row">
          {canExport && (
            <button className="btn ghost" disabled={pending} onClick={handleExport}>
              Export my data (JSON)
            </button>
          )}
          {canDelete && (
            <button
              className="btn danger"
              disabled={pending}
              onClick={() => {
                if (confirm("Delete my data: permanently delete this lead, all timeline activities, and all HoneyBot conversations?")) {
                  start(() => deleteLead(id));
                }
              }}
            >
              Delete my data
            </button>
          )}
        </div>
      </div>
      )}
    </div>
  );
}
