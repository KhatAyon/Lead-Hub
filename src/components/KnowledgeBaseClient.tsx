"use client";

import { useState, useTransition } from "react";
import { upsertKnowledgeEntryAction } from "@/app/actions";
import { when } from "@/lib/format";
import type { KnowledgeEntry, KnowledgeType } from "@/modules/knowledge/service";

const TYPE_LABELS: Record<KnowledgeType, string> = {
  voice: "Brand Voice",
  offer: "Offer & Pricing",
  faq: "FAQ",
  objection: "Objection Handling",
  never_say: "Never-Say Rules",
  figures: "Key Figures",
  boilerplate: "Boilerplate",
};

export default function KnowledgeBaseClient({
  initialEntries,
  canEdit,
}: {
  initialEntries: KnowledgeEntry[];
  canEdit: boolean;
}) {
  const [entries, setEntries] = useState<KnowledgeEntry[]>(initialEntries);
  const [entryKey, setEntryKey] = useState("");
  const [type, setType] = useState<KnowledgeType>("offer");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [scanText, setScanText] = useState("");
  const [scanFlags, setScanFlags] = useState<string[] | null>(null);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();

  const loadForEdit = (e: KnowledgeEntry) => {
    setEntryKey(e.entry_key);
    setType(e.type);
    setTitle(e.title);
    setBody(e.body);
    setMsg("");
    setErr("");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleSave = (ev: React.FormEvent) => {
    ev.preventDefault();
    setErr("");
    setMsg("");
    start(async () => {
      const res = await upsertKnowledgeEntryAction({
        entryKey: entryKey || title.toLowerCase().replace(/[^a-z0-9]+/g, "_"),
        type,
        title,
        body,
      });
      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }
      if ("ok" in res && res.ok && res.entry) {
        setEntries((prev) => {
          const without = prev.filter((x) => x.entry_key !== res.entry.entry_key);
          return [res.entry, ...without];
        });
        setMsg(`Saved "${res.entry.title}" as version v${res.entry.version}. Bots now use this version.`);
        setEntryKey("");
        setTitle("");
        setBody("");
      }
    });
  };

  const runClientScanner = () => {
    const flags: string[] = [];
    if (/\b(guarantee[ds]?\s+(returns?|profits?)|double\s+your\s+money)\b/i.test(scanText)) {
      flags.push("Guaranteed returns / profit promise");
    }
    if (/\b(cures?|heals?|treats?|prevents?)\s+(for\s+)?(cancer|diabetes|hiv|ulcers?|hypertension|malaria|covid|asthma)\b/i.test(scanText)) {
      flags.push("Unverified medical / disease-cure claim");
    }
    if (/\b(only\s+\d+\s+(jars?|bottles?)\s+left|expires?\s+in\s+\d+\s+minutes?)\b/i.test(scanText)) {
      flags.push("Fake urgency / scarcity pressure");
    }
    if (/\b([2-9]\d|100)\s*%\s*(off|discount)\b/i.test(scanText)) {
      flags.push("Unauthorised discount (>15%)");
    }
    setScanFlags(flags);
  };

  return (
    <>
      <div className="greeting-banner">
        <div>
          <h1>Knowledge Base</h1>
          <p className="muted" style={{ margin: 0 }}>
            Versioned source material injected into every bot prompt, HoneyBot answer, and the Never-Say compliance scanner.
          </p>
        </div>
        <span className="live-badge">{entries.length} approved entries</span>
      </div>

      {err && <div className="alert" role="alert">{err}</div>}
      {msg && (
        <div className="card-white" role="status" style={{ marginBottom: 14, borderColor: "#000000" }}>
          <span className="small" style={{ fontWeight: 600 }}>{msg}</span>
        </div>
      )}

      {canEdit && (
        <form className="card" onSubmit={handleSave} style={{ marginBottom: 16 }}>
          <h2>{entryKey ? `New Version for "${entryKey}"` : "Add or Version Knowledge Entry"}</h2>
          <div className="grid g2">
            <div>
              <label htmlFor="kb-type">Category</label>
              <select id="kb-type" value={type} onChange={(e) => setType(e.target.value as KnowledgeType)}>
                {Object.entries(TYPE_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="kb-key">Entry Key (versioned automatically)</label>
              <input
                id="kb-key"
                value={entryKey}
                onChange={(e) => setEntryKey(e.target.value)}
                placeholder="e.g. core_offer, objection_shipping"
              />
            </div>
          </div>
          <label htmlFor="kb-title">Title</label>
          <input id="kb-title" value={title} onChange={(e) => setTitle(e.target.value)} required placeholder="e.g. Verified Products & Pricing" />
          <label htmlFor="kb-body">Approved Content</label>
          <textarea
            id="kb-body"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            required
            placeholder="Write verified brand guidance or Never-Say rules (prefix banned phrases with ban_phrase: ...)"
            style={{ minHeight: 110 }}
          />
          <p style={{ marginBottom: 0 }}>
            <button type="submit" className="btn" disabled={pending}>
              {pending ? "Publishing version…" : "Publish New Approved Version"}
            </button>
          </p>
        </form>
      )}

      <div className="card" style={{ marginBottom: 16 }}>
        <h2>Never-Say Rule Scanner Preview</h2>
        <div className="row">
          <input
            placeholder="Paste sample copy to test (e.g. 'Honey cures diabetes and only 2 jars left! 50% off')"
            value={scanText}
            onChange={(e) => setScanText(e.target.value)}
            style={{ flex: 1, minWidth: 240 }}
          />
          <button type="button" className="btn ghost" onClick={runClientScanner}>
            Scan Copy
          </button>
        </div>
        {scanFlags !== null && (
          <div style={{ marginTop: 10 }}>
            {scanFlags.length === 0 ? (
              <span className="pill won">Clean — no built-in Never-Say violations detected</span>
            ) : (
              <div className="alert" style={{ marginBottom: 0 }}>
                <strong>Flagged:</strong> {scanFlags.join(" · ")}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="grid g2">
        {entries.map((e) => (
          <article key={e.id} className="card">
            <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
              <div>
                <div className="row" style={{ gap: 6 }}>
                  <span className="pill">{TYPE_LABELS[e.type] || e.type}</span>
                  <span className="pill hot">v{e.version}</span>
                </div>
                <h2 style={{ marginTop: 8, marginBottom: 4 }}>{e.title}</h2>
                <div className="small muted mono">{e.entry_key} · updated by {e.updated_by} · {when(e.created_at)}</div>
              </div>
              {canEdit && (
                <button type="button" className="btn ghost" style={{ padding: "5px 10px", fontSize: 12 }} onClick={() => loadForEdit(e)}>
                  Edit (v{e.version + 1})
                </button>
              )}
            </div>
            <div className="card-white" style={{ marginTop: 12, whiteSpace: "pre-wrap" }}>
              {e.body}
            </div>
          </article>
        ))}
      </div>
    </>
  );
}
