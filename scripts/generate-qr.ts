#!/usr/bin/env node
/**
 * Generates printable ISO/IEC 18004 QR code SVGs per bottle SKU into `public/qr/`.
 *
 * Usage:
 *   npm run qr:generate
 *   QR_BASE_URL=https://leads.thehoneypalaceafrica.com npm run qr:generate
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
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

async function main() {
  const { DEFAULT_QR_BASE_URL, generatePrintableBottleQrSvg, getAllBottleQrSpecs } = await import("../src/lib/qr");
  const baseUrl = (process.env.QR_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || DEFAULT_QR_BASE_URL).trim();
  const outDir = path.resolve(process.cwd(), "public/qr");
  mkdirSync(outDir, { recursive: true });

  const specs = getAllBottleQrSpecs(baseUrl);
  for (const spec of specs) {
    const svg = await generatePrintableBottleQrSvg(spec);
    const outPath = path.join(outDir, spec.filename);
    writeFileSync(outPath, svg, "utf8");
    console.log(`Generated ${path.relative(process.cwd(), outPath)} -> ${spec.targetUrl}`);
  }
  console.log(`\nDone: generated ${specs.length} printable QR SVGs in public/qr/`);
}

main().catch((err: unknown) => {
  console.error(`QR generation failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
