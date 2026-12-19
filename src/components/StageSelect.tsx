"use client";

import { useEffect, useState, useTransition } from "react";
import { moveStage } from "@/app/actions";
import { STAGES } from "@/lib/format";

export default function StageSelect({ id, stage }: { id: string; stage: string }) {
  const [value, setValue] = useState(stage);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();

  useEffect(() => {
    setValue(stage);
  }, [stage]);

  return (
    <div style={{ display: "inline-flex", flexDirection: "column", gap: 4 }}>
      <select
        aria-label="Lead stage"
        value={value}
        disabled={pending}
        style={{ width: "auto", fontSize: 13, padding: "5px 32px 5px 10px" }}
        onChange={(e) => {
          const next = e.target.value;
          const prev = value;
          const reason = next === "lost" ? window.prompt("Why was this lead lost? (optional)") || undefined : undefined;
          setError("");
          setValue(next);
          start(async () => {
            try {
              await moveStage(id, next, reason);
            } catch (err) {
              setValue(prev);
              setError(err instanceof Error ? err.message : "Could not change stage.");
            }
          });
        }}
      >
        {STAGES.map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
      </select>
      {error && (
        <span className="small" role="alert" style={{ color: "#991b1b", maxWidth: 280, fontWeight: 600 }}>
          {error}
        </span>
      )}
    </div>
  );
}
