"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { moveStage } from "@/app/actions";
import { ghs, shortTrackLabel, STAGES, when } from "@/lib/format";
import KanbanBoard, { type KanbanCardItem } from "./KanbanBoard";
import { TablePager, useTablePagination } from "./PaginatedTable";
import EmptyState from "./EmptyState";

export type PipelineMeetingItem = {
  id: string;
  lead_id: string | null;
  title: string;
  starts_at: string;
  status: string;
};

type ViewMode = "board" | "table" | "calendar";
type CalendarFilter = "all" | "followup" | "meeting";

type CalendarEventItem = {
  id: string;
  dateKey: string;
  timeLabel: string;
  kind: "followup" | "meeting";
  leadId: string | null;
  title: string;
  subtitle: string;
  stage: string;
  hot: boolean;
};

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function toDateKey(year: number, monthIndex: number, day: number): string {
  const d = new Date(Date.UTC(year, monthIndex, day));
  return d.toISOString().slice(0, 10);
}

function getCalendarCells(year: number, monthIndex: number) {
  const firstDay = new Date(Date.UTC(year, monthIndex, 1));
  const startDow = (firstDay.getUTCDay() + 6) % 7; // Mon = 0 .. Sun = 6
  const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const totalCells = Math.ceil((startDow + daysInMonth) / 7) * 7;

  const cells: Array<{
    dateKey: string;
    dayNum: number;
    inMonth: boolean;
  }> = [];

  for (let i = 0; i < totalCells; i++) {
    const offset = i - startDow + 1;
    const d = new Date(Date.UTC(year, monthIndex, offset));
    cells.push({
      dateKey: d.toISOString().slice(0, 10),
      dayNum: d.getUTCDate(),
      inMonth: d.getUTCMonth() === monthIndex,
    });
  }
  return cells;
}

