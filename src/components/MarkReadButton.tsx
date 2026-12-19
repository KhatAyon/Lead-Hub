"use client";

import { useState, useTransition } from "react";
import { markLeadInboxRead } from "@/app/actions";

export default function MarkReadButton({
  leadId,
  label = "Mark read",
}: {
  leadId: string;
  label?: string;
}) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState("");

  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
      <button
        type="button"
        className="btn ghost"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setErr("");
            const res = await markLeadInboxRead(leadId);
            if ("error" in res && res.error) setErr(res.error);
          })
        }
      >
        {pending ? "Saving…" : label}
      </button>
      {err && <span className="small muted">{err}</span>}
    </span>
  );
}
