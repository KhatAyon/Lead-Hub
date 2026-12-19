import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { signOut } from "../actions";
import AppShell from "@/components/AppShell";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireStaff();
  if (!user) redirect("/login");

  let unreadNotifications = 0;
  let pendingApprovals = 0;
  try {
    const sb = supabaseAdmin();
    const [notifRes, draftsRes] = await Promise.all([
      sb
        .from("notifications")
        .select("id", { count: "exact", head: true })
        .ilike("recipient_email", user.email)
        .is("read_at", null),
      sb
        .from("drafts")
        .select("id", { count: "exact", head: true })
        .eq("status", "pending"),
    ]);
    unreadNotifications = Number(notifRes.count || 0);
    pendingApprovals = Number(draftsRes.count || 0);
  } catch {
    unreadNotifications = 0;
    pendingApprovals = 0;
  }

  return (
    <AppShell
      email={user.email}
      role={user.role}
      unreadNotifications={unreadNotifications}
      pendingApprovals={pendingApprovals}
      signOutAction={signOut}
    >
      {children}
    </AppShell>
  );
}
