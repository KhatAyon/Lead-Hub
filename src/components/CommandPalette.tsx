"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

type QuickLead = {
  id: string;
  name: string;
  company: string | null;
  phone: string | null;
  track: string;
  stage: string;
  temperature: string;
  score: number;
};

type QuickRoute = {
  href: string;
  label: string;
  hint: string;
  adminOnly?: boolean;
};

const QUICK_ROUTES: QuickRoute[] = [
  { href: "/", label: "Dashboard", hint: "g d" },
  { href: "/pipeline", label: "Pipeline (Kanban)", hint: "g p" },
  { href: "/leads", label: "Leads Hub: All Leads", hint: "g l" },
  { href: "/my-leads", label: "Leads Hub: My Leads", hint: "g m" },
  { href: "/leads/new", label: "Leads Hub: Add New Lead", hint: "c" },
  { href: "/import", label: "Leads Hub: Import CSV", hint: "admin", adminOnly: true },
  { href: "/inbox", label: "WhatsApp Inbox", hint: "g i" },
  { href: "/discover", label: "AI Studio: Lead Engine (Prompts & Scraper)", hint: "g e" },
  { href: "/bots", label: "AI Studio: Agent Team & Spend Caps", hint: "g b", adminOnly: true },
  { href: "/knowledge", label: "AI Studio: Knowledge Base", hint: "g k" },
  { href: "/approvals", label: "Approval Queue", hint: "g a" },
  { href: "/outreach", label: "Outreach: Engine & Replies", hint: "g o" },
  { href: "/sequences", label: "Outreach: Nurture Sequences", hint: "admin", adminOnly: true },
  { href: "/campaigns", label: "Outreach: Email Campaigns & Segments", hint: "g f" },
  { href: "/content", label: "Content Studio & Social Inbox", hint: "g s" },
  { href: "/pages", label: "Pages & Capture: Landing & SEO", hint: "g u" },
  { href: "/embed", label: "Pages & Capture: Forms, HoneyBot & QR", hint: "admin", adminOnly: true },
  { href: "/workflows", label: "Automation Workflows", hint: "g w" },
  { href: "/meetings", label: "Meetings & Paystack Conversion", hint: "g t" },
  { href: "/reports", label: "Reports: Weekly & Monthly Reports", hint: "g r" },
  { href: "/analytics", label: "Reports: Attribution & Funnels", hint: "admin", adminOnly: true },
  { href: "/settings", label: "Settings: Workspaces & API Vault", hint: "admin", adminOnly: true },
  { href: "/audit", label: "Settings: Audit Log", hint: "admin", adminOnly: true },
  { href: "/notifications", label: "Notifications", hint: "g n" },
];

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

