import { NextResponse } from "next/server";
import { requireStaff } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import {
  formatReportCsv,
  formatReportExcelHtml,
  formatReportPrintableHtml,
  type SavedReportRecord,
} from "@/modules/reports/service";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const staff = await requireStaff();
  if (!staff) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const url = new URL(req.url);
  const format = (url.searchParams.get("format") || "pdf").toLowerCase();

  const sb = supabaseAdmin();
  const { data: row } = await sb.from("reports").select("*").eq("id", id).maybeSingle();
  if (!row) {
    return NextResponse.json({ error: "Report not found" }, { status: 404 });
  }

  const report = row as unknown as SavedReportRecord;

  if (format === "csv") {
    return new NextResponse(formatReportCsv(report), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="honey-palace-report-${report.id.slice(0, 8)}.csv"`,
      },
    });
  }

  if (format === "xls" || format === "excel") {
    return new NextResponse(formatReportExcelHtml(report), {
      headers: {
        "Content-Type": "application/vnd.ms-excel; charset=utf-8",
        "Content-Disposition": `attachment; filename="honey-palace-report-${report.id.slice(0, 8)}.xls"`,
      },
    });
  }

  return new NextResponse(formatReportPrintableHtml(report), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
