import { describe, expect, it } from "vitest";
import {
  buildLeadCursorFilter,
  buildLeadPrevCursorFilter,
  decodeLeadCursor,
  encodeLeadCursor,
  LEADS_PAGE_SIZE,
} from "@/lib/pagination";

describe("Cursor-based pagination for All Leads", () => {
  it("uses 50 leads per page and round-trips forward and reverse cursors cleanly", () => {
    expect(LEADS_PAGE_SIZE).toBe(50);

    const row = {
      score: 78,
      created_at: "2026-06-15T10:30:00.000Z",
      id: "11111111-1111-4111-8111-111111111111",
    };
    const token = encodeLeadCursor(row);
    expect(token).toBeTruthy();

    const decoded = decodeLeadCursor(token);
    expect(decoded).toEqual({
      s: 78,
      c: "2026-06-15T10:30:00.000Z",
      i: "11111111-1111-4111-8111-111111111111",
    });

    const filter = buildLeadCursorFilter(decoded!);
    expect(filter).toContain("score.lt.78");
    expect(filter).toContain("created_at.lt.2026-06-15T10:30:00.000Z");
    expect(filter).toContain("id.lt.11111111-1111-4111-8111-111111111111");

    const prevFilter = buildLeadPrevCursorFilter(decoded!);
    expect(prevFilter).toContain("score.gt.78");
    expect(prevFilter).toContain("created_at.gt.2026-06-15T10:30:00.000Z");
    expect(prevFilter).toContain("id.gt.11111111-1111-4111-8111-111111111111");
  });

  it("rejects malformed or tampered cursors gracefully", () => {
    expect(decodeLeadCursor(null)).toBeNull();
    expect(decodeLeadCursor("")).toBeNull();
    expect(decodeLeadCursor("not-valid-base64-json")).toBeNull();
    expect(decodeLeadCursor(Buffer.from(JSON.stringify({ s: 999, c: "bad", i: "bad" })).toString("base64url"))).toBeNull();
  });
});
