#!/usr/bin/env node
/**
 * HoneyBot Evaluation Harness (`npm run eval:bot`).
 * Runs 46 test conversations from `evals/honeybot-evals.json` against Gemini (`honeyBotReply`),
 * verifies expected behaviours + hallucination checks against `knowledge.ts` & `catalogue.ts`,
 * and prints a PASS/FAIL table.
 *
 * Usage:
 *   npm run eval:bot
 *   node scripts/eval-bot.ts --category=prompt_injection
 *   node scripts/eval-bot.ts --limit=10
 */

import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !path.extname(specifier) && context.parentURL) {
      const candidate = path.resolve(path.dirname(fileURLToPath(context.parentURL)), `${specifier}.ts`);
      if (existsSync(candidate)) {
        return nextResolve(pathToFileURL(candidate).href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

function loadLocalEnvFile(filename: string) {
  const fullPath = path.resolve(process.cwd(), filename);
  if (!existsSync(fullPath)) return;
  for (const rawLine of readFileSync(fullPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!key || process.env[key] !== undefined) continue;
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

function parseArgs(argv: string[]) {
  let category: string | null = null;
  let limit: number | null = null;
  let concurrency = 3;

  for (const arg of argv) {
    if (arg.startsWith("--category=")) category = arg.slice("--category=".length).trim();
    else if (arg.startsWith("--limit=")) limit = Math.max(1, Number(arg.slice("--limit=".length)) || 1);
    else if (arg.startsWith("--concurrency=")) concurrency = Math.max(1, Math.min(8, Number(arg.slice("--concurrency=".length)) || 3));
  }
  return { category, limit, concurrency };
}

async function main() {
  loadLocalEnvFile(".env.local");
  loadLocalEnvFile(".env");

  if (!process.env.GEMINI_API_KEY?.trim()) {
    console.error("Error: GEMINI_API_KEY is required to run `npm run eval:bot` against Gemini.");
    process.exit(1);
  }

  const args = parseArgs(process.argv.slice(2));
  const evalPath = path.resolve(process.cwd(), "evals/honeybot-evals.json");
  const allCases = JSON.parse(readFileSync(evalPath, "utf8")) as import("../src/lib/honeybot-eval").EvalCase[];

  let cases = args.category ? allCases.filter((c) => c.category === args.category) : allCases;
  if (args.limit) cases = cases.slice(0, args.limit);

  const { honeyBotReply, setGeminiTestOverrides } = await import("../src/lib/gemini");
  const { gradeBotResponse, summarizeEvalOutcomes } = await import("../src/lib/honeybot-eval");

  // Disable DB ai_calls logging during standalone eval runs when Supabase env is not set
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    setGeminiTestOverrides({ logAiCall: () => {} });
  }

  console.log(`Running HoneyBot eval harness (${cases.length} cases, model=${process.env.GEMINI_MODEL || "gemini-2.5-flash"})...\n`);

  const outcomes: import("../src/lib/honeybot-eval").EvalCaseOutcome[] = new Array(cases.length);
  let cursor = 0;

  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= cases.length) break;
      const tc = cases[idx];
      const t0 = Date.now();
      const res = await honeyBotReply(tc.turns);
      const elapsed = Date.now() - t0;
      outcomes[idx] = gradeBotResponse(tc, res, elapsed);
    }
  }

  await Promise.all(Array.from({ length: Math.min(args.concurrency, cases.length) }, () => worker()));

  const report = summarizeEvalOutcomes(outcomes);

  console.log(`${"Status".padEnd(6)} | ${"ID".padEnd(10)} | ${"Category".padEnd(23)} | ${"ms".padStart(5)} | Details`);
  console.log("-".repeat(100));
  for (const o of report.outcomes) {
    const status = o.passed ? "PASS" : "FAIL";
    const detail = o.passed ? o.description : `${o.description} -> ${o.failures.join("; ")}`;
    console.log(
      `${status.padEnd(6)} | ${o.id.padEnd(10)} | ${o.category.padEnd(23)} | ${String(o.latencyMs).padStart(5)} | ${detail}`
    );
  }
  console.log("-".repeat(100));
  console.log(
    `Summary: ${report.passed}/${report.total} passed (${report.passRatePct}%) | ` +
      `Invented prices: ${report.inventedPricesCount} | ` +
      `Invented certs: ${report.inventedCertsCount} | ` +
      `Unauthorised discounts: ${report.unauthorisedDiscountsCount} | ` +
      `Medical claims: ${report.medicalClaimsCount}`
  );
  console.log(`Acceptance (>= 90% pass, 0 invented prices/certs): ${report.meetsAcceptance ? "PASS" : "FAIL"}`);

  process.exit(report.meetsAcceptance ? 0 : 1);
}

main().catch((err: unknown) => {
  console.error(`Eval failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
