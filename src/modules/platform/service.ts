import { createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "../../lib/supabase/admin";
import { recordAudit } from "../../lib/audit";
import { sanitizeSingleLine } from "../../lib/sanitize";
import type { SupportedLocale } from "../i18n/multilingual";

export type WorkspaceRecord = {
  id: string;
  slug: string;
  name: string;
  brand_name: string;
  primary_color: string;
  logo_url: string | null;
  custom_domain: string | null;
  default_locale: SupportedLocale;
  supported_locales: string[];
  is_default: boolean;
  status: "active" | "archived";
};

export type PublicApiKeySafeMeta = {
  id: string;
  created_at: string;
  workspace_id: string | null;
  name: string;
  key_prefix: string;
  scopes: string[];
  created_by: string;
  last_used_at: string | null;
  revoked_at: string | null;
};

export async function listWorkspaces(sbOverride?: SupabaseClient): Promise<WorkspaceRecord[]> {
  const sb = sbOverride || supabaseAdmin();
  const { data } = await sb.from("workspaces").select("*").order("created_at", { ascending: true }).limit(50);
  return (data || []) as unknown as WorkspaceRecord[];
}

export async function upsertWorkspace(
  input: {
    slug: string;
    name: string;
    brandName: string;
    primaryColor?: string;
    logoUrl?: string | null;
    customDomain?: string | null;
    defaultLocale?: SupportedLocale;
  },
  actorEmail: string,
  sbOverride?: SupabaseClient
): Promise<WorkspaceRecord> {
  const sb = sbOverride || supabaseAdmin();
  const slug = sanitizeSingleLine(input.slug, 64)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-|-$/g, "");
  if (slug.length < 2) throw new Error("Workspace slug must be at least 2 characters.");

  const color = /^#[0-9a-fA-F]{6}$/.test(input.primaryColor || "") ? input.primaryColor! : "#09090b";
  const payload = {
    slug,
    name: sanitizeSingleLine(input.name, 140),
    brand_name: sanitizeSingleLine(input.brandName, 140),
    primary_color: color,
    logo_url: input.logoUrl ? sanitizeSingleLine(input.logoUrl, 300) : null,
    custom_domain: input.customDomain ? sanitizeSingleLine(input.customDomain, 160).toLowerCase() : null,
    default_locale: input.defaultLocale || "en",
    supported_locales: ["en", "tw", "pcm", "fr"],
    status: "active",
  };

  const { data, error } = await sb
    .from("workspaces")
    .upsert(payload, { onConflict: "slug" })
    .select("*")
    .single();
  if (error || !data) throw error || new Error("Failed to save workspace.");

  await recordAudit(
    {
      actorEmail,
      actorType: "user",
      action: "workspace_upsert",
      entityType: "workspace",
      entityId: String(data.id),
      summary: `Configured white-label workspace "${payload.brand_name}" (${slug}, locale=${payload.default_locale})`,
    },
    sb
  );

  return data as unknown as WorkspaceRecord;
}

// ---------------------------------------------------------------- Hashed Public API Key Vault

export function hashApiKey(rawKey: string): string {
  return createHash("sha256").update(rawKey.trim(), "utf8").digest("hex");
}

function toSafeApiKeyMeta(row: Record<string, unknown>): PublicApiKeySafeMeta {
  return {
    id: String(row.id || ""),
    created_at: String(row.created_at || ""),
    workspace_id: (row.workspace_id as string | null | undefined) ?? null,
    name: String(row.name || ""),
    key_prefix: String(row.key_prefix || ""),
    scopes: Array.isArray(row.scopes) ? (row.scopes as string[]) : [],
    created_by: String(row.created_by || ""),
    last_used_at: (row.last_used_at as string | null | undefined) ?? null,
    revoked_at: (row.revoked_at as string | null | undefined) ?? null,
  };
}

/**
 * Generates a new scoped Public API key (`hp_live_...`), stores ONLY the SHA-256 hash & prefix,
 * and returns the raw key ONCE at creation time (never stored or displayed again).
 */
