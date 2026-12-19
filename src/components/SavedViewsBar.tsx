"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { deleteViewAction, saveViewAction } from "@/app/actions";

export type SavedViewItem = {
  id: string;
  name: string;
  owner_email: string;
  shared: boolean;
  filters: {
    q?: string;
    track?: string;
    stage?: string;
    temp?: string;
    assigned?: string;
  };
};

function filtersToHref(f: SavedViewItem["filters"]): string {
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  if (f.track) p.set("track", f.track);
  if (f.stage) p.set("stage", f.stage);
  if (f.temp) p.set("temp", f.temp);
  if (f.assigned) p.set("assigned", f.assigned);
  const qs = p.toString();
  return qs ? `/leads?${qs}` : "/leads";
}

function sameFilters(a: SavedViewItem["filters"], b: SavedViewItem["filters"]): boolean {
  return (
    (a.q || "") === (b.q || "") &&
    (a.track || "") === (b.track || "") &&
    (a.stage || "") === (b.stage || "") &&
    (a.temp || "") === (b.temp || "") &&
    (a.assigned || "") === (b.assigned || "")
  );
}

const BUILTIN_VIEWS: Array<{ label: string; filters: SavedViewItem["filters"] }> = [
  { label: "All leads", filters: {} },
  { label: "Hot leads", filters: { temp: "hot" } },
  { label: "HoReCa", filters: { track: "horeca" } },
  { label: "Quoted", filters: { stage: "quoted" } },
  { label: "Unassigned", filters: { assigned: "unassigned" } },
];

export default function SavedViewsBar({
  currentFilters,
  savedViews,
  isAdmin,
  currentUserEmail,
}: {
  currentFilters: SavedViewItem["filters"];
  savedViews: SavedViewItem[];
  isAdmin: boolean;
  currentUserEmail: string;
}) {
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();

  const hasActiveFilter = Boolean(
    currentFilters.q || currentFilters.track || currentFilters.stage || currentFilters.temp || currentFilters.assigned
  );

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setErr("");
    start(async () => {
      const r = await saveViewAction({ name: name.trim(), filters: currentFilters, shared });
      if ("error" in r && r.error) setErr(r.error);
      else {
        setName("");
        setShared(false);
        setSaving(false);
      }
    });
  };

  return (
    <div style={{ marginBottom: 12 }}>
      <div className="row" style={{ gap: 6 }}>
        {BUILTIN_VIEWS.map((v) => {
          const active = sameFilters(currentFilters, v.filters);
          return (
            <Link
              key={v.label}
              href={filtersToHref(v.filters)}
              className={`pill${active ? " hot" : ""}`}
              aria-current={active ? "page" : undefined}
              style={{ textDecoration: "none" }}
            >
              {v.label}
            </Link>
          );
        })}

        {savedViews.map((v) => {
          const canDelete = isAdmin || v.owner_email.toLowerCase() === currentUserEmail.toLowerCase();
          const active = sameFilters(currentFilters, v.filters);
          return (
            <span key={v.id} className={`pill ${active ? "hot" : "warm"}`} style={{ gap: 6 }}>
              <Link
                href={filtersToHref(v.filters)}
                aria-current={active ? "page" : undefined}
                style={{ textDecoration: "none", fontWeight: 700, color: "inherit" }}
              >
                {v.name}
                {v.shared ? " · team" : ""}
              </Link>
              {canDelete && (
                <button
                  type="button"
                  aria-label={`Delete saved view ${v.name}`}
                  disabled={pending}
                  onClick={() => start(() => { void deleteViewAction(v.id); })}
                  style={{
                    border: 0,
                    background: "transparent",
                    padding: "0 2px",
                    cursor: "pointer",
                    fontWeight: 800,
                    color: "inherit",
                  }}
                >
                  ×
                </button>
              )}
            </span>
          );
        })}

        {hasActiveFilter && !saving && (
          <button
            type="button"
            className="btn ghost"
            style={{ padding: "4px 10px", fontSize: 12 }}
            onClick={() => setSaving(true)}
          >
            + Save current view
          </button>
        )}
      </div>

      {saving && (
        <form onSubmit={handleSave} className="row" style={{ marginTop: 8, gap: 8 }}>
          <input
            placeholder="View name (e.g. Hot HoReCa Accra)"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
            style={{ width: "min(230px, 100%)", flex: "1 1 180px" }}
          />
          {isAdmin && (
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, margin: 0, textTransform: "none", letterSpacing: 0 }}>
              <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} style={{ width: "auto" }} />
              <span className="small">Share with team</span>
            </label>
          )}
          <button type="submit" className="btn" disabled={pending || !name.trim()}>
            Save
          </button>
          <button type="button" className="btn ghost" onClick={() => setSaving(false)}>
            Cancel
          </button>
          {err && <span className="small muted">{err}</span>}
        </form>
      )}
    </div>
  );
}
