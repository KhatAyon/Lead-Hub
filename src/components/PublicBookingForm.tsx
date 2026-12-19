"use client";

import { useState } from "react";

export default function PublicBookingForm({
  slug,
  durationMinutes,
  defaultStartsAt = "",
}: {
  slug: string;
  durationMinutes: number;
  defaultStartsAt?: string;
}) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [startsAt, setStartsAt] = useState(defaultStartsAt);
  const [provider, setProvider] = useState<"google" | "outlook">("google");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [booked, setBooked] = useState<{ calendarUrl: string; startsAt: string } | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      const res = await fetch(`/api/public/book/${encodeURIComponent(slug)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          attendee_name: name,
          attendee_phone: phone,
          attendee_email: email,
          starts_at: new Date(startsAt).toISOString(),
          calendar_provider: provider,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; calendarUrl?: string };
      if (!res.ok || !json.ok || !json.calendarUrl) {
        setError(json.error || "Could not complete booking.");
        return;
      }
      setBooked({ calendarUrl: json.calendarUrl, startsAt });
    } catch {
      setError("Network error. Please retry.");
    } finally {
      setSubmitting(false);
    }
  };

  if (booked) {
    return (
      <div style={{ border: "1.5px solid #09090b", borderRadius: 12, padding: 20 }}>
        <div style={{ fontSize: 12, fontWeight: 700, textTransform: "uppercase" }}>Meeting Confirmed</div>
        <h2 style={{ margin: "6px 0 10px" }}>Your {durationMinutes}-minute session is booked</h2>
        <p style={{ color: "#3f3f46" }}>Date/Time: {booked.startsAt.replace("T", " ")} (Africa/Accra)</p>
        <a
          href={booked.calendarUrl}
          target="_blank"
          rel="noopener noreferrer"
          style={{ display: "inline-block", background: "#09090b", color: "#ffffff", padding: "10px 16px", borderRadius: 8, textDecoration: "none", fontWeight: 700 }}
        >
          Add to {provider === "outlook" ? "Outlook" : "Google"} Calendar →
        </a>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} style={{ border: "1px solid #d4d4d8", borderRadius: 12, padding: 20 }}>
      {error && <div style={{ marginBottom: 10, color: "#991b1b", fontWeight: 600 }}>{error}</div>}
      <div style={{ display: "grid", gap: 12 }}>
        <div>
          <label style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Full Name</label>
          <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Chef Ama Owusu" style={{ width: "100%", padding: 10, borderRadius: 8, border: "1px solid #d4d4d8" }} />
        </div>
        <div>
          <label style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 4 }}>WhatsApp / Phone Number</label>
          <input required value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+233 24 000 0000" style={{ width: "100%", padding: 10, borderRadius: 8, border: "1px solid #d4d4d8" }} />
        </div>
        <div>
          <label style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Email Address</label>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="buyer@hotel.com" style={{ width: "100%", padding: 10, borderRadius: 8, border: "1px solid #d4d4d8" }} />
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <div>
            <label style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Preferred Time (GMT)</label>
            <input type="datetime-local" required value={startsAt} onChange={(e) => setStartsAt(e.target.value)} style={{ width: "100%", padding: 10, borderRadius: 8, border: "1px solid #d4d4d8" }} />
          </div>
          <div>
            <label style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Calendar Sync</label>
            <select value={provider} onChange={(e) => setProvider(e.target.value as "google" | "outlook")} style={{ width: "100%", padding: "10px 36px 10px 12px", borderRadius: 8, border: "1px solid #d4d4d8" }}>
              <option value="google">Google Calendar</option>
              <option value="outlook">Outlook Calendar</option>
            </select>
          </div>
        </div>
        <button type="submit" disabled={submitting} style={{ padding: "12px 18px", background: "#09090b", color: "#ffffff", border: "none", borderRadius: 8, fontWeight: 700, cursor: "pointer" }}>
          {submitting ? "Booking…" : `Confirm ${durationMinutes}-Min Call`}
        </button>
      </div>
    </form>
  );
}
