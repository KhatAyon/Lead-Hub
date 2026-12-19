"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import CommandPalette from "./CommandPalette";

type NavIconName =
  | "dashboard"
  | "pipeline"
  | "leads"
  | "inbox"
  | "ai"
  | "approvals"
  | "outreach"
  | "content"
  | "pages"
  | "workflows"
  | "meetings"
  | "reports"
  | "settings";

type HubTab = {
  href: string;
  label: string;
  adminOnly?: boolean;
};

type NavItem = {
  href: string;
  label: string;
  icon: NavIconName;
  adminOnly?: boolean;
  matchExact?: string[];
  matchPrefixes?: string[];
  tabs?: HubTab[];
};

const NAV_ITEMS: NavItem[] = [
  { href: "/", label: "Dashboard", icon: "dashboard" },
  { href: "/pipeline", label: "Pipeline", icon: "pipeline" },
  {
    href: "/leads",
    label: "Leads",
    icon: "leads",
    matchExact: ["/leads", "/my-leads", "/leads/new", "/import"],
    matchPrefixes: ["/leads/"],
    tabs: [
      { href: "/leads", label: "All Leads" },
      { href: "/my-leads", label: "My Leads" },
      { href: "/leads/new", label: "Add Lead" },
      { href: "/import", label: "Import CSV", adminOnly: true },
    ],
  },
  { href: "/inbox", label: "Inbox", icon: "inbox" },
  {
    href: "/discover",
    label: "AI Studio",
    icon: "ai",
    matchExact: ["/discover", "/bots", "/knowledge"],
    tabs: [
      { href: "/discover", label: "AI Lead Engine" },
      { href: "/bots", label: "AI Agent Team", adminOnly: true },
      { href: "/knowledge", label: "Knowledge Base" },
    ],
  },
  { href: "/approvals", label: "Approvals", icon: "approvals" },
  {
    href: "/outreach",
    label: "Outreach",
    icon: "outreach",
    matchExact: ["/outreach", "/sequences", "/campaigns"],
    tabs: [
      { href: "/outreach", label: "Engine & Replies" },
      { href: "/sequences", label: "Nurture Sequences", adminOnly: true },
      { href: "/campaigns", label: "Email Campaigns" },
    ],
  },
  { href: "/content", label: "Content", icon: "content" },
  {
    href: "/pages",
    label: "Pages & Capture",
    icon: "pages",
    matchExact: ["/pages", "/embed"],
    tabs: [
      { href: "/pages", label: "Landing Pages & SEO" },
      { href: "/embed", label: "Forms, HoneyBot & QR", adminOnly: true },
    ],
  },
  { href: "/workflows", label: "Workflows", icon: "workflows" },
  { href: "/meetings", label: "Meetings & Pay", icon: "meetings" },
  {
    href: "/reports",
    label: "Reports",
    icon: "reports",
    matchExact: ["/reports", "/analytics"],
    tabs: [
      { href: "/reports", label: "Weekly & Monthly Reports" },
      { href: "/analytics", label: "Attribution & Funnels", adminOnly: true },
    ],
  },
  {
    href: "/settings",
    label: "Settings",
    icon: "settings",
    adminOnly: true,
    matchExact: ["/settings", "/audit"],
    tabs: [
      { href: "/settings", label: "Workspaces & API Vault", adminOnly: true },
      { href: "/audit", label: "Audit Log", adminOnly: true },
    ],
  },
];

function HexLogo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinejoin="round" aria-hidden="true">
      <polygon points="12 2 21 7 21 17 12 22 3 17 3 7 12 2" />
      <polygon points="12 7.5 16.5 10 16.5 14 12 16.5 7.5 14 7.5 10 12 7.5" fill="currentColor" stroke="none" />
    </svg>
  );
}

function BellIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </svg>
  );
}

