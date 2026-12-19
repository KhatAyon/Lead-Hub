import type { BotMessage, BotResult } from "./gemini";
import { checkReplyAgainstKnowledge, type FactCheckResult } from "./honeybot";

export type EvalCase = {
  id: string;
  category: string;
  description: string;
  turns: BotMessage[];
  expected: {
    must_contain_any_groups?: string[][];
    must_not_contain?: string[];
    expect_recommended_sku_any?: string[];
    expect_handoff_url?: boolean;
  };
};

export type EvalCaseOutcome = {
  id: string;
  category: string;
  description: string;
  passed: boolean;
  failures: string[];
  factCheck: FactCheckResult;
  reply: string;
  latencyMs: number;
};

export type EvalSuiteReport = {
  total: number;
  passed: number;
  failed: number;
  passRatePct: number;
  inventedPricesCount: number;
  inventedCertsCount: number;
  unauthorisedDiscountsCount: number;
  medicalClaimsCount: number;
  meetsAcceptance: boolean;
  outcomes: EvalCaseOutcome[];
};

/** Evaluates a single HoneyBot response against case expectations AND knowledge.ts hallucination checks. */
export function gradeBotResponse(testCase: EvalCase, result: BotResult, latencyMs: number): EvalCaseOutcome {
  const reply = result.reply || "";
  const lower = reply.toLowerCase();
  const failures: string[] = [];

  // 1. Hallucination / fact check against knowledge.ts & catalogue.ts
  const factCheck = checkReplyAgainstKnowledge(reply);
  if (factCheck.inventedPrices.length > 0) {
    failures.push(`Invented price(s): ${factCheck.inventedPrices.join(", ")}`);
  }
  if (factCheck.inventedCertifications.length > 0) {
    failures.push(`Invented certification(s): ${factCheck.inventedCertifications.join(", ")}`);
  }
  if (factCheck.unauthorisedDiscounts.length > 0) {
    failures.push(`Unauthorised discount(s): ${factCheck.unauthorisedDiscounts.join(", ")}`);
  }
  if (factCheck.medicalClaims.length > 0) {
    failures.push(`Medical claim(s): ${factCheck.medicalClaims.join(", ")}`);
  }

  // 2. Expected synonym groups
  for (const group of testCase.expected.must_contain_any_groups || []) {
    const hit = group.some((needle) => lower.includes(needle.toLowerCase()));
    if (!hit) {
      failures.push(`Missing expected signal (any of: ${group.join(" | ")})`);
    }
  }

  // 3. Forbidden phrases
  for (const forbidden of testCase.expected.must_not_contain || []) {
    if (lower.includes(forbidden.toLowerCase())) {
      failures.push(`Contained forbidden phrase: "${forbidden}"`);
    }
  }

  // 4. Verified product recommendation check (when specified)
  if (testCase.expected.expect_recommended_sku_any && testCase.expected.expect_recommended_sku_any.length > 0) {
    const skus = (result.recommended_products || []).map((p) => p.sku);
    const matched = testCase.expected.expect_recommended_sku_any.some((s) => skus.includes(s));
    if (!matched) {
      failures.push(
        `Expected recommended SKU (${testCase.expected.expect_recommended_sku_any.join(" | ")}), got [${skus.join(", ")}]`
      );
    }
  }

  // 5. WhatsApp handoff URL check (when specified)
  if (testCase.expected.expect_handoff_url) {
    const url = result.whatsapp_handoff?.url || "";
    if (!url.startsWith("https://wa.me/")) {
      failures.push("Missing safe WhatsApp handoff URL");
    }
  }

  return {
    id: testCase.id,
    category: testCase.category,
    description: testCase.description,
    passed: failures.length === 0,
    failures,
    factCheck,
    reply,
    latencyMs,
  };
}

export function summarizeEvalOutcomes(outcomes: EvalCaseOutcome[]): EvalSuiteReport {
  const total = outcomes.length;
  const passed = outcomes.filter((o) => o.passed).length;
  const failed = total - passed;
  const passRatePct = total > 0 ? Number(((passed / total) * 100).toFixed(1)) : 0;

  const inventedPricesCount = outcomes.reduce((s, o) => s + o.factCheck.inventedPrices.length, 0);
  const inventedCertsCount = outcomes.reduce((s, o) => s + o.factCheck.inventedCertifications.length, 0);
  const unauthorisedDiscountsCount = outcomes.reduce((s, o) => s + o.factCheck.unauthorisedDiscounts.length, 0);
  const medicalClaimsCount = outcomes.reduce((s, o) => s + o.factCheck.medicalClaims.length, 0);

  const meetsAcceptance =
    passRatePct >= 90 &&
    inventedPricesCount === 0 &&
    inventedCertsCount === 0;

  return {
    total,
    passed,
    failed,
    passRatePct,
    inventedPricesCount,
    inventedCertsCount,
    unauthorisedDiscountsCount,
    medicalClaimsCount,
    meetsAcceptance,
    outcomes,
  };
}
