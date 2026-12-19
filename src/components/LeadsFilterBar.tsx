"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { STAGES } from "@/lib/format";

type StaffOption = {
  email: string;
  display_name: string | null;
};

const TRACK_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "b2c", label: "B2C Retail" },
  { value: "horeca", label: "HoReCa" },
  { value: "manufacturer", label: "Manufacturers" },
  { value: "csr_beekeeping", label: "CSR & Training" },
  { value: "unknown", label: "Unclassified" },
];

const TEMP_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "hot", label: "Hot" },
  { value: "warm", label: "Warm" },
  { value: "cold", label: "Cold" },
];

function formatStageLabel(stage: string): string {
  return stage.charAt(0).toUpperCase() + stage.slice(1);
}

export default function LeadsFilterBar({
  initialFilters,
  isAdmin,
  staffOptions,
}: {
  initialFilters: {
    q?: string;
    track?: string;
    stage?: string;
    temp?: string;
    assigned?: string;
  };
  isAdmin: boolean;
  staffOptions: StaffOption[];
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [query, setQuery] = useState(initialFilters.q || "");

  const track = initialFilters.track || "";
  const stage = initialFilters.stage || "";
  const temp = initialFilters.temp || "";
  const assigned = initialFilters.assigned || "";

  const activeCount = [initialFilters.q, track, stage, temp, assigned].filter(Boolean).length;

  const navigateWith = (overrides?: Partial<Record<"q" | "track" | "stage" | "temp" | "assigned", string>>) => {
    const fd = formRef.current ? new FormData(formRef.current) : null;
    const next: Record<"q" | "track" | "stage" | "temp" | "assigned", string> = {
      q: overrides?.q !== undefined ? overrides.q : String(fd?.get("q") ?? query).trim(),
      track: overrides?.track !== undefined ? overrides.track : String(fd?.get("track") ?? track),
      stage: overrides?.stage !== undefined ? overrides.stage : String(fd?.get("stage") ?? stage),
      temp: overrides?.temp !== undefined ? overrides.temp : String(fd?.get("temp") ?? temp),
      assigned: overrides?.assigned !== undefined ? overrides.assigned : String(fd?.get("assigned") ?? assigned),
    };
    const params = new URLSearchParams();
    if (next.q) params.set("q", next.q);
    if (next.track) params.set("track", next.track);
    if (next.stage) params.set("stage", next.stage);
    if (next.temp) params.set("temp", next.temp);
    if (next.assigned) params.set("assigned", next.assigned);
    const qs = params.toString();
    router.push(qs ? `/leads?${qs}` : "/leads");
  };

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    navigateWith();
  };

  return (
    <form
      ref={formRef}
      className="filters filters-toolbar"
      method="get"
      action="/leads"
      onSubmit={handleSubmit}
    >
      <div className="filters-search">
        <svg
          className="filters-search-icon"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="7" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
        <input
          name="q"
          type="text"
          aria-label="Search leads"
          autoComplete="off"
          suppressHydrationWarning
          placeholder="Search name, company, phone..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && (
          <button
            type="button"
            className="filters-search-clear"
            aria-label="Clear search query"
            onClick={() => {
              setQuery("");
              navigateWith({ q: "" });
            }}
          >
            ×
          </button>
        )}
      </div>

      <select
        name="track"
        aria-label="Filter by track"
        value={track}
        className={track ? "is-active" : undefined}
        onChange={(e) => navigateWith({ track: e.target.value })}
      >
        <option value="">All tracks</option>
        {TRACK_OPTIONS.map((t) => (
          <option key={t.value} value={t.value}>
            {t.label}
          </option>
        ))}
      </select>

      <select
        name="stage"
        aria-label="Filter by stage"
        value={stage}
        className={stage ? "is-active" : undefined}
        onChange={(e) => navigateWith({ stage: e.target.value })}
      >
        <option value="">All stages</option>
        {STAGES.map((s) => (
          <option key={s} value={s}>
            {formatStageLabel(s)}
          </option>
        ))}
      </select>

      <select
        name="temp"
        aria-label="Filter by temperature"
        value={temp}
        className={temp ? "is-active" : undefined}
        onChange={(e) => navigateWith({ temp: e.target.value })}
      >
        <option value="">All temps</option>
        {TEMP_OPTIONS.map((t) => (
          <option key={t.value} value={t.value}>
            {t.label}
          </option>
        ))}
      </select>

      <select
        name="assigned"
        aria-label="Filter by owner"
        value={assigned}
        className={assigned ? "is-active" : undefined}
        onChange={(e) => navigateWith({ assigned: e.target.value })}
      >
        <option value="">All owners</option>
        <option value="unassigned">Unassigned</option>
        {isAdmin &&
          staffOptions.map((m) => (
            <option key={m.email} value={m.email}>
              {m.display_name || m.email}
            </option>
          ))}
      </select>

      <div className="filters-actions">
        <button type="submit" className="btn">
          Filter
        </button>
        {activeCount > 0 && (
          <Link
            className="btn ghost"
            href="/leads"
            onClick={() => setQuery("")}
            title="Clear all active filters"
          >
            Clear ({activeCount})
          </Link>
        )}
      </div>
    </form>
  );
}