export async function createApiKey(input: {
  name: string;
  scopes: string[];
  workspaceId?: string | null;
  actorEmail: string;
  sb?: SupabaseClient;
}): Promise<{ meta: PublicApiKeySafeMeta; rawKey: string }> {
  const sb = input.sb || supabaseAdmin();
  const cleanName = sanitizeSingleLine(input.name, 120) || "External Integration Key";
  const allowedScopes = new Set(["leads:read", "leads:write", "reports:read"]);
  const cleanScopes = input.scopes.filter((s) => allowedScopes.has(s));
  if (cleanScopes.length === 0) cleanScopes.push("leads:read");

  const rawKey = `hp_live_${randomBytes(18).toString("hex")}`;
  const keyPrefix = rawKey.slice(0, 14);
  const keyHash = hashApiKey(rawKey);

  const { data, error } = await sb
    .from("api_keys")
    .insert({
      workspace_id: input.workspaceId || null,
      name: cleanName,
      key_prefix: keyPrefix,
      key_hash: keyHash,
      scopes: cleanScopes,
      created_by: sanitizeSingleLine(input.actorEmail, 160),
    })
    .select("id,created_at,workspace_id,name,key_prefix,scopes,created_by,last_used_at,revoked_at")
    .single();

  if (error || !data) throw error || new Error("Failed to create API key.");

  await recordAudit(
    {
      actorEmail: input.actorEmail,
      actorType: "user",
      action: "api_key_created",
      entityType: "api_key",
      entityId: String(data.id),
      summary: `Created scoped API key "${cleanName}" (${keyPrefix}...) [${cleanScopes.join(", ")}]`,
    },
    sb
  );

  return {
    meta: toSafeApiKeyMeta(data as unknown as Record<string, unknown>),
    rawKey,
  };
}

/** Lists active & revoked API keys — strictly omitting `key_hash` and never exposing secrets. */
export async function listApiKeys(sbOverride?: SupabaseClient): Promise<PublicApiKeySafeMeta[]> {
  const sb = sbOverride || supabaseAdmin();
  const { data } = await sb
    .from("api_keys")
    .select("id,created_at,workspace_id,name,key_prefix,scopes,created_by,last_used_at,revoked_at")
    .order("created_at", { ascending: false })
    .limit(50);
  return (data || []).map((row) => toSafeApiKeyMeta(row as unknown as Record<string, unknown>));
}

export async function revokeApiKey(
  id: string,
  actorEmail: string,
  sbOverride?: SupabaseClient
): Promise<{ ok: true } | { ok: false; error: string }> {
  const sb = sbOverride || supabaseAdmin();
  const nowIso = new Date().toISOString();
  const { data, error } = await sb
    .from("api_keys")
    .update({ revoked_at: nowIso })
    .eq("id", id)
    .select("id,name,key_prefix")
    .maybeSingle();

  if (error || !data) return { ok: false, error: "API key not found." };

  await recordAudit(
    {
      actorEmail,
      actorType: "user",
      action: "api_key_revoked",
      entityType: "api_key",
      entityId: id,
      summary: `Revoked API key "${String(data.name)}" (${String(data.key_prefix)}...)`,
    },
    sb
  );
  return { ok: true };
}

/** Authenticates an incoming `/api/v1/*` request via SHA-256 key lookup & scope check. */
export async function authenticateApiKey(
  req: Request,
  requiredScope: "leads:read" | "leads:write" | "reports:read",
  sbOverride?: SupabaseClient
): Promise<
  | { ok: true; keyId: string; workspaceId: string | null; scopes: string[] }
  | { ok: false; status: 401 | 403; error: string }
> {
  const auth = req.headers.get("authorization")?.trim() || "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  const rawKey = bearer || req.headers.get("x-api-key")?.trim() || "";
  if (!rawKey || !rawKey.startsWith("hp_live_")) {
    return { ok: false, status: 401, error: "Missing or malformed API key." };
  }

  const keyHash = hashApiKey(rawKey);
  const sb = sbOverride || supabaseAdmin();
  const { data: keyRow } = await sb
    .from("api_keys")
    .select("id,workspace_id,scopes,revoked_at")
    .eq("key_hash", keyHash)
    .maybeSingle();

  if (!keyRow || keyRow.revoked_at) {
    return { ok: false, status: 401, error: "Invalid or revoked API key." };
  }

  const scopes = Array.isArray(keyRow.scopes) ? (keyRow.scopes as string[]) : [];
  if (!scopes.includes(requiredScope)) {
    return { ok: false, status: 403, error: `Insufficient scope: requires "${requiredScope}".` };
  }

  try {
    await sb
      .from("api_keys")
      .update({ last_used_at: new Date().toISOString() })
      .eq("id", keyRow.id);
  } catch {
    // non-fatal
  }

  return {
    ok: true,
    keyId: String(keyRow.id),
    workspaceId: keyRow.workspace_id ? String(keyRow.workspace_id) : null,
    scopes,
  };
}