function NavIcon({ name, size = 17 }: { name: NavIconName; size?: number }) {
  const props = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };

  switch (name) {
    case "dashboard":
      return (
        <svg {...props}>
          <rect x="3" y="3" width="7" height="9" rx="1.5" />
          <rect x="14" y="3" width="7" height="5" rx="1.5" />
          <rect x="14" y="12" width="7" height="9" rx="1.5" />
          <rect x="3" y="16" width="7" height="5" rx="1.5" />
        </svg>
      );
    case "pipeline":
      return (
        <svg {...props}>
          <rect x="3" y="4" width="5" height="16" rx="1.2" />
          <rect x="10" y="4" width="5" height="11" rx="1.2" />
          <rect x="17" y="4" width="4" height="14" rx="1.2" />
        </svg>
      );
    case "leads":
      return (
        <svg {...props}>
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      );
    case "inbox":
      return (
        <svg {...props}>
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
      );
    case "ai":
      return (
        <svg {...props}>
          <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />
          <path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z" />
        </svg>
      );
    case "approvals":
      return (
        <svg {...props}>
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
          <path d="m9 12 2 2 4-4" />
        </svg>
      );
    case "outreach":
      return (
        <svg {...props}>
          <line x1="22" y1="2" x2="11" y2="13" />
          <polygon points="22 2 15 22 11 13 2 9 22 2" />
        </svg>
      );
    case "content":
      return (
        <svg {...props}>
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
        </svg>
      );
    case "pages":
      return (
        <svg {...props}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <line x1="3" y1="9" x2="21" y2="9" />
          <line x1="9" y1="9" x2="9" y2="20" />
        </svg>
      );
    case "workflows":
      return (
        <svg {...props}>
          <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
        </svg>
      );
    case "meetings":
      return (
        <svg {...props}>
          <rect x="3" y="4" width="18" height="18" rx="2" />
          <line x1="16" y1="2" x2="16" y2="6" />
          <line x1="8" y1="2" x2="8" y2="6" />
          <line x1="3" y1="10" x2="21" y2="10" />
        </svg>
      );
    case "reports":
      return (
        <svg {...props}>
          <line x1="18" y1="20" x2="18" y2="10" />
          <line x1="12" y1="20" x2="12" y2="4" />
          <line x1="6" y1="20" x2="6" y2="14" />
        </svg>
      );
    case "settings":
      return (
        <svg {...props}>
          <line x1="4" y1="21" x2="4" y2="14" />
          <line x1="4" y1="10" x2="4" y2="3" />
          <line x1="12" y1="21" x2="12" y2="12" />
          <line x1="12" y1="8" x2="12" y2="3" />
          <line x1="20" y1="21" x2="20" y2="16" />
          <line x1="20" y1="12" x2="20" y2="3" />
          <line x1="1" y1="14" x2="7" y2="14" />
          <line x1="9" y1="8" x2="15" y2="8" />
          <line x1="17" y1="16" x2="23" y2="16" />
        </svg>
      );
  }
}

