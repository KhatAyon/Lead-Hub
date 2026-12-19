import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { cookies } from "next/headers";
import { resolveStaffRole, type StaffRole, type StaffUser } from "./roles";
import { DEV_SESSION_COOKIE, getDevLoginCredentials, isDevDemoMode } from "@/lib/dev-demo";

export {
  canManageBots,
  canWritePlatform,
  isAdminEmail,
  parseStaffRole,
  resolveStaffRole,
  type StaffRole,
  type StaffUser,
} from "./roles";

type CookieToSet = { name: string; value: string; options: CookieOptions };

/** Cookie-aware client for the signed-in staff user (Server Components / Actions). */
export async function supabaseServer() {
  const cookieStore = await cookies();
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => cookieStore.getAll(),
        setAll: (list: CookieToSet[]) => {
          try {
            list.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
          } catch {
            // called from a Server Component; middleware refreshes the session
          }
        },
      },
    }
  );
}

/** Returns the signed-in staff user with resolved role (`admin` | `agent`), or null. */
export async function requireStaff(requiredRole?: StaffRole): Promise<StaffUser | null> {
  if (isDevDemoMode()) {
    const cookieStore = await cookies();
    if (cookieStore.get(DEV_SESSION_COOKIE)?.value !== "1") return null;
    const { email } = getDevLoginCredentials();
    return {
      id: "00000000-0000-4000-8000-0000000000ad",
      email,
      role: "admin",
    };
  }

  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    return null;
  }

  const sb = await supabaseServer();
  const { data } = await sb.auth.getUser();
  const user = data.user;
  if (!user) return null;

  const role = await resolveStaffRole(sb, user);
  if (!role) return null;
  if (requiredRole === "admin" && role !== "admin") return null;

  return {
    id: user.id,
    email: user.email || "",
    role,
  };
}
