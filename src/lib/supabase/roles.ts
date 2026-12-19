import type { SupabaseClient, User } from "@supabase/supabase-js";

export type StaffRole = "admin" | "manager" | "marketer" | "agent" | "viewer";
export type StaffUser = {
  id: string;
  email: string;
  role: StaffRole;
};

export const ADMIN_ONLY_ROUTES = [
  "/audit",
  "/sequences",
  "/import",
  "/embed",
  "/analytics",
  "/bots",
  "/settings",
] as const;

/** Edge-safe check for routes restricted to `admin` staff only. */
export function isAdminOnlyRoute(pathname: string): boolean {
  const clean = pathname.trim();
  return ADMIN_ONLY_ROUTES.some((route) => clean === route || clean.startsWith(`${route}/`));
}

export function canWritePlatform(role?: StaffRole | null): boolean {
  return Boolean(role && role !== "viewer");
}

export function canManageBots(role?: StaffRole | null): boolean {
  return role === "admin";
}

export function parseStaffRole(value: unknown): StaffRole | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (
    normalized === "admin" ||
    normalized === "manager" ||
    normalized === "marketer" ||
    normalized === "agent" ||
    normalized === "viewer"
  ) {
    return normalized;
  }
  return null;
}

/** Fail-closed fallback check against ADMIN_EMAILS env allowlist. */
export function isAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  const allowed = (process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return allowed.length > 0 && allowed.includes(email.trim().toLowerCase());
}

/**
 * Resolves the staff role for an authenticated Supabase user in priority order:
 * 1. `admin_users` table (via RLS-safe `current_staff_role()` RPC; respects `active = false`)
 * 2. Supabase Auth `app_metadata.role` (`admin` | `agent`)
 * 3. Fail-closed `ADMIN_EMAILS` bootstrap allowlist (grants `admin` unless explicitly deactivated)
 */
export async function resolveStaffRole(sb: SupabaseClient, user: User): Promise<StaffRole | null> {
  const { data: rpcRole, error: rpcError } = await sb.rpc("current_staff_role");
  if (!rpcError) {
    const parsed = parseStaffRole(rpcRole);
    if (parsed) return parsed;
  }

  if (rpcError) {
    const metaRole = parseStaffRole(user.app_metadata?.role);
    if (metaRole) return metaRole;
  }

  if (isAdminEmail(user.email)) {
    const { data: selfRow } = await sb
      .from("admin_users")
      .select("active")
      .eq("user_id", user.id)
      .maybeSingle();
    if (selfRow && selfRow.active === false) return null;
    return "admin";
  }

  return null;
}
