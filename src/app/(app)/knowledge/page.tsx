import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { listLatestKnowledgeEntries } from "@/modules/knowledge/service";
import KnowledgeBaseClient from "@/components/KnowledgeBaseClient";

export default async function KnowledgePage() {
  const staff = await requireStaff();
  if (!staff) redirect("/login");

  const entries = await listLatestKnowledgeEntries({ sb: supabaseAdmin() });

  return <KnowledgeBaseClient initialEntries={entries} canEdit={staff.role !== "viewer"} />;
}
