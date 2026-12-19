import { describe, expect, it, vi } from "vitest";
import { parseCsv } from "@/lib/csv";

const mockUpsertLead = vi.fn();

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  requireStaff: vi.fn(async () => ({ id: "u1", email: "admin@thehoneypalaceafrica.com", role: "admin" })),
  supabaseServer: vi.fn(),
}));
vi.mock("@/lib/leads", () => ({
  upsertLead: (...args: unknown[]) => mockUpsertLead(...args),
  scoreLead: vi.fn(),
}));

import { importCsv } from "@/app/actions";

describe("parseCsv", () => {
  it("parses quoted commas, escaped quotes, CRLF endings, and skips blank lines", () => {
    const csv = [
      "\uFEFFname,phone,email,company,location,interest,tags",
      '"Ama Mensah",0244000000,,"Golden Palm, Ltd","Osu, Accra","1L bottles, 2.5L gallon","horeca;accra"',
      "",
      "   ,   ,  ",
      '"Kwesi ""The Baker"" Boateng",+233502606270,kwesi@example.com,"Cedar & Crumb","Tema, Greater Accra","25L jerrycan","bakery|vip"',
      "",
    ].join("\r\n");

    const rows = parseCsv(csv);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual(["name", "phone", "email", "company", "location", "interest", "tags"]);
    expect(rows[1]).toEqual([
      "Ama Mensah",
      "0244000000",
      "",
      "Golden Palm, Ltd",
      "Osu, Accra",
      "1L bottles, 2.5L gallon",
      "horeca;accra",
    ]);
    expect(rows[2]).toEqual([
      'Kwesi "The Baker" Boateng',
      "+233502606270",
      "kwesi@example.com",
      "Cedar & Crumb",
      "Tema, Greater Accra",
      "25L jerrycan",
      "bakery|vip",
    ]);
  });

  it("handles embedded newlines inside quoted fields and legacy CR line endings", () => {
    const csv = 'name,interest\r"Esi Owusu","Line 1\nLine 2"\r\r"Kofi","25L"';
    const rows = parseCsv(csv);
    expect(rows).toEqual([
      ["name", "interest"],
      ["Esi Owusu", "Line 1\nLine 2"],
      ["Kofi", "25L"],
    ]);
  });

  it("returns empty array for blank input", () => {
    expect(parseCsv("")).toEqual([]);
    expect(parseCsv("\r\n  \r\n")).toEqual([]);
  });
});

describe("importCsv server action", () => {
  it("imports parsed CSV rows, splits tags, and tracks created/merged/failed counts", async () => {
    mockUpsertLead.mockReset();
    mockUpsertLead
      .mockResolvedValueOnce({ lead: { id: "1" }, isNew: true })
      .mockResolvedValueOnce({ lead: { id: "1" }, isNew: false })
      .mockRejectedValueOnce(new Error("A name, phone or email is required"));

    const csv = [
      "\uFEFFname,phone,email,company,location,interest,tags",
      '"Ama Mensah",0244000000,,"Hotel, Accra","Osu, Accra","25L jerrycan","horeca;vip"',
      "",
      'Ama Repeat,+233244000000,,,,"1L bottles","repeat|accra"',
      ',,,,,"no contact info",',
    ].join("\r\n");

    const res = await importCsv(csv, false);
    expect(res).toEqual({ ok: true, created: 1, merged: 1, failed: 1, note: undefined });
    expect(mockUpsertLead).toHaveBeenCalledTimes(3);
    expect(mockUpsertLead.mock.calls[0][0]).toMatchObject({
      name: "Ama Mensah",
      phone: "0244000000",
      company: "Hotel, Accra",
      location: "Osu, Accra",
      source: "import",
      tags: ["imported", "consent-unconfirmed", "horeca", "vip"],
      marketing_consent: null,
      consent_status: "unknown",
      consent_source: "legacy_import",
      consent_at: null,
    });
    expect(mockUpsertLead.mock.calls[1][0]).toMatchObject({
      phone: "+233244000000",
      tags: ["imported", "consent-unconfirmed", "repeat", "accra"],
      marketing_consent: null,
      consent_status: "unknown",
    });
  });

  it("rejects header-only CSVs and oversized payloads", async () => {
    expect(await importCsv("name,phone", false)).toEqual({
      error: "CSV needs a header row and at least one contact.",
    });
    expect(await importCsv("a".repeat(600_000), false)).toEqual({
      error: "CSV payload is too large (max 500 KB).",
    });
  });
});
