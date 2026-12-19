"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import {
  bookMeetingAction,
  createPaystackLinkAction,
  prepareProposalSignAction,
  processRemindersNowAction,
} from "@/app/actions";
import { formatPesewas } from "@/lib/catalogue";
import { TablePager, useTablePagination } from "./PaginatedTable";
import { when } from "@/lib/format";

export type BookingLinkUi = {
  id: string;
  slug: string;
  title: string;
  duration_minutes: number;
  host_email: string;
  calendar_provider: string;
};

export type MeetingUiRow = {
  id: string;
  lead_id: string | null;
  lead_label: string;
  title: string;
  starts_at: string;
  status: string;
  calendar_provider: string;
  calendar_url: string | null;
  handoff_notes: string | null;
  reminder_24h_sent_at: string | null;
};

export type QuoteConversionRow = {
  id: string;
  lead_id: string | null;
  lead_label: string;
  quote_number: string;
  total_pesewas: number;
  esign_status: string;
  esign_token: string | null;
  esign_signer_name: string | null;
  paystack_status: string;
  paystack_url: string | null;
  payment_method: string | null;
};

export default function MeetingsConversionClient({
  bookingLinks,
  initialMeetings,
  initialQuotes,
  leadOptions,
  canWrite,
  defaultStartsAt = "",
}: {
  bookingLinks: BookingLinkUi[];
  initialMeetings: MeetingUiRow[];
  initialQuotes: QuoteConversionRow[];
  leadOptions: Array<{ id: string; label: string }>;
  canWrite: boolean;
  defaultStartsAt?: string;
}) {
  const [meetings, setMeetings] = useState<MeetingUiRow[]>(initialMeetings);
  const [quotes, setQuotes] = useState<QuoteConversionRow[]>(initialQuotes);
  const [leadId, setLeadId] = useState(leadOptions[0]?.id || "");
  const [title, setTitle] = useState("Raw Honey Wholesale & Sample Call");
  const [startsAt, setStartsAt] = useState(defaultStartsAt);
  const [provider, setProvider] = useState<"google" | "outlook">("google");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();
  const quotesPager = useTablePagination(quotes, 10);

  const handleBook = (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setMsg("");
    start(async () => {
      try {
        const res = await bookMeetingAction({
          leadId: leadId || null,
          title,
          startsAt: new Date(startsAt).toISOString(),
          calendarProvider: provider,
        });
        if (res.ok) {
          setMeetings((prev) => [
            {
              id: res.meetingId,
              lead_id: res.leadId,
              lead_label: leadOptions.find((l) => l.id === res.leadId)?.label || "Lead",
              title,
              starts_at: new Date(startsAt).toISOString(),
              status: "booked",
              calendar_provider: provider,
              calendar_url: res.calendarUrl,
              handoff_notes: res.handoffNotes,
              reminder_24h_sent_at: null,
            },
            ...prev,
          ]);
          setMsg(`Booked meeting, moved lead to "meeting", halted ${res.haltedSequences} sequence(s), and generated handoff brief.`);
        }
      } catch (ex) {
        setErr(ex instanceof Error ? ex.message : "Could not book meeting.");
      }
    });
  };

  const handleReminders = () => {
    start(async () => {
      const res = await processRemindersNowAction();
      setMsg(`Reminders checked: ${res.checked}, sent 24h=${res.sent24h}, sent 1h=${res.sent1h}, skipped=${res.skippedSuppressed}.`);
    });
  };

  const handlePrepareSign = (quoteId: string) => {
    start(async () => {
      const res = await prepareProposalSignAction(quoteId);
      if ("error" in res && res.error) setErr(res.error);
      else if ("signUrl" in res) {
        setQuotes((prev) => prev.map((q) => (q.id === quoteId ? { ...q, esign_token: res.esignToken } : q)));
        setMsg(`E-Sign link ready: ${res.signUrl}`);
      }
    });
  };

  const handlePayLink = (quoteId: string, method: "paystack" | "mobile_money") => {
    start(async () => {
      const res = await createPaystackLinkAction(quoteId, method, method === "mobile_money" ? "MTN/Telecel/AT" : undefined);
      if ("error" in res && res.error) setErr(res.error);
      else if ("paystackUrl" in res) {
        setQuotes((prev) =>
          prev.map((q) => (q.id === quoteId ? { ...q, paystack_url: res.paystackUrl, paystack_status: "pending" } : q))
        );
        setMsg(`${res.dryRun ? "[DRY RUN] " : ""}Payment link created (${res.reference}): ${res.paystackUrl}`);
      }
    });
  };

  return (
    <>
      <div className="greeting-banner">
        <div>
          <h1>Meetings, E-Signature &amp; Paystack / Mobile Money</h1>
          <p className="muted" style={{ margin: 0 }}>
            Booking moves leads to Meeting stage, cancels nurture steps, builds handoff notes &amp; calendar links, and converts signed quotes via Paystack &amp; MoMo.
          </p>
        </div>
        {canWrite && (
          <button type="button" className="btn ghost" disabled={pending} onClick={handleReminders}>
            Process Reminders Now
          </button>
        )}
      </div>

      {err && <div className="alert" role="alert">{err}</div>}
      {msg && <div className="card-white" role="status" style={{ marginBottom: 14, borderColor: "#000000", fontWeight: 600 }}>{msg}</div>}

      <div className="grid g2" style={{ marginBottom: 16 }}>
        <form className="card" onSubmit={handleBook}>
          <h2>Book Discovery / Wholesale Call</h2>
          <label htmlFor="bk-lead">Lead</label>
          <select id="bk-lead" value={leadId} onChange={(e) => setLeadId(e.target.value)}>
            <option value="">-- Select Lead --</option>
            {leadOptions.map((l) => (
              <option key={l.id} value={l.id}>{l.label}</option>
            ))}
          </select>
          <label htmlFor="bk-title">Meeting Title</label>
          <input id="bk-title" required value={title} onChange={(e) => setTitle(e.target.value)} />
          <div className="grid g2" style={{ marginTop: 8 }}>
            <div>
              <label htmlFor="bk-time">Date &amp; Time (GMT)</label>
              <input id="bk-time" type="datetime-local" required value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
            </div>
            <div>
              <label htmlFor="bk-cal">Calendar Provider</label>
              <select id="bk-cal" value={provider} onChange={(e) => setProvider(e.target.value as typeof provider)}>
                <option value="google">Google Calendar</option>
                <option value="outlook">Outlook Calendar</option>
              </select>
            </div>
          </div>
          <p style={{ marginBottom: 0 }}>
            {canWrite && (
              <button type="submit" className="btn" disabled={pending}>
                {pending ? "Booking…" : "Book Meeting & Generate Handoff"}
              </button>
            )}
          </p>
        </form>

        <div className="card">
          <h2>Shareable Booking Links ({bookingLinks.length})</h2>
          <div className="grid" style={{ gap: 10 }}>
            {bookingLinks.map((b) => (
              <div key={b.id} className="card-white">
                <div style={{ fontWeight: 700 }}>{b.title}</div>
                <div className="small muted">{b.duration_minutes} mins · Host: {b.host_email}</div>
                <div className="row" style={{ marginTop: 8, justifyContent: "space-between" }}>
                  <code className="small">/book/{b.slug}</code>
                  <Link href={`/book/${b.slug}`} target="_blank" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }}>
                    Open Booking Page ↗
                  </Link>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Upcoming & Recent Meetings with Handoff Notes */}
      <div className="card" style={{ marginBottom: 16 }}>
        <h2>Booked Meetings &amp; Automated Handoff Notes ({meetings.length})</h2>
        <div className="grid" style={{ gap: 10 }}>
          {meetings.map((m) => (
            <div key={m.id} className="card-white">
              <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                <div className="row" style={{ gap: 8 }}>
                  <span className="pill won">{m.status.toUpperCase()}</span>
                  <strong>{m.title}</strong>
                  <span className="small muted">{m.lead_label} · {when(m.starts_at)}</span>
                </div>
                {m.calendar_url && (
                  <a href={m.calendar_url} target="_blank" rel="noopener noreferrer" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }}>
                    Add to {m.calendar_provider} ↗
                  </a>
                )}
              </div>
              {m.handoff_notes && (
                <pre className="draft" style={{ fontSize: 12, marginTop: 6 }}>{m.handoff_notes}</pre>
              )}
            </div>
          ))}
          {meetings.length === 0 && <div className="small muted">No meetings booked yet.</div>}
        </div>
      </div>

      {/* Proposals, E-Signature & Paystack / Mobile Money */}
      <div className="card">
        <h2>Proposals, E-Signature &amp; Payment Links ({quotes.length})</h2>
        <div className="tablewrap">
          <table>
            <thead>
              <tr><th>Quote</th><th>Lead</th><th>Total</th><th>E-Sign</th><th>Paystack / MoMo</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {quotesPager.pageItems.map((q) => (
                <tr key={q.id}>
                  <td className="mono small" style={{ fontWeight: 700 }}>{q.quote_number}</td>
                  <td className="small">{q.lead_label}</td>
                  <td className="mono small cell-num">{formatPesewas(q.total_pesewas)}</td>
                  <td className="small" title={q.esign_signer_name ? `Signed by ${q.esign_signer_name}` : undefined}>
                    <span className={`pill ${q.esign_status === "signed" ? "won" : "warm"}`}>{q.esign_status}</span>
                  </td>
                  <td className="small">
                    <span className={`pill ${q.paystack_status === "paid" ? "won" : q.paystack_status === "pending" ? "warm" : "cold"}`}>{q.paystack_status}</span>
                    {q.paystack_url && (
                      <a href={q.paystack_url} target="_blank" rel="noopener noreferrer" className="small" style={{ marginLeft: 6 }}>Pay ↗</a>
                    )}
                  </td>
                  <td className="cell-actions">
                    {canWrite && (
                      <div className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                        <button type="button" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }} disabled={pending} onClick={() => handlePrepareSign(q.id)}>
                          {q.esign_token ? "E-Sign Ready" : "Create E-Sign"}
                        </button>
                        <button type="button" className="btn" style={{ padding: "4px 10px", fontSize: 12 }} disabled={pending} onClick={() => handlePayLink(q.id, "paystack")}>
                          Paystack
                        </button>
                        <button type="button" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }} disabled={pending} onClick={() => handlePayLink(q.id, "mobile_money")}>
                          MoMo
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {quotes.length === 0 && (
                <tr><td colSpan={6} className="small muted">No pro-forma quotes created yet (create one from any lead page).</td></tr>
              )}
            </tbody>
          </table>
          <TablePager
            page={quotesPager.page}
            totalPages={quotesPager.totalPages}
            totalItems={quotes.length}
            startIndex={quotesPager.startIndex}
            endIndex={quotesPager.endIndex}
            onPageChange={quotesPager.setPage}
          />
        </div>
      </div>
    </>
  );
}
