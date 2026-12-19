"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { updateLeadProfileAction, updateLeadQualificationAction } from "@/app/actions";
import { ghs, trackLabel, when } from "@/lib/format";
import { formatGhsPesewas } from "@/lib/catalogue";
import {
  DECISION_MAKER_STATUSES,
  NEXT_ACTION_TYPES,
  QUALIFICATION_CHECKLIST_ITEMS,
  SCORE_RUBRIC_FACTORS,
  computeScoreFromRubric,
  evaluateQualificationGate,
  type DecisionMakerStatus,
  type QualificationData,
  type ResearchProfile,
} from "@/lib/lead-profile";
import type { ConsentStatus } from "@/lib/compliance";
import AssignSelect from "./AssignSelect";
import StageSelect from "./StageSelect";
import MarkReadButton from "./MarkReadButton";
import ProFormaBuilder from "./ProFormaBuilder";
import LeadTools from "./LeadTools";
import LeadTasksCard, { type LeadTaskItem } from "./LeadTasksCard";

type ProfileTab = "overview" | "research" | "qualification" | "quote_tasting" | "activity" | "management";

const TABS: Array<{ key: ProfileTab; label: string }> = [
  { key: "overview", label: "Overview" },
  { key: "research", label: "Research" },
  { key: "qualification", label: "Qualification" },
  { key: "quote_tasting", label: "Quote & Tasting" },
  { key: "activity", label: "Activity" },
  { key: "management", label: "Management" },
];

export type ProfileTimelineItem =
  | {
      key: string;
      ts: string;
      kind: "message";
      channel: string;
      direction: string;
      status: string;
      purpose: string;
      body: string;
      error: string | null;
      providerId: string | null;
      templateName: string | null;
    }
  | {
      key: string;
      ts: string;
      kind: "activity";
      activityKind: string;
      author: string | null;
      body: string;
      quotePrintUrl: string | null;
      paystackUrl: string | null;
    };

export type LeadProfileData = {
  id: string;
  name: string;
  company: string;
  contact_role: string;
  phone: string;
  email: string;
  whatsapp_number: string;
  track: string;
  industry: string;
  location: string;
  website: string;
  social_media: string;
  decision_maker_status: DecisionMakerStatus;
  stage: string;
  temperature: string;
  score: number;
  est_value_ghs: number;
  source: string;
  campaign: string;
  interest: string;
  message: string;
  assigned_to: string | null;
  sla_overdue: boolean;
  sla_label: string;
  next_followup_at: string | null;
  last_contacted_at: string | null;
  last_inbound_at: string | null;
  within24hWindow: boolean;
  unreadInboundCount: number;
  ai_summary: string;
  ai_next_action: string;
  ai_reasons: string[];
  ai_scored_at: string | null;
  ai_suggested_reply: string;
  ai_suggested_reply_at: string | null;
  firstTouchSummary: string;
  firstLanding: string;
  firstReferrer: string;
  lastTouchSummary: string;
  lastLanding: string;
  lastReferrer: string;
  promoCodes: string[];
  tags: string[];
  optedOut: boolean;
  optedOutReason: string;
  marketingConsent: boolean | null;
  consentStatus: ConsentStatus;
  consentLabel: string;
  consentSource: string;
  consentAt: string | null;
  consentText: string;
  waUrl: string | null;
  whatsAppEnabled: boolean;
  defaultWhatsAppTemplate: string;
  erpConfigured: boolean;
  latestQuoteId: string;
  latestQuoteTotalPesewas: number | null;
  latestQuoteRecordId: string | null;
  latestPaystackUrl: string | null;
  research_profile: ResearchProfile;
  qualification: QualificationData;
};

export type LeadQuoteSummary = {
  id: string;
  quote_number: string;
  total_pesewas: number;
  created_at: string;
  paystack_url: string | null;
  esign_status: string | null;
  paystack_status: string | null;
};

export type LeadMeetingSummary = {
  id: string;
  title: string;
  starts_at: string;
  status: string;
  calendar_provider: string;
  calendar_url: string | null;
};

