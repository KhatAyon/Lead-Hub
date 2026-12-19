"use client";

import { useState, useTransition } from "react";
import { assignLeadAction } from "@/app/actions";

export default function ClaimLeadButton({
  leadId,
  userEmail,
}: {
  leadId: string;
  userEmail: string;
}) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState("");
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
      <button
        type="button"
        className="btn ghost"
        style={{ padding: "4px 10px", fontSize: 12 }}
        disabled={pending}
        onClick={() =>
          start(async () => {
            setErr("");
            const r = await assignLeadAction(leadId, userEmail);
            if ("error" in r && r.error) setErr(r.error);
          })
        }
      >
        {pending ? "Claiming…" : "Claim"}
      </button>
      {err && <span className="small muted">{err}</span>}
    </span>
  );
}
