import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/supabase/server";
import { listApiKeys, listWorkspaces } from "@/modules/platform/service";
import PlatformSettingsClient from "@/components/PlatformSettingsClient";

export default async function SettingsPage() {
  const staff = await requireStaff("admin");
  if (!staff) redirect("/my-leads");

  const [workspaces, apiKeys] = await Promise.all([
    listWorkspaces(),
    listApiKeys(),
  ]);

  return <PlatformSettingsClient initialWorkspaces={workspaces} initialKeys={apiKeys} />;
}
