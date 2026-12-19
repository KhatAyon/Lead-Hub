import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { getDevDemoSupabaseClient, isDevDemoMode } from "../dev-demo";

let client: SupabaseClient | null = null;

/** Service-role client. Server-only: bypasses RLS. Never import into client components. */
export function supabaseAdmin(): SupabaseClient {
  if (isDevDemoMode()) return getDevDemoSupabaseClient();
  if (client) return client;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase env vars are missing");
  client = createClient(url, key, { auth: { persistSession: false } });
  return client;
}
