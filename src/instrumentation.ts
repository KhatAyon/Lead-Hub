import { assertValidEnv, formatEnvValidationReport } from "@/lib/env";
import { logger } from "@/lib/logger";

/**
 * Next.js server startup hook.
 * Fails fast in production runtime if required environment variables are missing or malformed,
 * while skipping static build and unit-test phases where production secrets are not loaded.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  if (process.env.NODE_ENV === "test" || process.env.VITEST) return;
  if (process.env.SKIP_ENV_VALIDATION === "true") return;

  const isProd = process.env.NODE_ENV === "production";
  const result = assertValidEnv(process.env, {
    production: isProd,
    failOnError: isProd,
  });

  if (!result.ok) {
    logger.warn("env.validation.dev_incomplete", {
      error_count: result.errors.length,
      missing_or_invalid: result.errors.map((e) => e.variable),
    });
    console.warn(formatEnvValidationReport(result));
    return;
  }

  if (result.warnings.length > 0) {
    logger.warn("env.validation.warnings", {
      mode: result.mode,
      warnings: result.warnings.map((w) => w.variable),
    });
  } else {
    logger.info("env.validation.passed", { mode: result.mode });
  }
}
