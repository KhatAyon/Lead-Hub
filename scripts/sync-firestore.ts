#!/usr/bin/env node
/**
 * One-way read-only sync from Firebase Firestore production collections
 * (customers, newsletter subscribers, inquiries, bulk quotes) into Supabase `leads`.
 *
 * Usage:
 *   npm run sync:firestore:dry
 *   npm run sync:firestore
 *   node scripts/sync-firestore.ts --dry-run --full --collections=customers,bulk_quotes
 */

import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Allow Node's native TypeScript execution to resolve extensionless relative imports inside src/lib/*.ts.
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

const VALID_COLLECTIONS = new Set(["customers", "newsletter", "inquiries", "bulk_quotes"] as const);
type CollectionKey = "customers" | "newsletter" | "inquiries" | "bulk_quotes";

function loadLocalEnvFile(filename: string) {
  const fullPath = path.resolve(process.cwd(), filename);
  if (!existsSync(fullPath)) return;
  const content = readFileSync(fullPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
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
  let dryRun = false;
  let full = false;
  let score = false;
  let json = false;
  let help = false;
  let collections: CollectionKey[] | undefined;

  for (const arg of argv) {
    if (arg === "--dry-run" || arg === "-n") dryRun = true;
    else if (arg === "--full") full = true;
    else if (arg === "--score") score = true;
    else if (arg === "--json") json = true;
    else if (arg === "--help" || arg === "-h") help = true;
    else if (arg.startsWith("--collections=")) {
      const parts = arg
        .slice("--collections=".length)
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      const invalid = parts.filter((p) => !VALID_COLLECTIONS.has(p as CollectionKey));
      if (invalid.length > 0) {
        throw new Error(`Unknown collection key(s): ${invalid.join(", ")}. Allowed: customers, newsletter, inquiries, bulk_quotes`);
      }
      collections = parts as CollectionKey[];
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { dryRun, full, score, json, help, collections };
}

function printHelp() {
  console.log(`Honey Palace — Firestore -> Supabase One-Way Sync (Read-Only against Firestore)

Usage:
  node scripts/sync-firestore.ts [options]

Options:
  --dry-run, -n                 Preview counts (would create / would merge / skipped) without writing to Supabase
  --full                        Ignore sync_state updatedAt cursors and scan all documents
  --score                       Run Gemini AI scoring on synced leads (default: off for bulk sync)
  --collections=a,b             Subset of: customers,newsletter,inquiries,bulk_quotes
  --json                        Output machine-readable JSON summary
  --help, -h                    Show this help message

Required env vars:
  FIREBASE_SERVICE_ACCOUNT      Firebase Admin service account JSON (or base64-encoded JSON)
  NEXT_PUBLIC_SUPABASE_URL      Supabase project URL
  SUPABASE_SERVICE_ROLE_KEY     Supabase service role key (server-only)`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    process.exit(0);
  }

  loadLocalEnvFile(".env.local");
  loadLocalEnvFile(".env");

  const { formatSyncReport, syncFirestoreToSupabase } = await import("../src/lib/firestore-sync");

  const summary = await syncFirestoreToSupabase({
    dryRun: args.dryRun,
    full: args.full,
    score: args.score,
    collections: args.collections,
  });

  if (args.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(formatSyncReport(summary));
  }

  process.exit(summary.ok ? 0 : 1);
}

main().catch((err: unknown) => {
  console.error(`Firestore sync error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
