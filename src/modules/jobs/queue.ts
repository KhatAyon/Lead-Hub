import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "../../lib/supabase/admin";
import { logger } from "../../lib/logger";
import { sanitizeSingleLine } from "../../lib/sanitize";

export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "dead";

export type BackgroundJobRecord = {
  id: string;
  job_type: string;
  idempotency_key: string;
  payload: Record<string, unknown>;
  status: JobStatus;
  attempts: number;
  max_attempts: number;
  run_at: string;
  last_error: string | null;
};

export type JobHandler = (payload: Record<string, unknown>, job: BackgroundJobRecord) => Promise<void>;

/**
 * Enqueues a background job idempotently via `idempotency_key`.
 * Re-enqueuing the same key is a safe no-op returning `{ queued: false, existingId }`.
 */
export async function enqueueJob(input: {
  jobType: string;
  idempotencyKey: string;
  payload?: Record<string, unknown>;
  runAt?: Date | string;
  maxAttempts?: number;
  sb?: SupabaseClient;
}): Promise<{ queued: boolean; jobId: string | null; existingId?: string | null }> {
  const sb = input.sb || supabaseAdmin();
  const key = sanitizeSingleLine(input.idempotencyKey, 200);
  const jobType = sanitizeSingleLine(input.jobType, 80);
  if (!key || !jobType) throw new Error("jobType and idempotencyKey are required");

  const { data: existing } = await sb
    .from("background_jobs")
    .select("id,status")
    .eq("idempotency_key", key)
    .maybeSingle();

  if (existing) {
    return { queued: false, jobId: null, existingId: String(existing.id) };
  }

  const runAtIso = input.runAt
    ? typeof input.runAt === "string"
      ? input.runAt
      : input.runAt.toISOString()
    : new Date().toISOString();

  const { data: inserted, error } = await sb
    .from("background_jobs")
    .insert({
      job_type: jobType,
      idempotency_key: key,
      payload: input.payload || {},
      status: "queued",
      attempts: 0,
      max_attempts: Math.min(10, Math.max(1, input.maxAttempts ?? 3)),
      run_at: runAtIso,
    })
    .select("id")
    .single();

  if (error || !inserted) {
    // Handle concurrent race on unique idempotency_key gracefully
    const { data: raceRow } = await sb
      .from("background_jobs")
      .select("id")
      .eq("idempotency_key", key)
      .maybeSingle();
    if (raceRow) return { queued: false, jobId: null, existingId: String(raceRow.id) };
    throw error || new Error("Failed to enqueue background job");
  }

  logger.info("job.enqueued", { job_type: jobType, job_id: inserted.id });
  return { queued: true, jobId: String(inserted.id) };
}

/**
 * Claims due `queued` jobs (`run_at <= now`) and executes registered handlers with exponential backoff retries.
 */
export async function processPendingJobs(opts: {
  handlers: Record<string, JobHandler>;
  limit?: number;
  now?: Date;
  sb?: SupabaseClient;
}): Promise<{ processed: number; succeeded: number; retried: number; dead: number }> {
  const sb = opts.sb || supabaseAdmin();
  const now = opts.now || new Date();
  const nowIso = now.toISOString();
  const limit = Math.min(50, Math.max(1, opts.limit ?? 20));

  const { data: dueJobs } = await sb
    .from("background_jobs")
    .select("id,job_type,idempotency_key,payload,status,attempts,max_attempts,run_at,last_error")
    .eq("status", "queued")
    .lte("run_at", nowIso)
    .order("run_at", { ascending: true })
    .limit(limit);

  let processed = 0;
  let succeeded = 0;
  let retried = 0;
  let dead = 0;

  for (const raw of dueJobs || []) {
    const job: BackgroundJobRecord = {
      id: String(raw.id),
      job_type: String(raw.job_type),
      idempotency_key: String(raw.idempotency_key),
      payload: (raw.payload && typeof raw.payload === "object" ? raw.payload : {}) as Record<string, unknown>,
      status: String(raw.status) as JobStatus,
      attempts: Number(raw.attempts || 0),
      max_attempts: Number(raw.max_attempts || 3),
      run_at: String(raw.run_at),
      last_error: raw.last_error ? String(raw.last_error) : null,
    };

    const handler = opts.handlers[job.job_type];
    if (!handler) continue;

    // Claim row optimistically (only if still queued)
    await sb
      .from("background_jobs")
      .update({ status: "running", locked_at: nowIso })
      .eq("id", job.id)
      .eq("status", "queued");

    processed++;
    const nextAttempt = job.attempts + 1;

    try {
      await handler(job.payload, job);
      await sb
        .from("background_jobs")
        .update({
          status: "succeeded",
          attempts: nextAttempt,
          finished_at: new Date().toISOString(),
          last_error: null,
        })
        .eq("id", job.id);
      succeeded++;
    } catch (err) {
      const msg = sanitizeSingleLine(err instanceof Error ? err.message : "Job handler failed", 400);
      if (nextAttempt >= job.max_attempts) {
        await sb
          .from("background_jobs")
          .update({
            status: "dead",
            attempts: nextAttempt,
            finished_at: new Date().toISOString(),
            last_error: msg,
          })
          .eq("id", job.id);
        dead++;
      } else {
        const backoffMs = Math.pow(2, nextAttempt) * 60_000;
        await sb
          .from("background_jobs")
          .update({
            status: "queued",
            attempts: nextAttempt,
            run_at: new Date(now.getTime() + backoffMs).toISOString(),
            last_error: msg,
          })
          .eq("id", job.id);
        retried++;
      }
      logger.warn("job.failed", { job_id: job.id, job_type: job.job_type, attempt: nextAttempt, error: msg });
    }
  }

  return { processed, succeeded, retried, dead };
}
