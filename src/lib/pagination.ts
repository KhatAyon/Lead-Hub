import { z } from "zod";

export const LEADS_PAGE_SIZE = 50;

const CursorSchema = z.object({
  s: z.number().int().min(0).max(100),
  c: z.string().datetime({ offset: true }),
  i: z.string().uuid(),
});

export type LeadCursor = z.infer<typeof CursorSchema>;

export function encodeLeadCursor(row: { score: number; created_at: string; id: string }): string | null {
  const parsed = CursorSchema.safeParse({
    s: Math.round(Number(row.score || 0)),
    c: new Date(row.created_at).toISOString(),
    i: String(row.id),
  });
  if (!parsed.success) return null;
  return Buffer.from(JSON.stringify(parsed.data), "utf8").toString("base64url");
}

export function decodeLeadCursor(raw?: string | null): LeadCursor | null {
  if (!raw || raw.length > 300) return null;
  try {
    const json = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    const parsed = CursorSchema.safeParse(json);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Builds a PostgREST `.or(...)` keyset predicate strictly after `(score DESC, created_at DESC, id DESC)`.
 * Matches `leads_cursor_score_idx` without OFFSET scans.
 */
export function buildLeadCursorFilter(cursor: LeadCursor): string {
  const { s, c, i } = cursor;
  return `score.lt.${s},and(score.eq.${s},created_at.lt.${c}),and(score.eq.${s},created_at.eq.${c},id.lt.${i})`;
}

/**
 * Builds a PostgREST `.or(...)` keyset predicate strictly before `(score DESC, created_at DESC, id DESC)`
 * for reverse cursor pagination (`ORDER BY score ASC, created_at ASC, id ASC` then reversed in memory).
 * Uses `leads_cursor_score_idx` via backward index scan with zero OFFSET.
 */
export function buildLeadPrevCursorFilter(cursor: LeadCursor): string {
  const { s, c, i } = cursor;
  return `score.gt.${s},and(score.eq.${s},created_at.gt.${c}),and(score.eq.${s},created_at.eq.${c},id.gt.${i})`;
}