export default function CommandPalette({
  role,
  open,
  onOpenChange,
}: {
  role: string;
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [leads, setLeads] = useState<QuickLead[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [helpOpen, setHelpOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const gPrefixRef = useRef<number>(0);

  const allowedRoutes = QUICK_ROUTES.filter((r) => !r.adminOnly || role === "admin");
  const filteredRoutes = query.trim()
    ? allowedRoutes.filter((r) => r.label.toLowerCase().includes(query.trim().toLowerCase()))
    : allowedRoutes.slice(0, 7);

  const totalItems = leads.length + filteredRoutes.length;

  // Global keyboard shortcuts (Cmd/Ctrl+K, /, ?, c, g+d/m/p/l/i/n)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setHelpOpen(false);
        onOpenChange(!open);
        return;
      }
      if (e.key === "Escape") {
        if (open) onOpenChange(false);
        if (helpOpen) setHelpOpen(false);
        return;
      }
      if (open || isTypingTarget(e.target)) return;

      const k = e.key.toLowerCase();
      const now = Date.now();
      if (gPrefixRef.current && now - gPrefixRef.current < 900) {
        gPrefixRef.current = 0;
        const map: Record<string, string> = {
          d: "/",
          e: "/discover",
          a: "/approvals",
          o: "/outreach",
          s: "/content",
          f: "/campaigns",
          u: "/pages",
          w: "/workflows",
          r: "/reports",
          t: "/meetings",
          k: "/knowledge",
          b: "/bots",
          m: "/my-leads",
          p: "/pipeline",
          l: "/leads",
          i: "/inbox",
          n: "/notifications",
        };
        if (map[k]) {
          e.preventDefault();
          router.push(map[k]);
        }
        return;
      }

      if (k === "g") {
        gPrefixRef.current = now;
      } else if (e.key === "/") {
        e.preventDefault();
        onOpenChange(true);
      } else if (k === "c") {
        e.preventDefault();
        router.push("/leads/new");
      } else if (e.key === "?") {
        e.preventDefault();
        setHelpOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, helpOpen, onOpenChange, router]);

  // Focus input on open
  useEffect(() => {
    if (open) {
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    } else {
      setQuery("");
    }
  }, [open]);

  // Debounced live lead search
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/leads/search?q=${encodeURIComponent(query.trim())}`, {
          signal: controller.signal,
        });
        if (res.ok) {
          const json = (await res.json()) as { items?: QuickLead[] };
          setLeads(Array.isArray(json.items) ? json.items : []);
          setActiveIdx(0);
        }
      } catch {
        // ignore abort/network hiccup
      } finally {
        setLoading(false);
      }
    }, 140);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, query]);

  const selectByIndex = (idx: number) => {
    if (idx < leads.length) {
      const target = leads[idx];
      if (target) {
        onOpenChange(false);
        router.push(`/leads/${target.id}`);
      }
      return;
    }
    const route = filteredRoutes[idx - leads.length];
    if (route) {
      onOpenChange(false);
      router.push(route.href);
    }
  };

  if (helpOpen) {
    return (
      <div className="cmd-backdrop" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" onClick={() => setHelpOpen(false)}>
        <div className="cmd-modal" onClick={(e) => e.stopPropagation()} style={{ padding: 20 }}>
          <div className="row" style={{ justifyContent: "space-between", marginBottom: 12 }}>
            <h2 style={{ margin: 0 }}>Keyboard Shortcuts</h2>
            <button type="button" className="btn ghost" style={{ padding: "4px 10px" }} onClick={() => setHelpOpen(false)}>
              Esc
            </button>
          </div>
          <table className="kv-table">
            <tbody>
              <tr><td>Open Command Palette</td><td className="mono" style={{ textAlign: "right" }}>⌘K / Ctrl+K / /</td></tr>
              <tr><td>Go to Dashboard</td><td className="mono" style={{ textAlign: "right" }}>g then d</td></tr>
              <tr><td>Go to My Leads</td><td className="mono" style={{ textAlign: "right" }}>g then m</td></tr>
              <tr><td>Go to Pipeline</td><td className="mono" style={{ textAlign: "right" }}>g then p</td></tr>
              <tr><td>Go to All Leads</td><td className="mono" style={{ textAlign: "right" }}>g then l</td></tr>
              <tr><td>Go to Inbox</td><td className="mono" style={{ textAlign: "right" }}>g then i</td></tr>
              <tr><td>Go to Notifications</td><td className="mono" style={{ textAlign: "right" }}>g then n</td></tr>
              <tr><td>Create New Lead</td><td className="mono" style={{ textAlign: "right" }}>c</td></tr>
              <tr><td>Toggle Shortcuts Help</td><td className="mono" style={{ textAlign: "right" }}>?</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (!open) return null;

  return (
    <div className="cmd-backdrop" role="dialog" aria-modal="true" aria-label="Command palette" onClick={() => onOpenChange(false)}>
      <div className="cmd-modal" onClick={(e) => e.stopPropagation()}>
        <div className="cmd-input-wrap">
          <input
            ref={inputRef}
            id="cmd-palette-search"
            name="cmd_q"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search leads by name, phone, company, or jump to a page…"
            aria-label="Command palette search"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIdx((i) => (totalItems ? (i + 1) % totalItems : 0));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIdx((i) => (totalItems ? (i - 1 + totalItems) % totalItems : 0));
              } else if (e.key === "Enter" && totalItems > 0) {
                e.preventDefault();
                selectByIndex(activeIdx);
              }
            }}
          />
          <button type="button" className="btn ghost" style={{ padding: "5px 10px", fontSize: 12 }} onClick={() => onOpenChange(false)}>
            Esc
          </button>
        </div>

        <div className="cmd-list" role="listbox">
          <div className="cmd-section">Leads {loading ? "· searching…" : ""}</div>
          {leads.map((l, idx) => (
            <button
              key={l.id}
              type="button"
              role="option"
              aria-selected={activeIdx === idx}
              className={`cmd-item${activeIdx === idx ? " active" : ""}`}
              onMouseEnter={() => setActiveIdx(idx)}
              onClick={() => selectByIndex(idx)}
            >
              <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                <strong>{l.name}</strong>
                {l.company ? <span className="muted"> · {l.company}</span> : null}
                {l.phone ? <span className="mono muted"> · {l.phone}</span> : null}
              </span>
              <span className={`pill ${l.temperature}`} style={{ flexShrink: 0 }}>{l.stage} · {l.score}</span>
            </button>
          ))}
          {!loading && leads.length === 0 && (
            <div className="small muted" style={{ padding: "8px 14px" }}>
              No matching leads.
            </div>
          )}

          {filteredRoutes.length > 0 && (
            <>
              <div className="cmd-section">Navigation</div>
              {filteredRoutes.map((r, rIdx) => {
                const idx = leads.length + rIdx;
                return (
                  <button
                    key={r.href}
                    type="button"
                    role="option"
                    aria-selected={activeIdx === idx}
                    className={`cmd-item${activeIdx === idx ? " active" : ""}`}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => selectByIndex(idx)}
                  >
                    <span>{r.label}</span>
                    <span className="small mono muted">{r.hint}</span>
                  </button>
                );
              })}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