function formatDayHeading(dateKey: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return dateKey;
  const d = new Date(`${dateKey}T12:00:00Z`);
  return d.toLocaleDateString("en-GB", {
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

export default function PipelineWorkspace({
  initialLeads,
  meetings,
  todayIso,
  initialYear,
  initialMonth,
}: {
  initialLeads: KanbanCardItem[];
  meetings: PipelineMeetingItem[];
  todayIso: string;
  initialYear: number;
  initialMonth: number;
}) {
  const router = useRouter();
  const [view, setView] = useState<ViewMode>("board");
  const [leads, setLeads] = useState<KanbanCardItem[]>(initialLeads);
  const [search, setSearch] = useState("");
  const [trackFilter, setTrackFilter] = useState("");
  const [stageFilter, setStageFilter] = useState("");
  const [err, setErr] = useState("");
  const [, start] = useTransition();

  // Calendar state
  const [calYear, setCalYear] = useState(initialYear);
  const [calMonth, setCalMonth] = useState(initialMonth);
  const [selectedDay, setSelectedDay] = useState(todayIso);
  const [calFilter, setCalFilter] = useState<CalendarFilter>("all");

  useEffect(() => {
    setLeads(initialLeads);
  }, [initialLeads]);

  const handleMoveStage = (leadId: string, nextStage: string, lostReason?: string) => {
    const current = leads.find((l) => l.id === leadId);
    if (!current || current.stage === nextStage) return;

    const prevStage = current.stage;
    setErr("");
    setLeads((prev) => prev.map((l) => (l.id === leadId ? { ...l, stage: nextStage } : l)));

    start(async () => {
      try {
        await moveStage(leadId, nextStage, lostReason);
      } catch (e) {
        setLeads((prev) => prev.map((l) => (l.id === leadId ? { ...l, stage: prevStage } : l)));
        setErr(e instanceof Error ? e.message : "Could not change stage — reverted.");
      }
    });
  };

  const filteredLeads = useMemo(() => {
    const q = search.trim().toLowerCase();
    return leads.filter((l) => {
      if (trackFilter && l.track !== trackFilter) return false;
      if (stageFilter && l.stage !== stageFilter) return false;
      if (q) {
        const hay = `${l.name} ${l.company || ""} ${l.phone || ""} ${l.ai_next_action || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [leads, search, trackFilter, stageFilter]);

  const openFiltered = useMemo(
    () => filteredLeads.filter((l) => l.stage !== "won" && l.stage !== "lost"),
    [filteredLeads]
  );
  const totalOpenValue = useMemo(
    () => openFiltered.reduce((sum, l) => sum + Number(l.est_value_ghs || 0), 0),
    [openFiltered]
  );

  const scheduledEvents = useMemo(() => {
    const items: CalendarEventItem[] = [];
    const visibleLeadMap = new Map(filteredLeads.map((l) => [l.id, l]));

    if (calFilter === "all" || calFilter === "followup") {
      for (const l of filteredLeads) {
        if (l.stage === "won" || l.stage === "lost") continue;
        const dateKey =
          l.due_date && /^\d{4}-\d{2}-\d{2}$/.test(l.due_date)
            ? l.due_date
            : l.next_followup_at
              ? new Date(l.next_followup_at).toISOString().slice(0, 10)
              : "";
        if (!dateKey) continue;
        const timeStr = l.next_followup_at ? l.next_followup_at.slice(11, 16) : "09:00";
        items.push({
          id: `fu-${l.id}`,
          dateKey,
          timeLabel: `${timeStr} GMT`,
          kind: "followup",
          leadId: l.id,
          title: l.name,
          subtitle: l.next_action_label || l.ai_next_action || "Follow-up scheduled",
          stage: l.stage,
          hot: l.temperature === "hot" || l.sla_overdue,
        });
      }
    }

    if (calFilter === "all" || calFilter === "meeting") {
      for (const m of meetings) {
        if (m.status === "cancelled") continue;
        if (m.lead_id && (trackFilter || stageFilter || search.trim()) && !visibleLeadMap.has(m.lead_id)) {
          continue;
        }
        const dt = new Date(m.starts_at);
        if (Number.isNaN(dt.getTime())) continue;
        const dateKey = dt.toISOString().slice(0, 10);
        const linked = m.lead_id ? visibleLeadMap.get(m.lead_id) : undefined;
        items.push({
          id: `mt-${m.id}`,
          dateKey,
          timeLabel: `${dt.toISOString().slice(11, 16)} GMT`,
          kind: "meeting",
          leadId: m.lead_id,
          title: linked ? `${linked.name} · ${m.title}` : m.title,
          subtitle: m.status,
          stage: linked?.stage || "meeting",
          hot: true,
        });
      }
    }

    return items.sort((a, b) => a.timeLabel.localeCompare(b.timeLabel));
  }, [filteredLeads, meetings, calFilter, trackFilter, stageFilter, search]);

  const eventsByDate = useMemo(() => {
    const map = new Map<string, CalendarEventItem[]>();
    for (const ev of scheduledEvents) {
      const list = map.get(ev.dateKey) || [];
      list.push(ev);
      map.set(ev.dateKey, list);
    }
    return map;
  }, [scheduledEvents]);

  const unscheduledOpenLeads = useMemo(
    () =>
      openFiltered.filter(
        (l) => !(l.due_date && /^\d{4}-\d{2}-\d{2}$/.test(l.due_date)) && !l.next_followup_at
      ),
    [openFiltered]
  );

  const tablePager = useTablePagination(filteredLeads, 10);
  const unscheduledPager = useTablePagination(unscheduledOpenLeads, 10);
  const calCells = useMemo(() => getCalendarCells(calYear, calMonth), [calYear, calMonth]);
  const selectedDayEvents = eventsByDate.get(selectedDay) || [];

  const shiftMonth = (delta: number) => {
    const next = new Date(Date.UTC(calYear, calMonth + delta, 1));
    setCalYear(next.getUTCFullYear());
    setCalMonth(next.getUTCMonth());
    setSelectedDay(toDateKey(next.getUTCFullYear(), next.getUTCMonth(), 1));
  };

  return (
    <>
      <div className="pipeline-head">
        <div>
          <h1 style={{ marginBottom: 2 }}>Pipeline</h1>
          <p className="small muted" style={{ margin: 0 }}>
            {openFiltered.length} open leads · {ghs(totalOpenValue)} open value · {scheduledEvents.length} scheduled follow-ups &amp; meetings
          </p>
        </div>

        {/* Monochrome View Switcher */}
        <div className="hub-tabs" role="tablist" aria-label="Pipeline view mode" style={{ marginBottom: 0 }}>
          <button
            type="button"
            role="tab"
            aria-selected={view === "board"}
            className={`hub-tab${view === "board" ? " active" : ""}`}
            style={{ border: 0, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 6 }}
            onClick={() => setView("board")}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <rect x="3" y="4" width="5" height="16" rx="1" />
              <rect x="10" y="4" width="5" height="11" rx="1" />
              <rect x="17" y="4" width="4" height="14" rx="1" />
            </svg>
            <span>Board</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === "table"}
            className={`hub-tab${view === "table" ? " active" : ""}`}
            style={{ border: 0, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 6 }}
            onClick={() => setView("table")}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <line x1="3" y1="6" x2="21" y2="6" />
              <line x1="3" y1="12" x2="21" y2="12" />
              <line x1="3" y1="18" x2="21" y2="18" />
            </svg>
            <span>Table</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === "calendar"}
            className={`hub-tab${view === "calendar" ? " active" : ""}`}
            style={{ border: 0, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 6 }}
            onClick={() => setView("calendar")}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <rect x="3" y="4" width="18" height="18" rx="2" />
              <line x1="16" y1="2" x2="16" y2="6" />
              <line x1="8" y1="2" x2="8" y2="6" />
              <line x1="3" y1="10" x2="21" y2="10" />
            </svg>
            <span>Calendar</span>
          </button>
        </div>
      </div>

      {/* Shared Pipeline Filters */}
      <div className="filters">
        <input
          id="pipe-search"
          name="pipe_search"
          type="search"
          aria-label="Filter pipeline leads"
          placeholder="Search lead, company, phone, action…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          id="pipe-track"
          name="pipe_track"
          aria-label="Filter by track"
          value={trackFilter}
          onChange={(e) => setTrackFilter(e.target.value)}
        >
          <option value="">All tracks</option>
          <option value="b2c">B2C</option>
          <option value="horeca">HoReCa</option>
          <option value="manufacturer">Manufacturer</option>
          <option value="csr_beekeeping">CSR &amp; Training</option>
        </select>
        <select
          id="pipe-stage"
          name="pipe_stage"
          aria-label="Filter by stage"
          value={stageFilter}
          onChange={(e) => setStageFilter(e.target.value)}
        >
          <option value="">All stages</option>
          {STAGES.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
        {(search || trackFilter || stageFilter) && (
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              setSearch("");
              setTrackFilter("");
              setStageFilter("");
            }}
          >
            Reset
          </button>
        )}
      </div>

      {err && (
        <div className="alert" role="alert">
          {err}
        </div>
      )}

      {/* VIEW 1: KANBAN BOARD */}
      {view === "board" && <KanbanBoard initialLeads={filteredLeads} onMoveStage={handleMoveStage} />}

      {/* VIEW 2: SINGLE-LINE 10-ROW TABLE */}
      {view === "table" && (
        <div className="card">
          {filteredLeads.length === 0 ? (
            <EmptyState
              title="No pipeline leads match"
              description="Try clearing the filters above or add a new lead."
              actionLabel="Add lead"
              actionHref="/leads/new"
            />
          ) : (
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>Lead</th>
                    <th>Phone</th>
                    <th>Track</th>
                    <th>Stage</th>
                    <th>Score</th>
                    <th>Next Follow-up</th>
                    <th style={{ textAlign: "right" }}>Value</th>
                  </tr>
                </thead>
                <tbody>
                  {tablePager.pageItems.map((l) => (
                    <tr
                      key={l.id}
                      className="row-clickable"
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest("a,button,select")) return;
                        router.push(`/leads/${l.id}`);
                      }}
                    >
                      <td title={l.company ? `${l.name} — ${l.company}` : l.name}>
                        <Link href={`/leads/${l.id}`} style={{ fontWeight: 700 }}>{l.name}</Link>
                      </td>
                      <td className="small mono">{l.phone || "—"}</td>
                      <td className="small">{shortTrackLabel(l.track)}</td>
                      <td className="cell-actions">
                        <select
                          id={`pipe-tbl-stage-${l.id}`}
                          name={`pipe_tbl_stage_${l.id}`}
                          aria-label={`Change stage for ${l.name}`}
                          value={l.stage}
                          style={{ width: "auto", padding: "4px 30px 4px 10px", fontSize: 12 }}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            const next = e.target.value;
                            const reason =
                              next === "lost" ? window.prompt("Why was this lead lost? (optional)") || undefined : undefined;
                            handleMoveStage(l.id, next, reason);
                          }}
                        >
                          {STAGES.map((s) => (
                            <option key={s} value={s}>{s}</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <span className={`pill ${l.temperature}`}>{l.score}</span>
                      </td>
                      <td className="small mono">
                        {l.due_date || (l.next_followup_at ? when(l.next_followup_at) : "—")}
                      </td>
                      <td className="small mono cell-num">{ghs(l.est_value_ghs)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <TablePager
                page={tablePager.page}
                totalPages={tablePager.totalPages}
                totalItems={filteredLeads.length}
                startIndex={tablePager.startIndex}
                endIndex={tablePager.endIndex}
                onPageChange={tablePager.setPage}
              />
            </div>
          )}
        </div>
      )}

      {/* VIEW 3: CALENDAR VIEW */}
      {view === "calendar" && (
        <div className="grid" style={{ gap: 16 }}>
          <div className="cal-layout">
            <div className="cal-card">
              <div className="cal-toolbar">
                <div className="row" style={{ gap: 6 }}>
                  <button type="button" className="btn ghost" style={{ padding: "5px 10px", fontSize: 12 }} onClick={() => shiftMonth(-1)}>
                    ← Prev
                  </button>
                  <strong style={{ fontSize: 16, padding: "0 6px" }}>
                    {MONTH_NAMES[calMonth]} {calYear}
                  </strong>
                  <button type="button" className="btn ghost" style={{ padding: "5px 10px", fontSize: 12 }} onClick={() => shiftMonth(1)}>
                    Next →
                  </button>
                  <button
                    type="button"
                    className="btn ghost"
                    style={{ padding: "5px 10px", fontSize: 12 }}
                    onClick={() => {
                      setCalYear(initialYear);
                      setCalMonth(initialMonth);
                      setSelectedDay(todayIso);
                    }}
                  >
                    Today
                  </button>
                </div>

                <div className="row" style={{ gap: 6 }}>
                  {(
                    [
                      { key: "all", label: "All" },
                      { key: "followup", label: "Follow-ups" },
                      { key: "meeting", label: "Meetings" },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      className={`btn ${calFilter === f.key ? "" : "ghost"}`}
                      style={{ padding: "5px 10px", fontSize: 12 }}
                      onClick={() => setCalFilter(f.key)}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="cal-weekdays" aria-hidden="true">
                {WEEKDAYS.map((wd) => (
                  <div key={wd} className="cal-weekday">{wd}</div>
                ))}
              </div>

              <div className="cal-grid" role="grid" aria-label={`${MONTH_NAMES[calMonth]} ${calYear} pipeline calendar`}>
                {calCells.map((cell) => {
                  const dayEvents = eventsByDate.get(cell.dateKey) || [];
                  const isToday = cell.dateKey === todayIso;
                  const isSelected = cell.dateKey === selectedDay;
                  return (
                    <button
                      key={cell.dateKey}
                      type="button"
                      onClick={() => setSelectedDay(cell.dateKey)}
                      className={`cal-day${cell.inMonth ? "" : " outside"}${isToday ? " today" : ""}${isSelected ? " selected" : ""}`}
                    >
                      <div className="cal-day-num">
                        <span className={isToday ? "cal-day-badge" : undefined}>{cell.dayNum}</span>
                        {dayEvents.length > 0 && (
                          <span className="small muted" style={{ fontSize: 10.5 }}>{dayEvents.length}</span>
                        )}
                      </div>
                      {dayEvents.slice(0, 3).map((ev) => (
                        <span
                          key={ev.id}
                          className={`cal-event${ev.kind === "meeting" ? " meeting" : ev.hot ? " hot" : ""}`}
                          title={`${ev.timeLabel} · ${ev.title} — ${ev.subtitle}`}
                        >
                          {ev.kind === "meeting" ? "● " : ""}
                          {ev.title}
                        </span>
                      ))}
                      {dayEvents.length > 3 && (
                        <span className="cal-more">+{dayEvents.length - 3} more</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Selected Day Agenda */}
            <aside className="cal-agenda" aria-label="Selected day agenda">
              <div className="row" style={{ justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                <h2 style={{ margin: 0 }}>{formatDayHeading(selectedDay)}</h2>
                <span className="pill">{selectedDayEvents.length}</span>
              </div>
              {selectedDayEvents.length === 0 ? (
                <p className="small muted" style={{ margin: 0 }}>
                  Nothing scheduled for this date. Click any lead below or open its Qualification tab to set a follow-up date.
                </p>
              ) : (
                <div className="grid" style={{ gap: 8 }}>
                  {selectedDayEvents.map((ev) => (
                    <div key={ev.id} className="card-white" style={{ padding: 12 }}>
                      <div className="row" style={{ justifyContent: "space-between", marginBottom: 4 }}>
                        <span className={`pill ${ev.kind === "meeting" ? "won" : ev.hot ? "hot" : "warm"}`}>
                          {ev.kind === "meeting" ? "Meeting" : "Follow-up"}
                        </span>
                        <span className="small mono muted">{ev.timeLabel}</span>
                      </div>
                      <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                        {ev.leadId ? (
                          <Link href={`/leads/${ev.leadId}`}>{ev.title}</Link>
                        ) : (
                          ev.title
                        )}
                      </div>
                      <div className="small muted" style={{ marginTop: 2 }}>{ev.subtitle}</div>
                      <div className="row" style={{ justifyContent: "space-between", marginTop: 8 }}>
                        <span className={`pill ${ev.stage}`}>{ev.stage}</span>
                        {ev.leadId && (
                          <Link href={`/leads/${ev.leadId}`} className="small" style={{ fontWeight: 600 }}>
                            Open profile →
                          </Link>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </aside>
          </div>

          {unscheduledOpenLeads.length > 0 && (
            <div className="card">
              <h2>Unscheduled Open Leads ({unscheduledOpenLeads.length})</h2>
              <div className="tablewrap">
                <table>
                  <thead>
                    <tr>
                      <th>Lead</th>
                      <th>Phone</th>
                      <th>Track</th>
                      <th>Stage</th>
                      <th>Score</th>
                      <th style={{ textAlign: "right" }}>Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {unscheduledPager.pageItems.map((l) => (
                      <tr
                        key={l.id}
                        className="row-clickable"
                        onClick={() => router.push(`/leads/${l.id}`)}
                      >
                        <td title={l.company ? `${l.name} — ${l.company}` : l.name}>
                          <Link href={`/leads/${l.id}`} style={{ fontWeight: 700 }}>{l.name}</Link>
                        </td>
                        <td className="small mono">{l.phone || "—"}</td>
                        <td className="small">{shortTrackLabel(l.track)}</td>
                        <td><span className={`pill ${l.stage}`}>{l.stage}</span></td>
                        <td><span className={`pill ${l.temperature}`}>{l.score}</span></td>
                        <td className="small mono cell-num">{ghs(l.est_value_ghs)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <TablePager
                  page={unscheduledPager.page}
                  totalPages={unscheduledPager.totalPages}
                  totalItems={unscheduledOpenLeads.length}
                  startIndex={unscheduledPager.startIndex}
                  endIndex={unscheduledPager.endIndex}
                  onPageChange={unscheduledPager.setPage}
                />
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
