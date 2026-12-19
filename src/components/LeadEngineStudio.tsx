"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import {
  deleteLeadPromptAction,
  deletePromptChatSessionAction,
  importDiscoveredLeadsAction,
  runLeadDiscoveryAction,
  saveLeadPromptAction,
  sendPromptChatMessageAction,
} from "@/app/actions";
import { ghs, shortTrackLabel, trackLabel, when } from "@/lib/format";
import type {
  DiscoveredLead,
  DiscoveryMode,
  GeneratedPrompt,
  PromptChatMessage,
} from "@/lib/lead-engine";
import type { Track } from "@/lib/knowledge";
import EmptyState from "./EmptyState";
import { TablePager, useTablePagination } from "./PaginatedTable";

function renderInlineBold(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={i}>{part.slice(2, -2)}</strong>;
    }
    return part;
  });
}

export type SavedLeadPromptItem = {
  id: string;
  created_at: string;
  owner_email: string;
  title: string;
  track: Track;
  location: string;
  niche: string;
  prompt: string;
  search_queries: string[];
  outreach_angle: string | null;
  shared: boolean;
};

export type PromptChatSessionItem = {
  id: string;
  created_at: string;
  updated_at: string;
  title: string;
  track: Track;
  location: string;
  messages: PromptChatMessage[];
};

export type EnrichedDiscoveredLead = DiscoveredLead & { in_crm?: boolean };

export type DiscoveryRunSummary = {
  id: string;
  created_at: string;
  actor_email: string;
  prompt: string;
  track: Track;
  location: string;
  mode: DiscoveryMode;
  urls_scraped: number;
  leads_found: number;
  leads_imported: number;
  notes: string;
  results: EnrichedDiscoveredLead[];
};

const STARTER_CHIPS: Array<{ label: string; sub: string; text: string }> = [
  {
    label: "Hotels & Bakeries in Accra",
    sub: "HoReCa · 25L bulk honey jerrycans",
    text: "Generate a lead scraping prompt for 15 boutique hotels, brunch cafés, and artisan bakeries in Osu, East Legon, and Airport Residential, Accra that could buy 25L raw honey jerrycans.",
  },
  {
    label: "Tema & Kumasi Food Processors",
    sub: "Manufacturer · FDA/GSA/Halal compliance",
    text: "Create a prompt to find 12 Ghanaian granola, cereal, ginger drink, and herbal tea manufacturers in Tema and Kumasi needing FDA, GSA, and Halal-certified bulk raw honey.",
  },
  {
    label: "Corporate Gifting & Hampers",
    sub: "B2C · Luxury bundles & WELCOME10",
    text: "Build a prompt to discover corporate hamper curators, luxury gift box studios, and organic health stores in Accra for our Artisanal Duo and Ultimate Honey Reserve bundles.",
  },
  {
    label: "CSR & Beekeeping NGOs",
    sub: "CSR / Beekeeping · Training partnerships",
    text: "Write a prompt to find youth agribusiness NGOs and corporate ESG sustainability desks in Ghana that could sponsor rural beekeeping training and starter apiaries.",
  },
];

const MODE_LABELS: Record<DiscoveryMode, string> = {
  hybrid: "Live Google Search + URL Scrape",
  live_grounded: "Live Google Search Grounding",
  url_scrape: "Direct Public URL Scrape",
  demo_simulated: "Preview Mode (Demo Prospects)",
};

