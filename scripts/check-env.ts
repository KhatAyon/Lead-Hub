/**
 * Pre-deploy / startup environment validator CLI.
 * Usage:
 *   npm run check:env            (validates against current NODE_ENV)
 *   npm run check:env -- --prod  (strict production validation)
 */
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const base = resolve(rootDir, "src", specifier.slice(2));
      for (const candidate of [`${base}.ts`, `${base}/index.ts`]) {
        if (existsSync(candidate)) {
          return nextResolve(pathToFileURL(candidate).href, context);
        }
      }
    }
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:")) {
      const parentDir = dirname(fileURLToPath(context.parentURL));
      const base = resolve(parentDir, specifier);
      for (const candidate of [`${base}.ts`, `${base}/index.ts`]) {
        if (existsSync(candidate)) {
          return nextResolve(pathToFileURL(candidate).href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { validateEnv, formatEnvValidationReport } = await import("../src/lib/env");

const forceProd = process.argv.includes("--prod") || process.argv.includes("--production");
const result = validateEnv(process.env, { production: forceProd || process.env.NODE_ENV === "production" });
const report = formatEnvValidationReport(result);

if (!result.ok) {
  console.error(report);
  process.exit(1);
}
console.log(report);
