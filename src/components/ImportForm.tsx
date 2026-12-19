"use client";
import { useState, useTransition } from "react";
import { importCsv } from "@/app/actions";

export default function ImportForm() {
  const [csv, setCsv] = useState("");
  const [ai, setAi] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [pending, start] = useTransition();

  return (
    <div className="card" style={{ maxWidth: 720 }}>
      <label htmlFor="import-csv-file">Upload a CSV file</label>
      <input id="import-csv-file" name="csv_file" type="file" accept=".csv,text/csv" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setCsv(await f.text()); }} />
      <label htmlFor="import-csv-text">…or paste CSV text</label>
      <textarea id="import-csv-text" name="csv_text" value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={"name,phone,email,company,location,interest,tags\nAma Mensah,0244000000,,,Accra,1L bottles,retail"} />
      <label htmlFor="import-csv-ai" style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input id="import-csv-ai" name="score_ai" type="checkbox" style={{ width: "auto" }} checked={ai} onChange={(e) => setAi(e.target.checked)} />
        Score with AI during import (only applied for 60 contacts or fewer)
      </label>
      <p>
        <button className="btn" disabled={pending || !csv.trim()} onClick={() => start(async () => setResult(await importCsv(csv, ai)))}>
          {pending ? "Importing…" : "Import contacts"}
        </button>
      </p>
      {result?.error && <div className="alert">{result.error}</div>}
      {result?.ok && (
        <div>
          <b>{result.created}</b> created · <b>{result.merged}</b> merged with existing · <b>{result.failed}</b> skipped
          {result.note && <p className="small muted">{result.note}</p>}
        </div>
      )}
    </div>
  );
}
