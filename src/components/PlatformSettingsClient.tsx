"use client";

import { useState, useTransition } from "react";
import {
  createApiKeyAction,
  revokeApiKeyAction,
  upsertWorkspaceAction,
} from "@/app/actions";
import { when } from "@/lib/format";
import type { PublicApiKeySafeMeta, WorkspaceRecord } from "@/modules/platform/service";
import type { SupportedLocale } from "@/modules/i18n/multilingual";
import { TablePager, useTablePagination } from "./PaginatedTable";

const LOCALES: Array<{ code: SupportedLocale; label: string; sample: string }> = [
  { code: "en", label: "English (Ghana)", sample: "100% pure raw Ghanaian honey (Ghana FDA, GSA & Halal certified)." },
  { code: "tw", label: "Twi (Akan)", sample: "Ghana ɛwo pa a wɔmfraa hwee (Ghana FDA, GSA & Halal agyedi)." },
  { code: "pcm", label: "Ghanaian Pidgin", sample: "Original 100% pure raw Ghana honey (FDA, GSA & Halal certified)." },
  { code: "fr", label: "French (West Africa)", sample: "Miel brut du Ghana 100 % pur (certifié FDA Ghana, GSA et Halal)." },
];

export default function PlatformSettingsClient({
  initialWorkspaces,
  initialKeys,
}: {
  initialWorkspaces: WorkspaceRecord[];
  initialKeys: PublicApiKeySafeMeta[];
}) {
  const [workspaces, setWorkspaces] = useState<WorkspaceRecord[]>(initialWorkspaces);
  const [keys, setKeys] = useState<PublicApiKeySafeMeta[]>(initialKeys);
  const [wsSlug, setWsSlug] = useState("partner-franchise");
  const [wsName, setWsName] = useState("Kumasi Regional Hub");
  const [wsBrand, setWsBrand] = useState("The Honey Palace Kumasi");
  const [wsColor, setWsColor] = useState("#09090b");
  const [wsDomain, setWsDomain] = useState("kumasi.thehoneypalaceafrica.com");
  const [wsLocale, setWsLocale] = useState<SupportedLocale>("en");
  const [keyName, setKeyName] = useState("Inventory ERP Sync");
  const [keyScopes, setKeyScopes] = useState<string[]>(["leads:read", "leads:write", "reports:read"]);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();
  const keysPager = useTablePagination(keys, 10);

  const toggleScope = (s: string) => {
    setKeyScopes((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));
  };

  const handleSaveWorkspace = (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setMsg("");
    start(async () => {
      try {
        const res = await upsertWorkspaceAction({
          slug: wsSlug,
          name: wsName,
          brandName: wsBrand,
          primaryColor: wsColor,
          customDomain: wsDomain,
          defaultLocale: wsLocale,
        });
        if ("error" in res && res.error) {
          setErr(res.error);
          return;
        }
        if ("workspace" in res && res.workspace) {
          setWorkspaces((prev) => {
            const exists = prev.some((w) => w.slug === res.workspace.slug);
            return exists
              ? prev.map((w) => (w.slug === res.workspace.slug ? res.workspace : w))
              : [...prev, res.workspace];
          });
          setMsg(`Saved workspace "${res.workspace.brand_name}" (${res.workspace.default_locale}).`);
        }
      } catch (ex) {
        setErr(ex instanceof Error ? ex.message : "Failed to save workspace.");
      }
    });
  };

  const handleCreateKey = (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setMsg("");
    setRevealedKey(null);
    start(async () => {
      const res = await createApiKeyAction(keyName, keyScopes.length ? keyScopes : ["leads:read"]);
      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }
      if ("rawKey" in res && res.rawKey) {
        setRevealedKey(res.rawKey);
        setKeys((prev) => [res.meta, ...prev]);
        setMsg("API key created. Copy it now — it will never be displayed again.");
      }
    });
  };

  const handleRevokeKey = (id: string) => {
    start(async () => {
      const res = await revokeApiKeyAction(id);
      if ("error" in res && res.error) {
        setErr(res.error);
        return;
      }
      setKeys((prev) => prev.map((k) => (k.id === id ? { ...k, revoked_at: new Date().toISOString() } : k)));
      setMsg("API key revoked immediately.");
    });
  };

  return (
    <>
      <div className="greeting-banner">
        <div>
          <h1>Platform Admin: Workspaces, API Vault &amp; Multilingual</h1>
          <p className="muted" style={{ margin: 0 }}>
            Admin-only controls for multi-workspace white-labelling, Ghana/West Africa localization (`en` / `tw` / `pcm` / `fr`), and SHA-256 Public API keys.
          </p>
        </div>
        <span className="live-badge">ADMIN ONLY</span>
      </div>

      {err && <div className="alert" role="alert">{err}</div>}
      {msg && <div className="card-white" role="status" style={{ marginBottom: 14, borderColor: "#000000", fontWeight: 600 }}>{msg}</div>}

      {revealedKey && (
        <div className="alert" role="status" style={{ marginBottom: 16 }}>
          <strong>Copy your new API key now (shown only once):</strong>
          <div className="mono" style={{ marginTop: 6, wordBreak: "break-all", fontWeight: 700 }}>{revealedKey}</div>
        </div>
      )}

      {/* Multi-Workspace & White-Label Config */}
      <div className="grid g2" style={{ marginBottom: 16 }}>
        <form className="card" onSubmit={handleSaveWorkspace}>
          <h2>Add / Update White-Label Workspace</h2>
          <div className="grid g2">
            <div>
              <label htmlFor="ws-slug">Slug</label>
              <input id="ws-slug" required value={wsSlug} onChange={(e) => setWsSlug(e.target.value)} />
            </div>
            <div>
              <label htmlFor="ws-locale">Default Language</label>
              <select id="ws-locale" value={wsLocale} onChange={(e) => setWsLocale(e.target.value as SupportedLocale)}>
                {LOCALES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
              </select>
            </div>
          </div>
          <label htmlFor="ws-name">Workspace / Org Name</label>
          <input id="ws-name" required value={wsName} onChange={(e) => setWsName(e.target.value)} />
          <label htmlFor="ws-brand">White-Label Brand Name</label>
          <input id="ws-brand" required value={wsBrand} onChange={(e) => setWsBrand(e.target.value)} />
          <div className="grid g2" style={{ marginTop: 8 }}>
            <div>
              <label htmlFor="ws-domain">Custom Domain</label>
              <input id="ws-domain" value={wsDomain} onChange={(e) => setWsDomain(e.target.value)} />
            </div>
            <div>
              <label htmlFor="ws-color">Brand Accent (Hex)</label>
              <input id="ws-color" value={wsColor} onChange={(e) => setWsColor(e.target.value)} />
            </div>
          </div>
          <p style={{ marginBottom: 0 }}>
            <button type="submit" className="btn" disabled={pending}>Save Workspace</button>
          </p>
        </form>

        <div className="card">
          <h2>Active Workspaces &amp; Multilingual Packs ({workspaces.length})</h2>
          <div className="grid" style={{ gap: 8, marginBottom: 12 }}>
            {workspaces.map((w) => (
              <div key={w.id} className="card-white">
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <strong>{w.brand_name}</strong>
                  <span className="pill">{w.default_locale.toUpperCase()} · {w.is_default ? "DEFAULT" : w.slug}</span>
                </div>
                <div className="small muted">{w.name} {w.custom_domain ? `· ${w.custom_domain}` : ""}</div>
              </div>
            ))}
          </div>
          <div className="small" style={{ fontWeight: 700, marginBottom: 6 }}>Supported Localization Previews</div>
          {LOCALES.map((l) => (
            <div key={l.code} className="small muted" style={{ marginBottom: 4 }}>
              <strong>{l.code.toUpperCase()}:</strong> {l.sample}
            </div>
          ))}
        </div>
      </div>

      {/* Public API Key Vault */}
      <div className="card">
        <h2>Public REST API Key Vault (<code>/api/v1/*</code>)</h2>
        <p className="small muted" style={{ marginTop: -4 }}>
          Keys are hashed with SHA-256 at creation and never displayed again. See <code>docs/API.md</code> for endpoint documentation.
        </p>

        <form onSubmit={handleCreateKey} className="card-white" style={{ padding: 12, marginBottom: 14 }}>
          <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-end", flexWrap: "wrap", gap: 10 }}>
            <div style={{ flex: 1, minWidth: 200 }}>
              <label htmlFor="api-key-name">Key Name</label>
              <input id="api-key-name" required value={keyName} onChange={(e) => setKeyName(e.target.value)} />
            </div>
            <div className="row" style={{ gap: 10 }}>
              {["leads:read", "leads:write", "reports:read"].map((s) => (
                <label key={s} className="row small" style={{ gap: 6 }}>
                  <input type="checkbox" checked={keyScopes.includes(s)} onChange={() => toggleScope(s)} />
                  <span className="mono">{s}</span>
                </label>
              ))}
            </div>
            <button type="submit" className="btn" disabled={pending}>Generate Scoped Key</button>
          </div>
        </form>

        <div className="tablewrap">
          <table>
            <thead>
              <tr><th>Name</th><th>Prefix</th><th>Scopes</th><th>Last Used</th><th>Status</th><th>Action</th></tr>
            </thead>
            <tbody>
              {keysPager.pageItems.map((k) => (
                <tr key={k.id}>
                  <td className="small" style={{ fontWeight: 700 }}>{k.name}</td>
                  <td className="mono small">{k.key_prefix}••••••••</td>
                  <td className="mono small">{k.scopes.join(", ")}</td>
                  <td className="small muted">{k.last_used_at ? when(k.last_used_at) : "Never"}</td>
                  <td><span className={`pill ${k.revoked_at ? "lost" : "won"}`}>{k.revoked_at ? "revoked" : "active"}</span></td>
                  <td className="cell-actions">
                    {!k.revoked_at && (
                      <button type="button" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }} disabled={pending} onClick={() => handleRevokeKey(k.id)}>
                        Revoke
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {keys.length === 0 && (
                <tr><td colSpan={6} className="small muted">No API keys created yet.</td></tr>
              )}
            </tbody>
          </table>
          <TablePager
            page={keysPager.page}
            totalPages={keysPager.totalPages}
            totalItems={keys.length}
            startIndex={keysPager.startIndex}
            endIndex={keysPager.endIndex}
            onPageChange={keysPager.setPage}
          />
        </div>
      </div>
    </>
  );
}
