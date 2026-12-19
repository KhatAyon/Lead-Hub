"use client";
import { useState, useTransition } from "react";
import { getBriefing, scoreUnscored } from "@/app/actions";

export default function BriefingButton({ unscored }: { unscored: number }) {
  const [text, setText] = useState("");
  const [msg, setMsg] = useState("");
  const [pending, start] = useTransition();
  return (
    <div>
      <div className="row">
        <button
          className="btn"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await getBriefing();
              setText("text" in r && r.text ? r.text : `Could not generate: ${"error" in r ? r.error : ""}`);
            })
          }
        >
          {pending ? "Thinking…" : "✦ AI Daily Briefing"}
        </button>
        {unscored > 0 && (
          <button
            className="btn ghost"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await scoreUnscored();
                setMsg(`Scored ${r.done} lead(s). Refresh to see updates.`);
              })
            }
          >
            Score {Math.min(unscored, 25)} unscored leads
          </button>
        )}
      </div>
      {msg && <p className="small muted">{msg}</p>}
      {text && <pre className="draft">{text}</pre>}
    </div>
  );
}
