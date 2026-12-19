"use client";

import { useState, useTransition } from "react";
import { assignLeadAction } from "@/app/actions";

export default function AssignSelect({
  leadId,
  assignedTo,
  staffOptions,
  isAdmin,
  currentUserEmail,
}: {
  leadId: string;
  assignedTo: string | null;
  staffOptions: Array<{ email: string; display_name: string | null }>;
  isAdmin: boolean;
  currentUserEmail: string;
}) {
  const [val, setVal] = useState((assignedTo || "").toLowerCase());
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();

  const options = isAdmin
    ? staffOptions
    : staffOptions.filter((s) => s.email.toLowerCase() === currentUserEmail.toLowerCase());

  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
      <select
        aria-label="Assign lead"
        style={{ width: "auto" }}
        disabled={pending}
        value={val}
        onChange={(e) => {
          const next = e.target.value;
          setVal(next);
          setErr("");
          start(async () => {
            const r = await assignLeadAction(leadId, next || null);
            if ("error" in r && r.error) {
              setErr(r.error);
              setVal((assignedTo || "").toLowerCase());
            }
          });
        }}
      >
        <option value="">Unassigned</option>
        {options.map((m) => (
          <option key={m.email} value={m.email.toLowerCase()}>
            {m.display_name ? `${m.display_name} (${m.email})` : m.email}
          </option>
        ))}
      </select>
      {err && <span className="small muted">{err}</span>}
    </span>
  );
}
