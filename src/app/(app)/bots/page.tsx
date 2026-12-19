import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { listBotsWithMonthlySpend } from "@/modules/bots/runner";
import BotsControlClient from "@/components/BotsControlClient";

export default async function BotsPage() {
  const staff = await requireStaff("admin");
  if (!staff) redirect("/my-leads");

  const data = await listBotsWithMonthlySpend(supabaseAdmin());
  return (
    <BotsControlClient
      initialBots={data.bots}
      initialRuns={data.recentRuns}
      initialGlobalSpent={data.globalSpentUsd}
      initialGlobalCap={data.globalCapUsd}
      claudeConfigured={Boolean(process.env.ANTHROPIC_API_KEY?.trim())}
    />
  );
}
