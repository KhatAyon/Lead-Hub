"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import {
  generateTrendBriefAction,
  ingestSocialInboxAction,
  publishContentItemAction,
  runContentWriterNowAction,
} from "@/app/actions";
import { when } from "@/lib/format";
import type { ContentPlatform, SocialInboxPlatform } from "@/modules/content/service";

export type ContentCalendarItem = {
  id: string;
  created_at: string;
  type: string;
  platform: string;
  title: string | null;
  body: string;
  hashtags: string[];
  status: string;
  scheduled_at: string | null;
  published_at: string | null;
  published_external_id: string | null;
  draft_id: string | null;
  created_by: string;
};

export type SocialInboxRow = {
  id: string;
  platform: string;
  kind: string;
  author_name: string | null;
  author_handle: string | null;
  body: string;
  status: string;
  reply_draft_id: string | null;
  received_at: string;
};

const ALL_PLATFORMS: ContentPlatform[] = ["linkedin", "x", "instagram", "facebook", "newsletter", "blog"];

export default function ContentStudioClient({
  initialItems,
  initialInbox,
  canWrite,
}: {
  initialItems: ContentCalendarItem[];
  initialInbox: SocialInboxRow[];
  canWrite: boolean;
}) {
  const [tab, setTab] = useState<"calendar" | "inbox">("calendar");
  const [items, setItems] = useState<ContentCalendarItem[]>(initialItems);
  const [inbox, setInbox] = useState<SocialInboxRow[]>(initialInbox);
  const [title, setTitle] = useState("New Pure Raw Honey Harvest — Ghana FDA, GSA & Halal Certified");
  const [updateText, setUpdateText] = useState(
    "Freshly packed raw Ghanaian honey is ready in 250ml–5L retail jars and 25L food-grade jerrycans (GHS 1,500 / promo GHS 1,380) with same-day Accra delivery."
  );
  const [platforms, setPlatforms] = useState<ContentPlatform[]>(["linkedin", "x", "instagram", "newsletter"]);
  const [scheduledAt, setScheduledAt] = useState("");
  const [trendDigest, setTrendDigest] = useState<{ title: string; summary: string; angles: string[] } | null>(null);
  const [socPlatform, setSocPlatform] = useState<SocialInboxPlatform>("instagram");
  const [socAuthor, setSocAuthor] = useState("");
  const [socBody, setSocBody] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();

  const togglePlatform = (p: ContentPlatform) => {
    setPlatforms((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));
  };

  const handleGenerateContent = (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setMsg("");
    start(async () => {
      const res = await runContentWriterNowAction({
        title,
        updateText,
        platforms: platforms.length ? platforms : ["linkedin", "x"],
        scheduledAt: scheduledAt ? new Date(scheduledAt).toISOString() : null,
      });
      if (!res.ok) {
        setErr(res.notice);
        return;
      }
      setMsg(res.notice + " Reload or open Approvals to review.");
    });
  };

  const handlePublish = (id: string, dryRun: boolean) => {
    setErr("");
    setMsg("");
    start(async () => {
      const res = await publishContentItemAction(id, dryRun);
      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }
      if ("ok" in res && res.ok) {
        setItems((prev) =>
          prev.map((x) =>
            x.id === id
              ? { ...x, status: "published", published_at: new Date().toISOString(), published_external_id: res.externalId }
              : x
          )
        );
        setMsg(`${res.dryRun ? "[DRY RUN] " : ""}Published post cleanly (${res.externalId}).`);
      }
    });
  };

  const handleIngestSocial = (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setMsg("");
    start(async () => {
      const res = await ingestSocialInboxAction({
        platform: socPlatform,
        kind: "comment",
        authorName: socAuthor || "Instagram Follower",
        body: socBody,
      });
      if (res.ok) {
        setInbox((prev) => [
          {
            id: res.itemId,
            platform: socPlatform,
            kind: "comment",
            author_name: socAuthor || "Instagram Follower",
            author_handle: null,
            body: socBody,
            status: "draft_ready",
            reply_draft_id: res.draftId,
            received_at: new Date().toISOString(),
          },
          ...prev,
        ]);
        setSocAuthor("");
        setSocBody("");
        setMsg("Comment captured and KB-grounded reply draft queued in Approvals.");
      }
    });
  };

  const handleLoadTrends = () => {
    start(async () => {
      const brief = await generateTrendBriefAction();
      setTrendDigest(brief);
    });
  };

  return (
    <>
      <div className="greeting-banner">
        <div>
          <h1>Content Studio &amp; Social Calendar</h1>
          <p className="muted" style={{ margin: 0 }}>
            AI Content Writer &amp; repurposing across LinkedIn, X, Facebook, Instagram, Blog &amp; Newsletter. Publishing unapproved posts is blocked in code.
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className={`pill${tab === "calendar" ? " hot" : ""}`} style={{ cursor: "pointer" }} onClick={() => setTab("calendar")}>
            Calendar ({items.length})
          </button>
          <button type="button" className={`pill${tab === "inbox" ? " hot" : ""}`} style={{ cursor: "pointer" }} onClick={() => setTab("inbox")}>
            Social Inbox ({inbox.length})
          </button>
        </div>
      </div>

      {err && <div className="alert" role="alert">{err}</div>}
      {msg && (
        <div className="card-white" role="status" style={{ marginBottom: 14, borderColor: "#000000", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
          <span className="small" style={{ fontWeight: 600 }}>{msg}</span>
          <Link href="/approvals" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }}>Open Approval Queue →</Link>
        </div>
      )}

      {tab === "calendar" ? (
        <>
          <div className="grid g2" style={{ marginBottom: 16 }}>
            <form className="card" onSubmit={handleGenerateContent}>
              <h2>Content Writer &amp; Multi-Platform Repurposing</h2>
              <label htmlFor="cw-title">Headline / Update Title</label>
              <input id="cw-title" value={title} onChange={(e) => setTitle(e.target.value)} />
              <label htmlFor="cw-body">Verified Company Update</label>
              <textarea id="cw-body" value={updateText} onChange={(e) => setUpdateText(e.target.value)} style={{ minHeight: 82 }} />
              <div className="row" style={{ marginTop: 8, marginBottom: 8, flexWrap: "wrap" }}>
                {ALL_PLATFORMS.map((p) => (
                  <label key={p} className="row small" style={{ gap: 6, cursor: "pointer" }}>
                    <input type="checkbox" checked={platforms.includes(p)} onChange={() => togglePlatform(p)} />
                    <span>{p.toUpperCase()}</span>
                  </label>
                ))}
              </div>
              <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-end" }}>
                <div>
                  <label htmlFor="cw-sched">Optional Schedule Time</label>
                  <input id="cw-sched" type="datetime-local" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} />
                </div>
                {canWrite && (
                  <button type="submit" className="btn" disabled={pending}>
                    {pending ? "Drafting…" : "Repurpose to Approval Queue"}
                  </button>
                )}
              </div>
            </form>

            <div className="card">
              <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
                <h2 style={{ margin: 0 }}>Trend &amp; Competitor Monitor</h2>
                <button type="button" className="btn ghost" disabled={pending} onClick={handleLoadTrends}>
                  Refresh Brief
                </button>
              </div>
              {trendDigest ? (
                <div className="small">
                  <div style={{ fontWeight: 700, marginBottom: 6 }}>{trendDigest.title}</div>
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {trendDigest.angles.map((a, i) => <li key={i} style={{ marginBottom: 6 }}>{a}</li>)}
                  </ul>
                </div>
              ) : (
                <p className="small muted">Click Refresh Brief for verified Ghana retail/HoReCa honey positioning angles for this week&apos;s social &amp; blog calendar.</p>
              )}
            </div>
          </div>

          <div className="card">
            <h2>Editorial Content Calendar ({items.length})</h2>
            <div className="grid" style={{ gap: 10 }}>
              {items.map((item) => {
                const canPub = canWrite && (item.status === "approved" || item.status === "scheduled");
                return (
                  <article key={item.id} className="card-white">
                    <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                      <div className="row" style={{ gap: 8 }}>
                        <span className={`pill ${item.status === "published" ? "won" : item.status === "approved" || item.status === "scheduled" ? "hot" : item.status === "rejected" ? "lost" : "warm"}`}>
                          {item.status.toUpperCase()}
                        </span>
                        <span className="pill">{item.platform.toUpperCase()} · {item.type}</span>
                        <span className="small muted">{when(item.scheduled_at || item.created_at)}</span>
                      </div>
                      {canPub && (
                        <div className="row" style={{ gap: 6 }}>
                          <button type="button" className="btn" disabled={pending} onClick={() => handlePublish(item.id, false)}>Publish Approved</button>
                          <button type="button" className="btn ghost" disabled={pending} onClick={() => handlePublish(item.id, true)}>Dry Run</button>
                        </div>
                      )}
                    </div>
                    {item.title && <div style={{ fontWeight: 700, marginBottom: 4 }}>{item.title}</div>}
                    <div className="small" style={{ whiteSpace: "pre-wrap" }}>{item.body}</div>
                    {item.hashtags.length > 0 && (
                      <div className="small muted mono" style={{ marginTop: 6 }}>{item.hashtags.join(" ")}</div>
                    )}
                    {item.status === "draft" && (
                      <div className="small muted" style={{ marginTop: 6 }}>
                        Waiting for human approval in <Link href="/approvals" style={{ fontWeight: 700 }}>Approval Queue</Link> before publishing is unlocked.
                      </div>
                    )}
                  </article>
                );
              })}
              {items.length === 0 && <div className="small muted">No content items yet. Generate your first repurposed campaign above.</div>}
            </div>
          </div>
        </>
      ) : (
        <div className="grid g2">
          <form className="card" onSubmit={handleIngestSocial}>
            <h2>Capture Social Comment / DM / Mention</h2>
            <label htmlFor="soc-plat">Platform</label>
            <select id="soc-plat" value={socPlatform} onChange={(e) => setSocPlatform(e.target.value as SocialInboxPlatform)}>
              <option value="instagram">Instagram</option>
              <option value="linkedin">LinkedIn</option>
              <option value="x">X (Twitter)</option>
              <option value="facebook">Facebook</option>
            </select>
            <label htmlFor="soc-auth">Author Name / Handle</label>
            <input id="soc-auth" value={socAuthor} onChange={(e) => setSocAuthor(e.target.value)} placeholder="@accrafoodie" />
            <label htmlFor="soc-msg">Comment / DM Text</label>
            <textarea id="soc-msg" required value={socBody} onChange={(e) => setSocBody(e.target.value)} style={{ minHeight: 80 }} placeholder="How much is 1L raw honey and do you deliver to East Legon?" />
            <p style={{ marginBottom: 0 }}>
              {canWrite && (
                <button type="submit" className="btn" disabled={pending}>
                  Log &amp; Queue Draft Reply
                </button>
              )}
            </p>
          </form>

          <div className="card">
            <h2>Social Inbox ({inbox.length})</h2>
            <div className="grid" style={{ gap: 10 }}>
              {inbox.map((s) => (
                <div key={s.id} className="card-white">
                  <div className="row" style={{ justifyContent: "space-between", marginBottom: 4 }}>
                    <span className="pill">{s.platform.toUpperCase()} · {s.kind}</span>
                    <span className="pill warm">{s.status}</span>
                  </div>
                  <div className="small" style={{ fontWeight: 700 }}>{s.author_name || s.author_handle || "Follower"}</div>
                  <div className="small" style={{ marginTop: 4 }}>{s.body}</div>
                  {s.reply_draft_id && (
                    <div className="small muted" style={{ marginTop: 6 }}>
                      Suggested reply ready in <Link href="/approvals" style={{ fontWeight: 700 }}>Approval Queue</Link>
                    </div>
                  )}
                </div>
              ))}
              {inbox.length === 0 && <div className="small muted">No social comments/DMs yet.</div>}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