export default function AppShell({
  email,
  role,
  unreadNotifications = 0,
  pendingApprovals = 0,
  signOutAction,
  children,
}: {
  email: string;
  role: string;
  unreadNotifications?: number;
  pendingApprovals?: number;
  signOutAction: () => Promise<void>;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const [ready, setReady] = useState(false);
  const [query, setQuery] = useState("");
  const [cmdOpen, setCmdOpen] = useState(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem("hp_sidebar_collapsed");
      if (saved === "true") setCollapsed(true);
    } catch {
      // ignore storage errors
    } finally {
      setReady(true);
    }
  }, []);

  const toggleCollapse = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("hp_sidebar_collapsed", String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const isItemActive = (item: NavItem) => {
    if (item.href === "/") return pathname === "/";
    if (item.matchExact?.includes(pathname)) return true;
    if (item.matchPrefixes?.some((prefix) => pathname.startsWith(prefix))) return true;
    return pathname === item.href || pathname.startsWith(`${item.href}/`);
  };

  const allItems = NAV_ITEMS.filter((item) => !item.adminOnly || role === "admin");

  // Resolve synchronized sub-tabs for multi-tab hubs (hidden on individual /leads/[id] detail pages)
  const isLeadDetail = pathname.startsWith("/leads/") && pathname !== "/leads/new";
  const activeHubItem = !isLeadDetail ? allItems.find((item) => item.tabs && isItemActive(item)) : undefined;
  const visibleHubTabs = activeHubItem?.tabs?.filter((t) => !t.adminOnly || role === "admin") || [];

  const initial = (email || "HP").slice(0, 1).toUpperCase();

  const onSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    router.push(q ? `/leads?q=${encodeURIComponent(q)}` : "/leads");
  };

  return (
    <div className="shell">
      {/* Desktop Floating Black Sidebar (JICM Coms style) */}
      <aside
        className={`side${collapsed ? " collapsed" : ""}${ready ? " side-ready" : ""}`}
        aria-label="Primary navigation"
      >
        <div className="side-top">
          <div className="side-brand-row">
            {collapsed ? (
              <button type="button" onClick={toggleCollapse} className="brand-emblem" title="Expand sidebar" aria-label="Expand sidebar">
                <HexLogo size={22} />
              </button>
            ) : (
              <>
                <Link href="/" className="brand-link">
                  <span className="brand-emblem">
                    <HexLogo size={20} />
                  </span>
                  <span>
                    <span className="brand-title">Honey Palace</span>
                    <span className="brand-sub">Leads Engine</span>
                  </span>
                </Link>
                <button type="button" onClick={toggleCollapse} className="side-icon-btn" title="Collapse sidebar" aria-label="Collapse sidebar">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="15 18 9 12 15 6" />
                  </svg>
                </button>
              </>
            )}
          </div>

          <nav className="side-nav">
            {allItems.map((item) => {
              const active = isItemActive(item);
              const badge = item.href === "/approvals" && pendingApprovals > 0 ? pendingApprovals : 0;
              return (
                <div className="side-nav-item" key={item.href}>
                  <Link
                    href={item.href}
                    className={`side-link${active ? " active" : ""}`}
                    aria-label={collapsed ? `${item.label}${badge > 0 ? ` (${badge})` : ""}` : undefined}
                    aria-current={active ? "page" : undefined}
                  >
                    <NavIcon name={item.icon} size={18} />
                    {!collapsed && (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <span>{item.label}</span>
                        {badge > 0 && (
                          <span
                            style={{
                              fontSize: 10.5,
                              fontWeight: 700,
                              padding: "1px 6px",
                              borderRadius: 999,
                              background: active ? "#000000" : "#ffffff",
                              color: active ? "#ffffff" : "#000000",
                            }}
                          >
                            {badge}
                          </span>
                        )}
                      </span>
                    )}
                  </Link>
                  {active && <span className="side-notch" aria-hidden="true" />}
                  {collapsed && (
                    <span className="side-tooltip">
                      {item.label}
                      {badge > 0 ? ` (${badge})` : ""}
                    </span>
                  )}
                </div>
              );
            })}
          </nav>
        </div>

        <div className="side-footer">
          {collapsed && (
            <button type="button" onClick={toggleCollapse} className="side-icon-btn" title="Expand sidebar" aria-label="Expand sidebar">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </button>
          )}
          <form action={signOutAction} style={{ width: "100%" }}>
            <button type="submit" className="side-signout" title="Sign out" aria-label="Sign out">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <polyline points="16 17 21 12 16 7" />
                <line x1="21" y1="12" x2="9" y2="12" />
              </svg>
              {!collapsed && <span>Sign out</span>}
            </button>
          </form>
        </div>
      </aside>

      {/* Main Column */}
      <div className="content-wrap">
        {/* Mobile Header */}
        <header className="mobile-header">
          <Link href="/" className="mobile-brand">
            <span className="mobile-brand-mark">
              <HexLogo size={16} />
            </span>
            <span>HONEY PALACE</span>
          </Link>
          <div className="mobile-actions">
            <button
              type="button"
              className="btn ghost"
              style={{ padding: "5px 10px", fontSize: 12 }}
              aria-label="Quick search"
              onClick={() => setCmdOpen(true)}
            >
              Search
            </button>
            <Link href="/notifications" className="topbar-bell" aria-label="Notifications" title="Notifications">
              <BellIcon size={15} />
              {unreadNotifications > 0 && <span className="topbar-bell-count">{unreadNotifications}</span>}
            </Link>
            <span className="role-chip">
              <span className="role-dot" />
              {role}
            </span>
            <form action={signOutAction}>
              <button type="submit" className="btn ghost" style={{ padding: "5px 10px", fontSize: 12 }}>
                Sign out
              </button>
            </form>
          </div>
        </header>

        <main className="main">
          {/* Desktop Top Search & Account Bar */}
          <div className="topbar">
            <form className="search-bar" onSubmit={onSearch}>
              <Link href="/leads/new" className="search-plus" title="Add new lead" aria-label="Add new lead">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </Link>
              <input
                id="topbar-lead-search"
                name="q"
                type="search"
                autoComplete="off"
                data-lpignore="true"
                suppressHydrationWarning
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search leads, company, phone..."
                aria-label="Search leads"
              />
              <button type="submit" className="search-go" title="Search" aria-label="Search">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M5 12h14" />
                  <path d="m12 5 7 7-7 7" />
                </svg>
              </button>
            </form>

            <div className="topbar-right">
              <Link
                href="/notifications"
                className="topbar-bell"
                aria-label="Notifications"
                title={unreadNotifications > 0 ? `${unreadNotifications} unread notifications` : "Notifications"}
              >
                <BellIcon size={16} />
                {unreadNotifications > 0 && <span className="topbar-bell-count">{unreadNotifications}</span>}
              </Link>
              <button
                type="button"
                className="btn ghost"
                style={{ padding: "6px 10px", fontSize: 12 }}
                onClick={() => setCmdOpen(true)}
                title="Open command palette (Cmd+K)"
              >
                <span className="mono">⌘K</span>
              </button>
              <span className="role-chip" title={email}>
                <span className="role-dot" />
                <span style={{ textTransform: "uppercase", letterSpacing: "0.05em", fontSize: 10.5 }}>{role}</span>
                <span className="muted" style={{ fontWeight: 500 }}>· {email}</span>
              </span>
              <span className="avatar-badge" title={email}>
                {initial}
              </span>
            </div>
          </div>

          {/* Synchronized Multi-Tab Hub Bar */}
          {visibleHubTabs.length > 1 && (
            <nav className="hub-tabs" aria-label={`${activeHubItem?.label || "Section"} tabs`}>
              {visibleHubTabs.map((tab) => {
                const tabActive = pathname === tab.href;
                return (
                  <Link
                    key={tab.href}
                    href={tab.href}
                    className={`hub-tab${tabActive ? " active" : ""}`}
                    aria-current={tabActive ? "page" : undefined}
                  >
                    {tab.label}
                  </Link>
                );
              })}
            </nav>
          )}

          {children}
        </main>
      </div>

      {/* Mobile Floating Bottom Nav */}
      <nav className="mobile-bottom-nav" aria-label="Mobile navigation">
        <Link href="/pipeline" className={`mnav-item${pathname === "/pipeline" ? " active" : ""}`}>
          <NavIcon name="pipeline" size={16} />
          <span>Pipeline</span>
        </Link>
        <Link href="/leads" className={`mnav-item${pathname === "/leads" || pathname === "/my-leads" ? " active" : ""}`}>
          <NavIcon name="leads" size={16} />
          <span>Leads</span>
        </Link>
        <Link href="/" className="mnav-center">
          <span className="mnav-center-btn">
            <NavIcon name="dashboard" size={18} />
          </span>
          <span>Home</span>
        </Link>
        <Link href="/inbox" className={`mnav-item${pathname === "/inbox" ? " active" : ""}`}>
          <NavIcon name="inbox" size={16} />
          <span>Inbox</span>
        </Link>
        <button type="button" className="mnav-item mnav-menu-btn" onClick={() => setCmdOpen(true)}>
          <NavIcon name="settings" size={16} />
          <span>Menu</span>
        </button>
      </nav>
      <CommandPalette role={role} open={cmdOpen} onOpenChange={setCmdOpen} />
    </div>
  );
}