export default function LeadEngineStudio({
  initialSavedPrompts,
  initialChatSessions,
  initialRuns,
  liveAiEnabled,
  currentUserEmail,
  isAdmin,
}: {
  initialSavedPrompts: SavedLeadPromptItem[];
  initialChatSessions: PromptChatSessionItem[];
  initialRuns: DiscoveryRunSummary[];
  liveAiEnabled: boolean;
  currentUserEmail: string;
  isAdmin: boolean;
}) {
  const [tab, setTab] = useState<"chat" | "scraper" | "history">("chat");

  // ---------- Gemini-Style Prompt Chat state ----------
  const [sessions, setSessions] = useState<PromptChatSessionItem[]>(initialChatSessions);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(initialChatSessions[0]?.id || null);
  const [chatInput, setChatInput] = useState("");
  const [savedPrompts, setSavedPrompts] = useState<SavedLeadPromptItem[]>(initialSavedPrompts);
  const [savedPromptTitles, setSavedPromptTitles] = useState<Set<string>>(
    () => new Set(initialSavedPrompts.map((p) => p.title.toLowerCase()))
  );
  const [chatPending, startChat] = useTransition();
  const [savePending, startSave] = useTransition();
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const chatInputRef = useRef<HTMLTextAreaElement | null>(null);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) || null,
    [sessions, activeSessionId]
  );

  // Auto-scroll chat canvas when new messages arrive
  useEffect(() => {
    if (tab === "chat" && chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [tab, activeSession?.messages.length, chatPending]);

  // ---------- Lead Scraper & Runner state ----------
  const [scrapePrompt, setScrapePrompt] = useState(
    initialSavedPrompts[0]?.prompt ||
      initialChatSessions[0]?.messages.find((m) => m.prompts?.length)?.prompts?.[0]?.prompt ||
      "Find 10 boutique hotels, artisan bakeries, and brunch cafés in Osu and East Legon, Accra that serve breakfast buffets and could buy 25L raw honey jerrycans (GHS 1,500 / promo GHS 1,380). Extract business name, contact role, Ghanaian phone/WhatsApp (+233), email, website, and location."
  );
  const [scrapeTrack, setScrapeTrack] = useState<Track>("horeca");
  const [scrapeLocation, setScrapeLocation] = useState("East Legon & Osu, Accra");
  const [urlsText, setUrlsText] = useState("");
  const [maxResults, setMaxResults] = useState(10);
  const [scrapeDiscoveredUrls, setScrapeDiscoveredUrls] = useState(true);

  const [activeRunId, setActiveRunId] = useState<string | null>(initialRuns[0]?.id || null);
  const [activeMode, setActiveMode] = useState<DiscoveryMode | null>(initialRuns[0]?.mode || null);
  const [activeNotice, setActiveNotice] = useState(initialRuns[0]?.notes || "");
  const [urlsScraped, setUrlsScraped] = useState(initialRuns[0]?.urls_scraped || 0);
  const [blockedUrls, setBlockedUrls] = useState<string[]>([]);
  const [groundingSources, setGroundingSources] = useState<Array<{ title: string; url: string }>>([]);
  const [results, setResults] = useState<EnrichedDiscoveredLead[]>(initialRuns[0]?.results || []);
  const [runs, setRuns] = useState<DiscoveryRunSummary[]>(initialRuns);

  // Selection, filtering & import state
  const [resultFilter, setResultFilter] = useState<"all" | "phone" | "email" | "hot" | "new">("all");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [importedIds, setImportedIds] = useState<Set<string>>(new Set());
  const [err, setErr] = useState("");
  const [statusMsg, setStatusMsg] = useState("");
  const [expandedPromptKeys, setExpandedPromptKeys] = useState<Record<string, boolean>>({});
  const [copiedPromptKey, setCopiedPromptKey] = useState<string | null>(null);
  const [scrapePending, startScrape] = useTransition();
  const [importPending, startImport] = useTransition();

  const filteredResults = useMemo(() => {
    return results.filter((l) => {
      if (resultFilter === "phone") return Boolean(l.phone);
      if (resultFilter === "email") return Boolean(l.email);
      if (resultFilter === "hot") return l.score >= 75 || l.temperature === "hot";
      if (resultFilter === "new") return !l.in_crm && !importedIds.has(l.id);
      return true;
    });
  }, [results, resultFilter, importedIds]);

  const resultsPager = useTablePagination(filteredResults, 10);

  const phoneCount = results.filter((l) => Boolean(l.phone)).length;
  const emailCount = results.filter((l) => Boolean(l.email)).length;
  const newCount = results.filter((l) => !l.in_crm && !importedIds.has(l.id)).length;

  // ---------- Prompt Chat handlers ----------
  const sendChatMessage = (rawText?: string) => {
    const text = (rawText ?? chatInput).trim();
    if (!text || chatPending) return;
    setErr("");
    setStatusMsg("");
    setChatInput("");

    // Optimistic user bubble if we have an active session
    const optimisticMsg: PromptChatMessage = {
      id: `opt-${Date.now()}`,
      role: "user",
      text,
      created_at: new Date().toISOString(),
    };
    const currentSessionId = activeSessionId;
    if (currentSessionId) {
      setSessions((prev) =>
        prev.map((s) =>
          s.id === currentSessionId ? { ...s, messages: [...s.messages, optimisticMsg] } : s
        )
      );
    }

    startChat(async () => {
      const res = await sendPromptChatMessageAction({
        sessionId: currentSessionId,
        message: text,
        trackHint: activeSession?.track,
        locationHint: activeSession?.location,
      });

      if ("error" in res && res.error) {
        setErr(res.error);
        if (currentSessionId) {
          setSessions((prev) =>
            prev.map((s) =>
              s.id === currentSessionId
                ? { ...s, messages: s.messages.filter((m) => m.id !== optimisticMsg.id) }
                : s
            )
          );
        }
        return;
      }

      if ("ok" in res && res.ok && res.session) {
        const updated = res.session as PromptChatSessionItem;
        setSessions((prev) => {
          const exists = prev.some((s) => s.id === updated.id);
          const next = exists
            ? prev.map((s) => (s.id === updated.id ? updated : s))
            : [updated, ...prev];
          return next.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
        });
        setActiveSessionId(updated.id);
      }
    });
  };

  const handleNewChat = () => {
    setActiveSessionId(null);
    setChatInput("");
    setErr("");
    setTimeout(() => chatInputRef.current?.focus(), 30);
  };

  const handleDeleteChat = (id: string) => {
    startChat(async () => {
      const res = await deletePromptChatSessionAction(id);
      if ("ok" in res && res.ok) {
        setSessions((prev) => {
          const remaining = prev.filter((s) => s.id !== id);
          if (activeSessionId === id) {
            setActiveSessionId(remaining[0]?.id || null);
          }
          return remaining;
        });
      }
    });
  };

  const handleSavePrompt = (p: GeneratedPrompt) => {
    setErr("");
    startSave(async () => {
      const res = await saveLeadPromptAction({
        title: p.title,
        track: p.track,
        location: p.location,
        niche: p.niche,
        prompt: p.prompt,
        search_queries: p.search_queries,
        outreach_angle: p.outreach_angle,
        shared: true,
      });
      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }
      if ("ok" in res && res.ok && res.item) {
        setSavedPrompts((prev) => [res.item as SavedLeadPromptItem, ...prev]);
        setSavedPromptTitles((prev) => new Set(prev).add(p.title.toLowerCase()));
        setStatusMsg(`Saved "${p.title}" to remembered prompts library.`);
      }
    });
  };

  const handleDeleteSavedPrompt = (id: string) => {
    startSave(async () => {
      const res = await deleteLeadPromptAction(id);
      if ("ok" in res && res.ok) {
        setSavedPrompts((prev) => prev.filter((p) => p.id !== id));
      }
    });
  };

  const executeDiscovery = (opts: { prompt: string; track: Track; location: string; urlsRaw?: string }) => {
    const cleanPrompt = opts.prompt.trim();
    if (!cleanPrompt) return;
    setErr("");
    setStatusMsg("");
    setSelectedIds([]);
    setImportedIds(new Set());

    const targetUrls = (opts.urlsRaw ?? urlsText)
      .split(/[\n,\s]+/)
      .map((s) => s.trim())
      .filter((s) => /^https?:\/\//i.test(s))
      .slice(0, 8);

    startScrape(async () => {
      const res = await runLeadDiscoveryAction({
        prompt: cleanPrompt,
        track: opts.track,
        location: opts.location || undefined,
        targetUrls,
        maxResults,
        scrapeDiscoveredUrls,
      });

      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }

      if ("ok" in res && res.ok) {
        setActiveRunId(res.runId);
        setActiveMode(res.mode);
        setActiveNotice(res.notice);
        setUrlsScraped(res.urlsScraped);
        setBlockedUrls(res.blockedUrls);
        setGroundingSources(res.groundingSources);
        setResults(res.leads);
        setResultFilter("all");
        setSelectedIds(res.leads.filter((l) => !l.in_crm).map((l) => l.id));

        if (res.runId) {
          const newRun: DiscoveryRunSummary = {
            id: res.runId,
            created_at: new Date().toISOString(),
            actor_email: currentUserEmail,
            prompt: cleanPrompt,
            track: res.track,
            location: res.location,
            mode: res.mode,
            urls_scraped: res.urlsScraped,
            leads_found: res.leads.length,
            leads_imported: 0,
            notes: res.notice,
            results: res.leads,
          };
          setRuns((prev) => [newRun, ...prev.slice(0, 14)]);
        }
      }
    });
  };

  const sendPromptToScraper = (promptText: string, track: Track, location: string) => {
    setScrapePrompt(promptText);
    setScrapeTrack(track);
    setScrapeLocation(location);
    setTab("scraper");
    executeDiscovery({ prompt: promptText, track, location });
  };

  // ---------- Scraper handlers ----------
  const handleRunDiscovery = (e: React.FormEvent) => {
    e.preventDefault();
    executeDiscovery({ prompt: scrapePrompt, track: scrapeTrack, location: scrapeLocation });
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const selectAllVisibleNew = () => {
    const ids = filteredResults.filter((l) => !importedIds.has(l.id)).map((l) => l.id);
    setSelectedIds(ids);
  };

  const handleImportSelected = () => {
    const chosen = results.filter((l) => selectedIds.includes(l.id));
    if (chosen.length === 0) return;
    setErr("");
    setStatusMsg("");

    startImport(async () => {
      const res = await importDiscoveredLeadsAction({
        runId: activeRunId,
        leads: chosen,
      });
      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }
      if ("ok" in res && res.ok) {
        setImportedIds((prev) => {
          const next = new Set(prev);
          for (const c of chosen) next.add(c.id);
          return next;
        });
        setSelectedIds([]);
        setStatusMsg(
          `Imported to CRM: ${res.created} new lead(s) created, ${res.merged} merged with existing contacts${res.skipped ? `, ${res.skipped} skipped` : ""}.`
        );
        if (activeRunId) {
          setRuns((prev) =>
            prev.map((r) =>
              r.id === activeRunId ? { ...r, leads_imported: r.leads_imported + res.created + res.merged } : r
            )
          );
        }
      }
    });
  };

  const loadRunFromHistory = (run: DiscoveryRunSummary) => {
    setActiveRunId(run.id);
    setActiveMode(run.mode);
    setActiveNotice(run.notes);
    setUrlsScraped(run.urls_scraped);
    setBlockedUrls([]);
    setGroundingSources([]);
    setResults(run.results);
    setScrapePrompt(run.prompt);
    setScrapeTrack(run.track);
    setScrapeLocation(run.location);
    setSelectedIds([]);
    setImportedIds(new Set());
    setTab("scraper");
  };

  return (
    <>
      <div className="greeting-banner">
        <div>
          <h1>✦ AI Lead Engine</h1>
          <p className="muted" style={{ margin: 0 }}>
            Chat with the Prompt Studio (with persistent memory of past chats &amp; saved prompts), then run any prompt in the Lead Scraper to extract and import Ghana leads.
          </p>
        </div>
        <span className="live-badge">
          <span className="role-dot" />
          {liveAiEnabled ? "Live Gemini + Grounded Scraper" : "Interactive Chat + Direct URL Scraper"}
        </span>
      </div>

      {/* Mode tabs */}
      <div className="row" role="tablist" aria-label="AI Lead Engine workspaces" style={{ marginBottom: 16 }}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "chat"}
          className={`btn${tab === "chat" ? "" : " ghost"}`}
          onClick={() => setTab("chat")}
        >
          ✦ 1. Prompt Chat Studio ({sessions.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "scraper"}
          className={`btn${tab === "scraper" ? "" : " ghost"}`}
          onClick={() => setTab("scraper")}
        >
          2. Prompt → Scrape Leads ({results.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "history"}
          className={`btn${tab === "history" ? "" : " ghost"}`}
          onClick={() => setTab("history")}
        >
          3. Scrape History ({runs.length})
        </button>
      </div>

      {err && (
        <div className="alert" role="alert">
          {err}
        </div>
      )}
      {statusMsg && (
        <div
          role="status"
          className="card-white"
          style={{
            marginBottom: 14,
            borderColor: "#000000",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
          }}
        >
          <span className="small" style={{ fontWeight: 600 }}>
            {statusMsg}
          </span>
          <Link href="/leads" className="btn ghost" style={{ padding: "5px 12px", fontSize: 12 }}>
            View in All Leads →
          </Link>
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 1: GEMINI-STYLE CONVERSATIONAL PROMPT CHAT WITH MEMORY            */}
      {/* ===================================================================== */}
      {tab === "chat" && (
        <div className="pchat-shell">
          {/* Left History & Memory Sidebar */}
          <aside className="pchat-sidebar" aria-label="Prompt chat history and saved prompts">
            <button type="button" className="btn" style={{ width: "100%" }} onClick={handleNewChat}>
              + New chat
            </button>

            <div>
              <h3 style={{ marginBottom: 6 }}>Recent Chats ({sessions.length})</h3>
              {sessions.length === 0 ? (
                <p className="small muted" style={{ margin: 0 }}>
                  Your prompt conversations are saved automatically here.
                </p>
              ) : (
                <div className="pchat-thread-list">
                  {sessions.map((s) => {
                    const isActive = s.id === activeSessionId;
                    return (
                      <div
                        key={s.id}
                        className={`pchat-thread-item${isActive ? " active" : ""}`}
                        role="button"
                        tabIndex={0}
                        onClick={() => setActiveSessionId(s.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setActiveSessionId(s.id);
                          }
                        }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div
                            className="small"
                            style={{
                              fontWeight: 700,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {s.title}
                          </div>
                          <div className="muted" style={{ fontSize: 11 }}>
                            {s.messages.length} msgs · {s.track}
                          </div>
                        </div>
                        <button
                          type="button"
                          aria-label={`Delete chat ${s.title}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteChat(s.id);
                          }}
                          style={{
                            border: 0,
                            background: "transparent",
                            color: "inherit",
                            cursor: "pointer",
                            fontWeight: 700,
                            padding: "2px 6px",
                            flexShrink: 0,
                          }}
                        >
                          ×
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
              <h3 style={{ marginBottom: 6 }}>Remembered Prompts ({savedPrompts.length})</h3>
              {savedPrompts.length === 0 ? (
                <p className="small muted" style={{ margin: 0 }}>
                  Save any generated prompt from chat to keep it in long-term memory.
                </p>
              ) : (
                <div className="pchat-thread-list">
                  {savedPrompts.map((p) => {
                    const canDelete = isAdmin || p.owner_email.toLowerCase() === currentUserEmail.toLowerCase();
                    return (
                      <div
                        key={p.id}
                        className="card-white"
                        style={{ padding: "8px 10px", borderRadius: 12, display: "grid", gap: 5 }}
                      >
                        <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
                          <span className="small" style={{ fontWeight: 700, lineHeight: 1.25 }}>
                            {p.title}
                          </span>
                          {canDelete && (
                            <button
                              type="button"
                              aria-label={`Delete saved prompt ${p.title}`}
                              onClick={() => handleDeleteSavedPrompt(p.id)}
                              style={{ border: 0, background: "transparent", cursor: "pointer", color: "var(--muted)", padding: 0 }}
                            >
                              ×
                            </button>
                          )}
                        </div>
                        <div className="muted" style={{ fontSize: 11 }}>
                          {trackLabel(p.track)} · {p.location}
                        </div>
                        <div className="row" style={{ gap: 4 }}>
                          <button
                            type="button"
                            className="btn"
                            style={{ padding: "3px 8px", fontSize: 11 }}
                            onClick={() => sendPromptToScraper(p.prompt, p.track, p.location)}
                          >
                            Scrape →
                          </button>
                          <button
                            type="button"
                            className="btn ghost"
                            style={{ padding: "3px 8px", fontSize: 11 }}
                            onClick={() =>
                              sendChatMessage(`Refine my saved prompt "${p.title}" (${p.location}) — suggest a fresh angle or new Ghana city.`)
                            }
                          >
                            Refine in chat
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </aside>

          {/* Main Gemini-Style Chat Canvas */}
          <section className="pchat-main" aria-label="Gemini-style lead prompt chat">
            <div className="pchat-header">
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 14.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {activeSession ? activeSession.title : "New Lead Prompt Chat"}
                </div>
                <div className="small muted">
                  Memory · {savedPrompts.length} saved prompt{savedPrompts.length === 1 ? "" : "s"}
                </div>
              </div>
              <button
                type="button"
                className="btn ghost"
                style={{ padding: "6px 12px", fontSize: 12, flexShrink: 0 }}
                onClick={handleNewChat}
              >
                + New Chat
              </button>
            </div>

            <div className="pchat-messages" ref={chatScrollRef}>
              {!activeSession || activeSession.messages.length === 0 ? (
                <div className="pchat-hero">
                  <div style={{ fontSize: 26, fontWeight: 900, letterSpacing: "-0.03em", lineHeight: 1.2 }}>
                    ✦ What Ghana leads should we hunt today?
                  </div>
                  <p className="muted" style={{ marginTop: 8 }}>
                    Ask naturally — e.g. <em>&quot;Give me a prompt for Kumasi hotels&quot;</em>, <em>&quot;Refine my old Accra prompt for Tema manufacturers&quot;</em>, or <em>&quot;Show my previous saved prompts&quot;</em>. Every prompt card can be sent straight to the Lead Scraper.
                  </p>

                  <div className="pchat-starters">
                    {STARTER_CHIPS.map((chip) => (
                      <button
                        key={chip.label}
                        type="button"
                        className="pchat-starter-card"
                        onClick={() => sendChatMessage(chip.text)}
                      >
                        <div style={{ fontWeight: 700, fontSize: 13.5 }}>{chip.label}</div>
                        <div className="small muted" style={{ marginTop: 3 }}>
                          {chip.sub}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <>
                  {activeSession.messages.map((msg, mIdx) => {
                    const isLatest = mIdx === activeSession.messages.length - 1;
                    if (msg.role === "user") {
                      return (
                        <div className="pchat-user-row" key={msg.id}>
                          <div className="pchat-bubble-user">{msg.text}</div>
                        </div>
                      );
                    }
                    return (
                      <div className="pchat-ai-row" key={msg.id}>
                        <span className="pchat-ai-avatar" aria-hidden="true">
                          ✦
                        </span>
                        <div className="pchat-ai-body">
                          <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.55 }}>{renderInlineBold(msg.text)}</div>

                          {msg.prompts && msg.prompts.length > 0 && (
                            <div className="grid" style={{ gap: 10 }}>
                              {msg.prompts.map((p, idx) => {
                                const cardKey = `${msg.id}-p-${idx}`;
                                const alreadySaved = savedPromptTitles.has(p.title.toLowerCase());
                                const isExpanded = Boolean(expandedPromptKeys[cardKey]);
                                const isCopied = copiedPromptKey === cardKey;
                                return (
                                  <article key={cardKey} className="pchat-card">
                                    <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
                                      <div style={{ minWidth: 0 }}>
                                        <div style={{ fontWeight: 700, fontSize: 14 }}>{p.title}</div>
                                        <div className="small muted">
                                          {shortTrackLabel(p.track)} · {p.location}
                                        </div>
                                      </div>
                                      <span className="pill">{p.niche || shortTrackLabel(p.track)}</span>
                                    </div>

                                    {p.outreach_angle && (
                                      <div className="small" style={{ color: "var(--ink-soft)", lineHeight: 1.5 }}>
                                        {p.outreach_angle}
                                      </div>
                                    )}

                                    <div className="row" style={{ gap: 8, marginTop: 2 }}>
                                      <button
                                        type="button"
                                        className="btn"
                                        style={{ padding: "6px 13px", fontSize: 12.5 }}
                                        disabled={scrapePending}
                                        onClick={() => sendPromptToScraper(p.prompt, p.track, p.location)}
                                      >
                                        {scrapePending ? "Finding Leads…" : "Find Leads →"}
                                      </button>
                                      <button
                                        type="button"
                                        className="btn ghost"
                                        style={{ padding: "6px 12px", fontSize: 12.5 }}
                                        disabled={savePending || alreadySaved}
                                        onClick={() => handleSavePrompt(p)}
                                      >
                                        {alreadySaved ? "Saved ✓" : "Save"}
                                      </button>
                                      <button
                                        type="button"
                                        className="btn ghost"
                                        style={{ padding: "6px 12px", fontSize: 12.5 }}
                                        aria-expanded={isExpanded}
                                        onClick={() =>
                                          setExpandedPromptKeys((prev) => ({
                                            ...prev,
                                            [cardKey]: !prev[cardKey],
                                          }))
                                        }
                                      >
                                        {isExpanded ? "Hide details ▴" : "Details ▾"}
                                      </button>
                                    </div>

                                    {isExpanded && (
                                      <div className="pchat-card-details">
                                        <div className="small" style={{ whiteSpace: "pre-wrap", color: "var(--ink-soft)" }}>
                                          {p.prompt}
                                        </div>
                                        {p.search_queries.length > 0 && (
                                          <div className="row" style={{ gap: 5 }}>
                                            {p.search_queries.map((sq) => (
                                              <span key={sq} className="pill cold" style={{ fontSize: 11 }}>
                                                {sq}
                                              </span>
                                            ))}
                                          </div>
                                        )}
                                        <div>
                                          <button
                                            type="button"
                                            className="btn ghost"
                                            style={{ padding: "4px 10px", fontSize: 11.5 }}
                                            onClick={() => {
                                              navigator.clipboard.writeText(p.prompt).catch(() => {});
                                              setCopiedPromptKey(cardKey);
                                              setTimeout(() => setCopiedPromptKey((cur) => (cur === cardKey ? null : cur)), 1800);
                                            }}
                                          >
                                            {isCopied ? "Copied ✓" : "Copy prompt"}
                                          </button>
                                        </div>
                                      </div>
                                    )}
                                  </article>
                                );
                              })}
                            </div>
                          )}

                          {isLatest && msg.suggested_followups && msg.suggested_followups.length > 0 && (
                            <div className="row" style={{ gap: 6, marginTop: 2 }}>
                              {msg.suggested_followups.map((f) => (
                                <button
                                  key={f}
                                  type="button"
                                  className="pill"
                                  style={{ cursor: "pointer" }}
                                  disabled={chatPending}
                                  onClick={() => sendChatMessage(f)}
                                >
                                  {f}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {chatPending && (
                    <div className="pchat-ai-row" aria-live="polite">
                      <span className="pchat-ai-avatar" aria-hidden="true">
                        ✦
                      </span>
                      <div className="small muted" style={{ paddingTop: 6 }}>
                        Thinking &amp; crafting tailored Ghana lead prompts…
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Bottom Gemini-Style Pill Composer */}
            <form
              className="pchat-composer-wrap"
              onSubmit={(e) => {
                e.preventDefault();
                sendChatMessage();
              }}
            >
              <div className="pchat-composer">
                <textarea
                  ref={chatInputRef}
                  rows={1}
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      sendChatMessage();
                    }
                  }}
                  placeholder="Ask for a lead prompt, refine an old one (e.g. 'shift last prompt to Kumasi'), or ask to recall saved prompts…"
                  aria-label="Prompt chat message"
                />
                <button
                  type="submit"
                  className="pchat-send-btn"
                  disabled={chatPending || !chatInput.trim()}
                  aria-label="Send message"
                  title="Send (Enter)"
                >
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="12" y1="19" x2="12" y2="5" />
                    <polyline points="5 12 12 5 19 12" />
                  </svg>
                </button>
              </div>
              <div className="row" style={{ justifyContent: "space-between", marginTop: 6, padding: "0 4px" }}>
                <span className="muted" style={{ fontSize: 11.5 }}>
                  Press Enter to send · Shift+Enter for new line
                </span>
                <span className="muted" style={{ fontSize: 11.5 }}>
                  Grounded in verified Honey Palace prices &amp; Ghana FDA/GSA/Halal facts
                </span>
              </div>
            </form>
          </section>
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 2: PROMPT-DRIVEN LEAD SCRAPER & RESULTS                           */}
      {/* ===================================================================== */}
      {tab === "scraper" && (
        <div className="grid">
          <form className="card" onSubmit={handleRunDiscovery}>
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
              <h2 style={{ margin: 0 }}>Enter Discovery Prompt &amp; Scrape Leads</h2>
              <button
                type="button"
                className="btn ghost"
                style={{ padding: "5px 11px", fontSize: 12 }}
                onClick={() => setTab("chat")}
              >
                ← Craft prompt in Chat Studio
              </button>
            </div>

            <label htmlFor="scrape-prompt">Lead Discovery Prompt</label>
            <textarea
              id="scrape-prompt"
              value={scrapePrompt}
              onChange={(e) => setScrapePrompt(e.target.value)}
              placeholder="e.g. Find 15 boutique hotels, lodges, and artisan bakeries in Osu and East Legon, Accra that serve breakfast buffets and could buy 25L raw honey jerrycans. Extract business name, phone/WhatsApp (+233), email, website, and area."
              style={{ minHeight: 110 }}
              required
            />

            <div className="grid g4" style={{ marginTop: 10 }}>
              <div>
                <label htmlFor="scrape-track">Target Track</label>
                <select
                  id="scrape-track"
                  value={scrapeTrack}
                  onChange={(e) => setScrapeTrack(e.target.value as Track)}
                >
                  <option value="horeca">HoReCa (Hotels, Cafés, Bakeries)</option>
                  <option value="manufacturer">Manufacturer / Food Processor</option>
                  <option value="b2c">B2C / Corporate Gifting &amp; Marts</option>
                  <option value="csr_beekeeping">CSR / Beekeeping Training</option>
                  <option value="unknown">Auto-detect from prompt</option>
                </select>
              </div>
              <div>
                <label htmlFor="scrape-loc">Location / Region</label>
                <input
                  id="scrape-loc"
                  value={scrapeLocation}
                  onChange={(e) => setScrapeLocation(e.target.value)}
                  placeholder="e.g. Accra, Kumasi, Tema"
                />
              </div>
              <div>
                <label htmlFor="scrape-max">Max Leads</label>
                <select
                  id="scrape-max"
                  value={maxResults}
                  onChange={(e) => setMaxResults(Number(e.target.value))}
                >
                  <option value={5}>Up to 5 leads</option>
                  <option value={10}>Up to 10 leads</option>
                  <option value={15}>Up to 15 leads</option>
                  <option value={25}>Up to 25 leads</option>
                </select>
              </div>
              <div style={{ display: "flex", alignItems: "flex-end" }}>
                <label
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 8,
                    margin: "0 0 10px",
                    textTransform: "none",
                    letterSpacing: 0,
                    fontSize: 12.5,
                    color: "var(--ink)",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={scrapeDiscoveredUrls}
                    onChange={(e) => setScrapeDiscoveredUrls(e.target.checked)}
                    style={{ width: 16, height: 16 }}
                  />
                  Enrich websites for phone/email
                </label>
              </div>
            </div>

            <label htmlFor="scrape-urls">
              Optional: Public Business / Directory URLs to Scrape Directly (one per line, up to 8)
            </label>
            <textarea
              id="scrape-urls"
              value={urlsText}
              onChange={(e) => setUrlsText(e.target.value)}
              placeholder={"https://example-hotel-accra.com/contact\nhttps://example-bakery-ghana.com"}
              style={{ minHeight: 68, fontFamily: "ui-monospace, SFMono-Regular, monospace", fontSize: 12.5 }}
            />

            <div className="row" style={{ justifyContent: "space-between", marginTop: 14 }}>
              <span className="small muted">
                Scrapes public business contact pages only (SSRF-safe, skips CAPTCHA/login gates, Act 843 compliant).
              </span>
              <button type="submit" className="btn" disabled={scrapePending || !scrapePrompt.trim()}>
                {scrapePending ? "Searching & Scraping Leads…" : "✦ Scrape & Discover Leads"}
              </button>
            </div>
          </form>

          {/* Saved quick-launch prompts bar */}
          {savedPrompts.length > 0 && (
            <div className="row" style={{ gap: 6 }}>
              <span className="small muted" style={{ fontWeight: 700 }}>Remembered prompts:</span>
              {savedPrompts.slice(0, 6).map((sp) => (
                <button
                  key={sp.id}
                  type="button"
                  className="pill"
                  style={{ cursor: "pointer" }}
                  onClick={() => sendPromptToScraper(sp.prompt, sp.track, sp.location)}
                >
                  {sp.title}
                </button>
              ))}
            </div>
          )}

          {/* Results area */}
          <div className="card">
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 10 }}>
              <div>
                <h2 style={{ margin: 0 }}>Discovered Leads ({results.length})</h2>
                {activeNotice && (
                  <p className="small muted" style={{ margin: "4px 0 0" }}>
                    {activeNotice}
                  </p>
                )}
              </div>
              {activeMode && (
                <span className={`pill ${activeMode === "demo_simulated" ? "warm" : "hot"}`}>
                  {MODE_LABELS[activeMode]}
                </span>
              )}
            </div>

            {results.length > 0 && (
              <>
                <div className="grid g4" style={{ marginBottom: 14 }}>
                  <div className="card-white">
                    <div className="stat-kicker">Leads Found</div>
                    <div style={{ fontSize: 22, fontWeight: 900, marginTop: 4 }}>{results.length}</div>
                    <div className="small muted">{newCount} new · {results.length - newCount} in CRM</div>
                  </div>
                  <div className="card-white">
                    <div className="stat-kicker">Ghana Phones</div>
                    <div style={{ fontSize: 22, fontWeight: 900, marginTop: 4 }}>{phoneCount}</div>
                    <div className="small muted">Normalised to 233XXXXXXXXX</div>
                  </div>
                  <div className="card-white">
                    <div className="stat-kicker">Public Emails</div>
                    <div style={{ fontSize: 22, fontWeight: 900, marginTop: 4 }}>{emailCount}</div>
                    <div className="small muted">Ready for 1:1 B2B outreach</div>
                  </div>
                  <div className="card-white">
                    <div className="stat-kicker">Pages Scraped</div>
                    <div style={{ fontSize: 22, fontWeight: 900, marginTop: 4 }}>{urlsScraped}</div>
                    <div className="small muted">{blockedUrls.length} skipped/blocked</div>
                  </div>
                </div>

                {/* Filter pills + Import bar */}
                <div className="bulk-bar" role="region" aria-label="Import discovered leads">
                  <div className="row" style={{ gap: 6, flex: 1 }}>
                    {(
                      [
                        ["all", `All (${results.length})`],
                        ["new", `New (${newCount})`],
                        ["phone", `Has Phone (${phoneCount})`],
                        ["email", `Has Email (${emailCount})`],
                        ["hot", `Hot 75+`],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        className={`pill${resultFilter === key ? " hot" : ""}`}
                        style={{ cursor: "pointer" }}
                        onClick={() => setResultFilter(key)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="row" style={{ gap: 8 }}>
                    <button type="button" className="btn ghost" onClick={selectAllVisibleNew}>
                      Select visible ({filteredResults.filter((l) => !importedIds.has(l.id)).length})
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={importPending || selectedIds.length === 0}
                      onClick={handleImportSelected}
                    >
                      {importPending ? "Importing…" : `Import Selected to CRM (${selectedIds.length})`}
                    </button>
                  </div>
                </div>

                {/* Desktop ultra-clean single-line table */}
                <div className="tablewrap desktop-only">
                  <table>
                    <thead>
                      <tr>
                        <th style={{ width: 38 }}>
                          <input
                            id="discover-select-all"
                            name="discover_select_all"
                            type="checkbox"
                            aria-label="Select all visible discovered leads"
                            checked={
                              filteredResults.length > 0 &&
                              filteredResults.every((l) => selectedIds.includes(l.id) || importedIds.has(l.id))
                            }
                            onChange={(e) => {
                              if (e.target.checked) selectAllVisibleNew();
                              else setSelectedIds([]);
                            }}
                            style={{ width: 16, height: 16 }}
                          />
                        </th>
                        <th>Business</th>
                        <th>Phone / Email</th>
                        <th>Track</th>
                        <th>Location</th>
                        <th>Fit</th>
                        <th style={{ textAlign: "right" }}>Value</th>
                        <th>Source</th>
                      </tr>
                    </thead>
                    <tbody>
                      {resultsPager.pageItems.map((l) => {
                        const isImported = importedIds.has(l.id);
                        const contactHint = [l.name, l.role_or_title, l.fit_reason || l.interest].filter(Boolean).join(" · ");
                        return (
                          <tr key={l.id} style={isImported ? { opacity: 0.65 } : undefined}>
                            <td>
                              <input
                                id={`discover-select-${l.id}`}
                                name={`discover_select_${l.id}`}
                                type="checkbox"
                                aria-label={`Select ${l.company}`}
                                disabled={isImported}
                                checked={selectedIds.includes(l.id)}
                                onChange={() => toggleSelect(l.id)}
                                style={{ width: 16, height: 16 }}
                              />
                            </td>
                            <td title={contactHint || l.company}>
                              <span style={{ fontWeight: 700 }}>{l.company}</span>
                              {isImported && <span className="pill won" style={{ marginLeft: 6, fontSize: 10 }}>IMPORTED</span>}
                              {!isImported && l.in_crm && <span className="pill warm" style={{ marginLeft: 6, fontSize: 10 }}>CRM</span>}
                            </td>
                            <td className="small mono" title={l.email || undefined}>{l.phone || l.email || "—"}</td>
                            <td className="small">{shortTrackLabel(l.track)}</td>
                            <td className="small muted">{l.location || "Ghana"}</td>
                            <td>
                              <span className={`pill ${l.temperature}`}>{l.score}</span>
                            </td>
                            <td className="small mono cell-num">{ghs(l.est_value_ghs)}</td>
                            <td className="small cell-actions">
                              {l.source_url || l.website ? (
                                <a
                                  href={l.source_url || l.website || "#"}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="mono"
                                  style={{ fontSize: 11.5 }}
                                >
                                  Source ↗
                                </a>
                              ) : (
                                <span className="pill cold">
                                  {l.confidence === "verified_scrape" ? "scraped" : l.confidence === "web_grounded" ? "web" : "sample"}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <TablePager
                    page={resultsPager.page}
                    totalPages={resultsPager.totalPages}
                    totalItems={filteredResults.length}
                    startIndex={resultsPager.startIndex}
                    endIndex={resultsPager.endIndex}
                    onPageChange={resultsPager.setPage}
                  />
                </div>

                {/* Mobile 375px cards */}
                <div className="mobile-only grid" style={{ gap: 10 }}>
                  {filteredResults.map((l) => {
                    const isImported = importedIds.has(l.id);
                    return (
                      <article key={l.id} className="card-white">
                        <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
                          <div style={{ display: "flex", gap: 10, minWidth: 0 }}>
                            <input
                              type="checkbox"
                              aria-label={`Select ${l.company}`}
                              disabled={isImported}
                              checked={selectedIds.includes(l.id)}
                              onChange={() => toggleSelect(l.id)}
                              style={{ width: 20, height: 20, marginTop: 2, flexShrink: 0 }}
                            />
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 700, fontSize: 15 }}>{l.company}</div>
                              {l.name && (
                                <div className="small muted">
                                  {l.name}
                                  {l.role_or_title ? ` · ${l.role_or_title}` : ""}
                                </div>
                              )}
                              {l.phone && <div className="small mono">{l.phone}</div>}
                              {l.email && (
                                <div className="small muted" style={{ overflowWrap: "anywhere" }}>
                                  {l.email}
                                </div>
                              )}
                            </div>
                          </div>
                          <span className={`pill ${l.temperature}`}>{l.score}</span>
                        </div>
                        <div className="row" style={{ marginTop: 8, gap: 6 }}>
                          <span className="pill">{l.track}</span>
                          <span className="pill cold">{ghs(l.est_value_ghs)}</span>
                          {isImported && <span className="pill won">IMPORTED</span>}
                          {!isImported && l.in_crm && <span className="pill warm">IN CRM</span>}
                        </div>
                        {l.fit_reason && <p className="small muted" style={{ margin: "8px 0 0" }}>{l.fit_reason}</p>}
                      </article>
                    );
                  })}
                </div>

                <p className="small muted" style={{ marginTop: 12, marginBottom: 0 }}>
                  Act 843 compliance: Imported contacts are saved with <strong>consent: unknown</strong> and tagged{" "}
                  <span className="mono">ai-discovered</span> so staff can send 1:1 B2B outreach while blocking bulk promotional campaigns until confirmed.
                </p>

                {groundingSources.length > 0 && (
                  <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--line)" }}>
                    <h3>Web Grounding Sources ({groundingSources.length})</h3>
                    <div className="row" style={{ gap: 6 }}>
                      {groundingSources.map((s) => (
                        <a
                          key={s.url}
                          href={s.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="pill"
                          style={{ fontSize: 11.5 }}
                        >
                          {s.title} ↗
                        </a>
                      ))}
                    </div>
                  </div>
                )}

                {blockedUrls.length > 0 && (
                  <div style={{ marginTop: 12 }}>
                    <h3>Skipped / Access-Restricted URLs ({blockedUrls.length})</h3>
                    <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
                      {blockedUrls.map((b, i) => (
                        <li key={i}>{b}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}

            {results.length === 0 && (
              <EmptyState
                title="No scraped leads yet"
                description="Enter a natural-language prompt above (or craft one in the Gemini-style Prompt Chat Studio) and click 'Scrape & Discover Leads' to populate prospects here."
                actionLabel="Open Prompt Chat Studio"
                onAction={() => setTab("chat")}
              />
            )}
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 3: SCRAPE & DISCOVERY HISTORY                                     */}
      {/* ===================================================================== */}
      {tab === "history" && (
        <div className="card">
          <h2>Recent AI Scrape &amp; Discovery Runs</h2>
          {runs.length === 0 ? (
            <EmptyState
              title="No scrape runs yet"
              description="Run your first prompt in the Lead Scraper tab to see saved discovery history here."
              actionLabel="Go to Lead Scraper"
              onAction={() => setTab("scraper")}
            />
          ) : (
            <div className="grid" style={{ gap: 10 }}>
              {runs.map((r) => (
                <article key={r.id} className="card-white">
                  <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="row" style={{ gap: 6, marginBottom: 4 }}>
                        <span className="pill">{trackLabel(r.track)}</span>
                        <span className="pill cold">{MODE_LABELS[r.mode] || r.mode}</span>
                        <span className="small muted">{when(r.created_at)} · {r.actor_email}</span>
                      </div>
                      <div className="small" style={{ fontWeight: 600 }}>{r.prompt}</div>
                      <div className="small muted" style={{ marginTop: 4 }}>
                        Location: {r.location} · Found <strong>{r.leads_found}</strong> · Imported <strong>{r.leads_imported}</strong> · Scraped {r.urls_scraped} URL(s)
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn ghost"
                      onClick={() => loadRunFromHistory(r)}
                    >
                      Load Results →
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}
