import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { compilePeriodMetrics, type SavedReportRecord } from "@/modules/reports/service";
import ReportsCenterClient from "@/components/ReportsCenterClient";

export default async function ReportsPage() {
  const staff = await requireStaff();
  if (!staff) redirect("/login");

  const sb = supabaseAdmin();
  const now = new Date();
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000);

  const [liveWeeklyMetrics, reportsRes] = await Promise.all([
    compilePeriodMetrics({ periodStart: weekAgo, periodEnd: now, sb }),
    sb.from("reports").select("*").order("created_at", { ascending: false }).limit(24),
  ]);

  const savedReports: SavedReportRecord[] = (reportsRes.data || []) as unknown as SavedReportRecord[];

  return (
    <ReportsCenterClient
      liveMetrics={liveWeeklyMetrics}
      initialReports={savedReports}
      canWrite={staff.role !== "viewer"}
    />
  );
}
