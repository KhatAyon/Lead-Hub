import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/supabase/server";
import ImportForm from "@/components/ImportForm";

export default async function ImportPage() {
  const admin = await requireStaff("admin");
  if (!admin) redirect("/my-leads");
  return (
    <>
      <h1>Import contacts</h1>
      <p className="muted">
        Bring in your existing CRM (the 358 contacts). Header row required; recognised columns: <code>name, phone, email, company, location, interest, tags</code>.
        Phones are normalised to 233… and duplicates are merged by phone, then email. Max 1,000 rows per import.
      </p>
      <ImportForm />
    </>
  );
}