export default function LeadProfileClient({
  lead,
  quotes,
  meetings,
  botMessages,
  tasks,
  timelineItems,
  staffOptions,
  currentUserEmail,
  isAdmin,
  canWrite,
}: {
  lead: LeadProfileData;
  quotes: LeadQuoteSummary[];
  meetings: LeadMeetingSummary[];
  botMessages: Array<{ role: string; text: string }>;
  tasks: LeadTaskItem[];
  timelineItems: ProfileTimelineItem[];
  staffOptions: Array<{ email: string; display_name: string | null }>;
  currentUserEmail: string;
  isAdmin: boolean;
  canWrite: boolean;
}) {
  const [tab, setTab] = useState<ProfileTab>("overview");
  const [pending, start] = useTransition();
  const [notice, setNotice] = useState("");
  const [err, setErr] = useState("");

  // Overview contact & intelligence form state
  const [name, setName] = useState(lead.name);
  const [company, setCompany] = useState(lead.company);
  const [contactRole, setContactRole] = useState(lead.contact_role);
  const [phone, setPhone] = useState(lead.phone);
  const [email, setEmail] = useState(lead.email);
  const [whatsappNumber, setWhatsappNumber] = useState(lead.whatsapp_number);
  const [track, setTrack] = useState(lead.track);
  const [industry, setIndustry] = useState(lead.industry);
  const [location, setLocation] = useState(lead.location);
  const [website, setWebsite] = useState(lead.website);
  const [socialMedia, setSocialMedia] = useState(lead.social_media);
  const [dmStatus, setDmStatus] = useState<DecisionMakerStatus>(lead.decision_maker_status);

  // Research & opportunity form state
  const [research, setResearch] = useState<ResearchProfile>(lead.research_profile);

  // Qualification checklist, schedule & rubric state
  const [qual, setQual] = useState<QualificationData>(lead.qualification);

  const liveScore = computeScoreFromRubric(qual.rubric);
  const gate = evaluateQualificationGate(qual);

  const headline = company.trim() || name.trim() || "Unnamed lead";
  const subtitleParts = [
    company.trim() && name.trim() ? name.trim() : "",
    contactRole.trim(),
    trackLabel(track),
    location.trim(),
  ].filter(Boolean);

  const saveOverview = (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setNotice("");
    start(async () => {
      const res = await updateLeadProfileAction(lead.id, {
        name,
        company,
        contact_role: contactRole,
        phone,
        email,
        whatsapp_number: whatsappNumber,
        track,
        industry,
        location,
        website,
        social_media: socialMedia,
        decision_maker_status: dmStatus,
      });
      if (!res.ok) setErr(res.error);
      else setNotice("Saved company & contact profile.");
    });
  };

  const saveResearch = (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setNotice("");
    start(async () => {
      const res = await updateLeadProfileAction(lead.id, { research_profile: research });
      if (!res.ok) setErr(res.error);
      else setNotice("Saved research & opportunity notes.");
    });
  };

  const saveQualification = (promoteToQualified: boolean) => {
    setErr("");
    setNotice("");
    start(async () => {
      const res = await updateLeadQualificationAction(lead.id, {
        ...qual,
        promoteToQualified,
      });
      if (!res.ok) {
        setErr(res.error);
      } else if (res.promoted) {
        setNotice(`Qualification passed (${res.score10}/10 ${res.temperature}) — moved to Qualified.`);
      } else {
        setNotice(`Qualification saved (${res.score10}/10 ${res.temperature}).`);
      }
    });
  };

  return (
    <>
      {lead.optedOut && (
        <div className="alert">
          OPTED OUT — Global suppression active ({lead.optedOutReason || "contact unsubscribed"}). No outbound messages may be drafted or sent to this lead.
        </div>
      )}
      {!lead.optedOut && lead.sla_overdue && (
        <div className="alert">
          {lead.sla_label.toUpperCase()} — {lead.temperature === "hot" ? "Hot leads must be contacted within 1 hour." : "Leads must be contacted within 24 hours."}
        </div>
      )}

      {/* Profile Header */}
      <section className="profile-hero">
        <div style={{ minWidth: 240 }}>
          <div className="row" style={{ gap: 8, marginBottom: 6 }}>
            <span className={`pill ${lead.stage}`}>{lead.stage}</span>
            <span className="pill">{trackLabel(track)}</span>
            {lead.optedOut && <span className="pill lost">OPTED OUT</span>}
            {lead.sla_overdue && <span className="pill hot">{lead.sla_label}</span>}
          </div>
          <h1 style={{ marginBottom: 2 }}>{headline}</h1>
          <div className="muted small">
            {subtitleParts.join(" · ") || "The Honey Palace Africa Ltd"}
          </div>
        </div>

        <div className="row" style={{ gap: 10 }}>
          <div className="score-hero-badge" title={`AI / CRM Score: ${liveScore.score100}/100`}>
            <span style={{ fontSize: 16, fontWeight: 800 }}>{liveScore.score10}/10</span>
            <span className={`pill ${liveScore.temperature}`} style={{ textTransform: "capitalize" }}>
              {liveScore.temperature}
            </span>
          </div>
          {lead.unreadInboundCount > 0 && (
            <>
              <span className="pill hot">{lead.unreadInboundCount} unread</span>
              <MarkReadButton leadId={lead.id} />
            </>
          )}
          <AssignSelect
            leadId={lead.id}
            assignedTo={lead.assigned_to}
            staffOptions={staffOptions}
            isAdmin={isAdmin}
            currentUserEmail={currentUserEmail}
          />
          <StageSelect id={lead.id} stage={lead.stage} />
          {lead.waUrl && (
            <a className="btn" href={lead.waUrl} target="_blank" rel="noopener noreferrer">
              WhatsApp
            </a>
          )}
        </div>
      </section>

      {err && <div className="alert" role="alert">{err}</div>}
      {notice && (
        <div className="card-white" role="status" style={{ marginBottom: 14, borderColor: "#000000", fontWeight: 600 }}>
          {notice}
        </div>
      )}

      {/* 6-Tab Navigation */}
      <nav className="hub-tabs" role="tablist" aria-label="Lead profile sections">
        {TABS.map((t) => {
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={active}
              className={`hub-tab${active ? " active" : ""}`}
              style={{ border: 0, cursor: "pointer" }}
              onClick={() => {
                setTab(t.key);
                setErr("");
                setNotice("");
              }}
            >
              {t.label}
              {t.key === "qualification" && (
                <span className="mono" style={{ marginLeft: 6, opacity: 0.75, fontSize: 11 }}>
                  {gate.completedChecklistCount}/6
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* 1. OVERVIEW TAB */}
      {tab === "overview" && (
        <div className="grid" style={{ gap: 16 }}>
          <form onSubmit={saveOverview} className="grid g2">
            <div className="card">
              <h2>Company &amp; primary contact</h2>
              <label htmlFor="lp-company">Company name</label>
              <input id="lp-company" value={company} onChange={(e) => setCompany(e.target.value)} disabled={!canWrite} placeholder="e.g. Labadi Boutique Hotel (optional for B2C)" />

              <label htmlFor="lp-name">Contact name</label>
              <input id="lp-name" value={name} onChange={(e) => setName(e.target.value)} disabled={!canWrite} />

              <label htmlFor="lp-role">Contact role</label>
              <input id="lp-role" value={contactRole} onChange={(e) => setContactRole(e.target.value)} disabled={!canWrite} placeholder="e.g. Executive Chef, Procurement Manager" />

              <div className="grid g2">
                <div>
                  <label htmlFor="lp-phone">Phone</label>
                  <input id="lp-phone" value={phone} onChange={(e) => setPhone(e.target.value)} disabled={!canWrite} placeholder="233XXXXXXXXX" />
                </div>
                <div>
                  <label htmlFor="lp-wa">WhatsApp</label>
                  <input id="lp-wa" value={whatsappNumber} onChange={(e) => setWhatsappNumber(e.target.value)} disabled={!canWrite} placeholder="Same as phone if blank" />
                </div>
              </div>

              <label htmlFor="lp-email">Email</label>
              <input id="lp-email" type="email" suppressHydrationWarning value={email} onChange={(e) => setEmail(e.target.value)} disabled={!canWrite} />
            </div>

            <div className="card">
              <h2>Company &amp; contact intelligence</h2>
              <div className="grid g2">
                <div>
                  <label htmlFor="lp-track">Track</label>
                  <select id="lp-track" value={track} onChange={(e) => setTrack(e.target.value)} disabled={!canWrite}>
                    <option value="b2c">B2C Retail / Gifting</option>
                    <option value="horeca">HoReCa (Hotels &amp; Food)</option>
                    <option value="manufacturer">Manufacturer (Industrial)</option>
                    <option value="csr_beekeeping">CSR &amp; Beekeeping Training</option>
                    <option value="unknown">Unknown</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="lp-industry">Industry</label>
                  <input id="lp-industry" value={industry} onChange={(e) => setIndustry(e.target.value)} disabled={!canWrite} placeholder="e.g. Hospitality, Bakery, FMCG" />
                </div>
              </div>

              <label htmlFor="lp-location">Location</label>
              <input id="lp-location" value={location} onChange={(e) => setLocation(e.target.value)} disabled={!canWrite} placeholder="e.g. East Legon, Accra, Ghana" />

              <div className="grid g2">
                <div>
                  <label htmlFor="lp-website">Website</label>
                  <input id="lp-website" value={website} onChange={(e) => setWebsite(e.target.value)} disabled={!canWrite} placeholder="https://…" />
                </div>
                <div>
                  <label htmlFor="lp-social">Social media</label>
                  <input id="lp-social" value={socialMedia} onChange={(e) => setSocialMedia(e.target.value)} disabled={!canWrite} placeholder="@handle or URL" />
                </div>
              </div>

              <div className="grid g2">
                <div>
                  <label htmlFor="lp-dm">Decision-maker status</label>
                  <select id="lp-dm" value={dmStatus} onChange={(e) => setDmStatus(e.target.value as DecisionMakerStatus)} disabled={!canWrite}>
                    {DECISION_MAKER_STATUSES.map((s) => (
                      <option key={s.value} value={s.value}>{s.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="lp-source">Lead source</label>
                  <input id="lp-source" value={`${lead.source}${lead.campaign ? ` · ${lead.campaign}` : ""}`} readOnly />
                </div>
              </div>

              {canWrite && (
                <div className="row" style={{ marginTop: 14, justifyContent: "flex-end" }}>
                  <button type="submit" className="btn" disabled={pending}>
                    {pending ? "Saving…" : "Save Overview Details"}
                  </button>
                </div>
              )}
            </div>
          </form>

          <div className="grid g2">
            <div className="card">
              <h2>AI Assessment &amp; Inquiry</h2>
              <table className="kv-table" style={{ marginBottom: 10 }}>
                <tbody>
                  <tr><td className="muted">Est. value</td><td className="mono">{ghs(lead.est_value_ghs)}</td></tr>
                  <tr><td className="muted">Interest</td><td>{lead.interest || "—"}</td></tr>
                  <tr><td className="muted">Next follow-up</td><td>{when(lead.next_followup_at)}</td></tr>
                  <tr><td className="muted">Last contacted</td><td>{when(lead.last_contacted_at)}</td></tr>
                </tbody>
              </table>
              {lead.ai_summary ? (
                <>
                  <p className="small">{lead.ai_summary}</p>
                  {lead.ai_next_action && <p className="small"><b>Next action:</b> {lead.ai_next_action}</p>}
                  {lead.ai_reasons.length > 0 && <ul className="small">{lead.ai_reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
                  <div className="small muted">Scored {when(lead.ai_scored_at)}</div>
                </>
              ) : (
                <p className="small muted">Not AI-scored yet — open the Activity tab to run scoring.</p>
              )}
            </div>

            <div className="card">
              <h2>Attribution &amp; Suggested Reply</h2>
              {lead.ai_suggested_reply && !lead.optedOut ? (
                <div className="card-white" style={{ marginBottom: 12 }}>
                  <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                    <strong className="small">✦ AI-Suggested Reply</strong>
                    <span className={`pill ${lead.within24hWindow ? "warm" : "cold"}`}>
                      {lead.within24hWindow ? "24h window open" : "Template required"}
                    </span>
                  </div>
                  <p className="small" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{lead.ai_suggested_reply}</p>
                  <button type="button" className="btn ghost" style={{ marginTop: 10, padding: "5px 10px", fontSize: 12 }} onClick={() => setTab("activity")}>
                    Edit &amp; Send in Activity →
                  </button>
                </div>
              ) : null}
              <table className="kv-table">
                <tbody>
                  <tr>
                    <td className="muted">First touch</td>
                    <td className="small">{[lead.firstTouchSummary, lead.firstLanding, lead.firstReferrer].filter(Boolean).join(" · ") || "—"}</td>
                  </tr>
                  <tr>
                    <td className="muted">Last touch</td>
                    <td className="small">{[lead.lastTouchSummary, lead.lastLanding, lead.lastReferrer].filter(Boolean).join(" · ") || "—"}</td>
                  </tr>
                  <tr>
                    <td className="muted">Promo codes</td>
                    <td>{lead.promoCodes.length > 0 ? lead.promoCodes.map((p) => <span key={p} className="pill hot" style={{ marginRight: 4 }}>{p}</span>) : "—"}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* 2. RESEARCH TAB */}
      {tab === "research" && (
        <div className="grid" style={{ gap: 16 }}>
          <form onSubmit={saveResearch} className="card">
            <div className="row" style={{ justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
              <h2 style={{ margin: 0 }}>Research &amp; opportunity</h2>
              {canWrite && (
                <button type="submit" className="btn" disabled={pending}>
                  {pending ? "Saving…" : "Save Research"}
                </button>
              )}
            </div>

            <div className="grid g2">
              <div>
                <label htmlFor="rs-obs">Public observations</label>
                <textarea
                  id="rs-obs"
                  value={research.public_observations}
                  onChange={(e) => setResearch({ ...research, public_observations: e.target.value })}
                  disabled={!canWrite}
                  placeholder="Active hotel/retailer/manufacturer profile, product lines, outlets…"
                />

                <label htmlFor="rs-prob">Problem hypothesis</label>
                <textarea
                  id="rs-prob"
                  value={research.problem_hypothesis}
                  onChange={(e) => setResearch({ ...research, problem_hypothesis: e.target.value })}
                  disabled={!canWrite}
                  placeholder="Supply reliability, FDA/GSA certification gaps, adulteration worries…"
                />

                <label htmlFor="rs-sol">Honey Palace solution hypothesis</label>
                <textarea
                  id="rs-sol"
                  value={research.solution_hypothesis}
                  onChange={(e) => setResearch({ ...research, solution_hypothesis: e.target.value })}
                  disabled={!canWrite}
                  placeholder="e.g. 25L raw honey jerrycans + FDA/GSA/Halal spec pack or CSR beekeeping cohort"
                />

                <label htmlFor="rs-src">Lead generation source details</label>
                <input
                  id="rs-src"
                  value={research.source_details}
                  onChange={(e) => setResearch({ ...research, source_details: e.target.value })}
                  disabled={!canWrite}
                  placeholder="How and where this lead was discovered or captured"
                />
              </div>

              <div>
                <label htmlFor="rs-proc">Current process</label>
                <textarea
                  id="rs-proc"
                  value={research.current_process}
                  onChange={(e) => setResearch({ ...research, current_process: e.target.value })}
                  disabled={!canWrite}
                  placeholder="How they currently source honey or run gifting/training"
                />

                <label htmlFor="rs-pain">Pain points</label>
                <textarea
                  id="rs-pain"
                  value={research.pain_points}
                  onChange={(e) => setResearch({ ...research, pain_points: e.target.value })}
                  disabled={!canWrite}
                  placeholder="Price spikes, inconsistent quality, missing compliance certs…"
                />

                <label htmlFor="rs-urg">Urgency</label>
                <input
                  id="rs-urg"
                  value={research.urgency}
                  onChange={(e) => setResearch({ ...research, urgency: e.target.value })}
                  disabled={!canWrite}
                  placeholder="e.g. Ordering this week / Q1 procurement / Gift season"
                />

                <label htmlFor="rs-obj">Primary objection</label>
                <textarea
                  id="rs-obj"
                  value={research.primary_objection}
                  onChange={(e) => setResearch({ ...research, primary_objection: e.target.value })}
                  disabled={!canWrite}
                  placeholder="Sample testing needed, payment terms, delivery lead time…"
                />
              </div>
            </div>
          </form>

          {(lead.message || botMessages.length > 0) && (
            <div className="grid g2">
              {lead.message && (
                <div className="card">
                  <h2>Original Inquiry Note</h2>
                  <div className="small" style={{ whiteSpace: "pre-wrap" }}>{lead.message}</div>
                </div>
              )}
              {botMessages.length > 0 && (
                <div className="card">
                  <h2>HoneyBot Conversation</h2>
                  {botMessages.map((m, i) => (
                    <p key={i} className="small">
                      <b>{m.role === "user" ? "Visitor" : "HoneyBot"}:</b> {m.text}
                    </p>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 3. QUALIFICATION TAB */}
      {tab === "qualification" && (
        <div className="grid g2">
          <div className="card">
            <div className="row" style={{ justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <h2 style={{ margin: 0 }}>Qualification checklist</h2>
              <span className={`pill ${gate.canQualify ? "won" : "warm"}`}>
                {gate.completedChecklistCount}/{gate.totalChecklistCount}
              </span>
            </div>
            <div className="card-white small" style={{ marginBottom: 12, padding: "10px 12px" }}>
              A lead can move to <strong>Qualified</strong> only after every checklist item is true and the next action is scheduled.
            </div>

            <div className="grid" style={{ gap: 8 }}>
              {QUALIFICATION_CHECKLIST_ITEMS.map((item) => {
                const checked = qual.checklist[item.key];
                return (
                  <label
                    key={item.key}
                    htmlFor={`chk-${item.key}`}
                    className={`qual-check-item${checked ? " checked" : ""}`}
                  >
                    <input
                      id={`chk-${item.key}`}
                      type="checkbox"
                      checked={checked}
                      disabled={!canWrite}
                      onChange={(e) =>
                        setQual({
                          ...qual,
                          checklist: { ...qual.checklist, [item.key]: e.target.checked },
                        })
                      }
                    />
                    <span>{item.label}</span>
                  </label>
                );
              })}
            </div>

            <label htmlFor="qual-evidence">Specific problem / evidence</label>
            <textarea
              id="qual-evidence"
              value={qual.evidence}
              disabled={!canWrite}
              onChange={(e) => setQual({ ...qual, evidence: e.target.value })}
              placeholder="Document exact need, monthly volume, budget/procurement notes…"
            />

            <div className="grid g4" style={{ marginTop: 4 }}>
              <div style={{ gridColumn: "span 2" }}>
                <label htmlFor="qual-action">Next action</label>
                <select
                  id="qual-action"
                  value={qual.next_action}
                  disabled={!canWrite}
                  onChange={(e) => setQual({ ...qual, next_action: e.target.value })}
                >
                  <option value="">Select next action…</option>
                  {NEXT_ACTION_TYPES.map((act) => (
                    <option key={act} value={act}>{act}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="qual-date">Due date</label>
                <input
                  id="qual-date"
                  type="date"
                  value={qual.due_date}
                  disabled={!canWrite}
                  onChange={(e) => setQual({ ...qual, due_date: e.target.value })}
                />
              </div>
              <div>
                <label htmlFor="qual-time">Time</label>
                <input
                  id="qual-time"
                  type="time"
                  value={qual.due_time}
                  disabled={!canWrite}
                  onChange={(e) => setQual({ ...qual, due_time: e.target.value })}
                />
              </div>
            </div>

            {canWrite && (
              <div className="row" style={{ marginTop: 14, justifyContent: "space-between" }}>
                <button
                  type="button"
                  className="btn ghost"
                  disabled={pending}
                  onClick={() => saveQualification(false)}
                >
                  {pending ? "Saving…" : "Save Qualification"}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={pending || !gate.canQualify || lead.stage === "qualified"}
                  title={gate.canQualify ? "All checks passed" : `Missing: ${gate.missing.join(", ")}`}
                  onClick={() => saveQualification(true)}
                >
                  {lead.stage === "qualified" ? "Already Qualified ✓" : "Save & Move to Qualified"}
                </button>
              </div>
            )}
          </div>

          <div className="card">
            <div className="row" style={{ justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <h2 style={{ margin: 0 }}>Lead score</h2>
              <div className="row" style={{ gap: 6 }}>
                <strong style={{ fontSize: 18 }}>{liveScore.score10}/10</strong>
                <span className={`pill ${liveScore.temperature}`} style={{ textTransform: "capitalize" }}>
                  {liveScore.temperature}
                </span>
              </div>
            </div>
            <p className="small muted" style={{ marginTop: 0 }}>
              Rate each of the 5 qualification pillars from 0 to 2 (0–3 Cold · 4–7 Warm · 8–10 Hot). Saved as {liveScore.score100}/100 across CRM filters.
            </p>

            <div className="card-white" style={{ marginTop: 12 }}>
              {SCORE_RUBRIC_FACTORS.map((factor) => {
                const val = qual.rubric[factor.key];
                return (
                  <div className="rubric-row" key={factor.key}>
                    <div>
                      <div className="small" style={{ fontWeight: 600 }}>{factor.label}</div>
                      <div className="small muted" style={{ fontSize: 11 }}>{val} / {factor.max}</div>
                    </div>
                    <div className="rubric-pills" role="group" aria-label={factor.label}>
                      {([0, 1, 2] as const).map((pts) => (
                        <button
                          key={pts}
                          type="button"
                          disabled={!canWrite}
                          className={`rubric-pill${val === pts ? " active" : ""}`}
                          onClick={() =>
                            setQual({
                              ...qual,
                              rubric: { ...qual.rubric, [factor.key]: pts },
                            })
                          }
                        >
                          {pts}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* 4. QUOTE & TASTING TAB */}
      {tab === "quote_tasting" && (
        <div className="grid g2">
          <div className="grid">
            <ProFormaBuilder
              leadId={lead.id}
              defaultAddress={lead.location || null}
              erpConfigured={lead.erpConfigured}
            />
          </div>

          <div className="grid">
            <div className="card">
              <h2>Pro-Forma Quotes ({quotes.length})</h2>
              {quotes.length === 0 ? (
                <p className="small muted">No pro-forma quotes generated for this lead yet.</p>
              ) : (
                <div className="grid" style={{ gap: 8 }}>
                  {quotes.map((q) => (
                    <div key={q.id} className="card-white">
                      <div className="row" style={{ justifyContent: "space-between" }}>
                        <strong className="mono">{q.quote_number}</strong>
                        <span className="mono">{formatGhsPesewas(q.total_pesewas)}</span>
                      </div>
                      <div className="row small muted" style={{ marginTop: 4, gap: 6 }}>
                        <span>{when(q.created_at)}</span>
                        {q.esign_status && <span className={`pill ${q.esign_status === "signed" ? "won" : "warm"}`}>E-Sign: {q.esign_status}</span>}
                        {q.paystack_status && <span className={`pill ${q.paystack_status === "paid" ? "won" : "cold"}`}>Pay: {q.paystack_status}</span>}
                      </div>
                      <div className="row" style={{ gap: 8, marginTop: 8 }}>
                        <a href={`/api/quotes/${q.id}/print`} target="_blank" rel="noopener noreferrer" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }}>
                          Print PDF
                        </a>
                        {q.paystack_url && (
                          <a href={q.paystack_url} target="_blank" rel="noopener noreferrer" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }}>
                            Paystack Link ↗
                          </a>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="card">
              <div className="row" style={{ justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                <h2 style={{ margin: 0 }}>Tastings &amp; Meetings ({meetings.length})</h2>
                <Link href="/meetings" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }}>
                  Book / Manage →
                </Link>
              </div>
              {meetings.length === 0 ? (
                <p className="small muted">No calls or tasting visits booked yet.</p>
              ) : (
                <div className="grid" style={{ gap: 8 }}>
                  {meetings.map((m) => (
                    <div key={m.id} className="card-white">
                      <div className="row" style={{ justifyContent: "space-between" }}>
                        <strong className="small">{m.title}</strong>
                        <span className={`pill ${m.status === "scheduled" ? "warm" : "won"}`}>{m.status}</span>
                      </div>
                      <div className="row small muted" style={{ marginTop: 4, justifyContent: "space-between" }}>
                        <span>{when(m.starts_at)} ({m.calendar_provider})</span>
                        {m.calendar_url && (
                          <a href={m.calendar_url} target="_blank" rel="noopener noreferrer">Calendar ↗</a>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 5. ACTIVITY TAB */}
      {tab === "activity" && (
        <div className="grid g2">
          <div className="grid">
            <LeadTools
              id={lead.id}
              phone={lead.phone || null}
              email={lead.email || null}
              canDelete={isAdmin}
              canExport={isAdmin}
              optedOut={lead.optedOut}
              marketingConsent={lead.marketingConsent}
              consentStatus={lead.consentStatus}
              whatsAppEnabled={lead.whatsAppEnabled}
              within24hWindow={lead.within24hWindow}
              defaultWhatsAppTemplate={lead.defaultWhatsAppTemplate}
              aiSuggestedReply={lead.ai_suggested_reply || null}
              section="activity"
            />
            <LeadTasksCard
              leadId={lead.id}
              tasks={tasks}
              staffOptions={staffOptions}
              currentUserEmail={currentUserEmail}
            />
          </div>

          <div className="card">
            <h2>Timeline ({timelineItems.length})</h2>
            <div className="timeline">
              {timelineItems.map((item) =>
                item.kind === "message" ? (
                  <div className="tl" key={item.key}>
                    <div className="row" style={{ gap: 6, marginBottom: 4 }}>
                      <span className="small muted">{when(item.ts)}</span>
                      <span className={`pill ${item.status === "delivered" || item.status === "sent" ? "hot" : item.status === "failed" || item.status === "rejected" ? "lost" : "warm"}`}>
                        {item.channel.toUpperCase()} · {item.status}
                      </span>
                      <span className="small muted">
                        {item.direction}{item.purpose ? ` · ${item.purpose}` : ""}
                      </span>
                    </div>
                    <div className="small">{item.body}</div>
                    {item.templateName && <div className="small mono muted">Template: {item.templateName}</div>}
                    {item.error && <div className="small muted">Error: {item.error}</div>}
                    {item.providerId && <div className="small mono muted">Ref: {item.providerId}</div>}
                  </div>
                ) : (
                  <div className="tl" key={item.key}>
                    <div className="small muted">
                      {when(item.ts)} · {item.activityKind}
                      {item.author ? ` · ${item.author}` : ""}
                    </div>
                    <div className="small">{item.body}</div>
                    {(item.quotePrintUrl || item.paystackUrl) && (
                      <div className="row" style={{ gap: 8, marginTop: 6 }}>
                        {item.quotePrintUrl && (
                          <a href={item.quotePrintUrl} target="_blank" rel="noopener noreferrer" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }}>
                            Printable PDF
                          </a>
                        )}
                        {item.paystackUrl && (
                          <a href={item.paystackUrl} target="_blank" rel="noopener noreferrer" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }}>
                            Paystack link
                          </a>
                        )}
                      </div>
                    )}
                  </div>
                )
              )}
              {timelineItems.length === 0 && <div className="small muted">No timeline events yet.</div>}
            </div>
          </div>
        </div>
      )}

      {/* 6. MANAGEMENT TAB */}
      {tab === "management" && (
        <div className="grid g2">
          <div className="card">
            <h2>Ownership, SLA &amp; Consent Summary</h2>
            <table className="kv-table">
              <tbody>
                <tr><td className="muted">Assigned owner</td><td>{lead.assigned_to || "Unassigned"}</td></tr>
                <tr><td className="muted">SLA status</td><td>{lead.sla_label}</td></tr>
                <tr><td className="muted">Consent status</td><td>{lead.consentLabel}</td></tr>
                <tr><td className="muted">Consent source</td><td>{lead.consentSource || "—"} {lead.consentAt ? `· ${when(lead.consentAt)}` : ""}</td></tr>
                <tr>
                  <td className="muted">Tags</td>
                  <td>
                    {lead.tags.length > 0
                      ? lead.tags.map((t) => <span key={t} className="pill" style={{ marginRight: 4 }}>{t}</span>)
                      : "—"}
                  </td>
                </tr>
              </tbody>
            </table>
            {lead.consentText && (
              <>
                <h3 style={{ marginTop: 14 }}>Consent Notice Recorded</h3>
                <div className="small muted" style={{ whiteSpace: "pre-wrap" }}>{lead.consentText}</div>
              </>
            )}
          </div>

          <LeadTools
            id={lead.id}
            phone={lead.phone || null}
            email={lead.email || null}
            canDelete={isAdmin}
            canExport={isAdmin}
            optedOut={lead.optedOut}
            marketingConsent={lead.marketingConsent}
            consentStatus={lead.consentStatus}
            whatsAppEnabled={lead.whatsAppEnabled}
            within24hWindow={lead.within24hWindow}
            defaultWhatsAppTemplate={lead.defaultWhatsAppTemplate}
            aiSuggestedReply={lead.ai_suggested_reply || null}
            section="management"
          />
        </div>
      )}
    </>
  );
}
