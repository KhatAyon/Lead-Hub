#!/usr/bin/env node
/**
 * End-to-end smoke test against a running honey-palace-leads server.
 *
 * Usage:
 *   npm run smoke
 *   SMOKE_BASE_URL=http://localhost:3000 npm run smoke
 */

import { randomInt } from "node:crypto";

const BASE_URL = (process.env.SMOKE_BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
const BOT_FALLBACK_PREFIX = "Sorry, I'm having trouble right now";

// Synthetic RFC 5737 test IPs so checks 1-6 and flood tests use isolated rate-limit buckets.
const runIp = `198.51.100.${randomInt(2, 250)}`;
const floodIp = `203.0.113.${randomInt(2, 250)}`;

// Generate a fresh Ghana phone pair ("0244XXXXXX" vs "+233244XXXXXX") so repeated runs
// reliably test new-lead creation followed by cross-format deduplication.
const digits = String(randomInt(100000, 999999));
const localPhone = `0244${digits}`;
const intlPhone = `+233244${digits}`;
const maskPhone = (p) => `${p.slice(0, p.startsWith("+") ? 7 : 4)}****${p.slice(-2)}`;

const results = [];

async function postJson(path, body, { ip = runIp, timeoutMs = 25_000 } = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-For": ip,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

async function runCheck(name, fn) {
  const start = Date.now();
  try {
    const detail = await fn();
    results.push({ name, pass: true, ms: Date.now() - start, detail });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    results.push({ name, pass: false, ms: Date.now() - start, detail: message });
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function printTable(rows) {
  const cols = [
    { key: "idx", label: "#", width: 2 },
    { key: "status", label: "Status", width: 6 },
    { key: "name", label: "Check", width: 42 },
    { key: "ms", label: "Time", width: 7 },
    { key: "detail", label: "Details", width: 52 },
  ];

  const formatted = rows.map((r, i) => ({
    idx: String(i + 1),
    status: r.pass ? "PASS" : "FAIL",
    name: r.name,
    ms: `${r.ms}ms`,
    detail: r.detail,
  }));

  for (const c of cols) {
    for (const r of formatted) {
      c.width = Math.max(c.width, r[c.key].length);
    }
  }

  const sep = `+${cols.map((c) => "-".repeat(c.width + 2)).join("+")}+`;
  const line = (obj) => `| ${cols.map((c) => obj[c.key].padEnd(c.width)).join(" | ")} |`;

  console.log(`\nSmoke test target: ${BASE_URL}`);
  console.log(sep);
  console.log(line(Object.fromEntries(cols.map((c) => [c.key, c.label]))));
  console.log(sep);
  for (const r of formatted) console.log(line(r));
  console.log(sep);

  const passed = rows.filter((r) => r.pass).length;
  console.log(`Summary: ${passed}/${rows.length} checks passed.\n`);
}

async function main() {
  let capturedLeadId = null;

  // (1) POST a new lead to /api/public/capture using local Ghana format ("0244XXXXXX")
  await runCheck("1. Capture: POST new lead (0244...)", async () => {
    const { status, json } = await postJson("/api/public/capture", {
      name: "Smoke Test Buyer",
      phone: localPhone,
      location: "Accra",
      source: "website_form",
      interest: "1L raw honey bottle",
      message: "Smoke test initial submission",
    });
    assert(status === 200, `Expected HTTP 200, got ${status} (${JSON.stringify(json)})`);
    assert(json?.ok === true, `Expected ok:true, got ${JSON.stringify(json)}`);
    assert(typeof json.id === "string" && json.id.length > 0, "Missing lead id in response");
    assert(json.isNew === true, `Expected isNew:true for fresh phone ${maskPhone(localPhone)}, got ${json.isNew}`);
    capturedLeadId = json.id;
    return `200 ok · id=${capturedLeadId.slice(0, 8)}… · isNew=true (${maskPhone(localPhone)})`;
  });

  // (2) POST the same phone in international format ("+233244XXXXXX") and assert MERGE
  await runCheck("2. Capture: same phone (+233244...) merges", async () => {
    assert(capturedLeadId, "Skipped/failed because check 1 did not return a lead id");
    const { status, json } = await postJson("/api/public/capture", {
      name: "Smoke Test Buyer Repeat",
      phone: intlPhone,
      source: "website_form",
      interest: "2.5L gallon",
      message: "Smoke test duplicate format submission",
    });
    assert(status === 200, `Expected HTTP 200, got ${status} (${JSON.stringify(json)})`);
    assert(json?.ok === true, `Expected ok:true, got ${JSON.stringify(json)}`);
    assert(json.isNew === false, `Expected isNew:false (merged), got isNew:${json.isNew}`);
    assert(
      json.id === capturedLeadId,
      `Expected merged id ${capturedLeadId}, got different id ${json.id} (duplicate created)`
    );
    return `200 ok · merged id=${json.id.slice(0, 8)}… · isNew=false (${maskPhone(intlPhone)})`;
  });

  // (3) Send two HoneyBot messages in the same session and assert real replies
  const sessionId = `smoke_${Date.now()}_${randomInt(1000, 9999)}`;

  await runCheck("3a. HoneyBot: message 1 returns reply", async () => {
    const { status, json } = await postJson("/api/public/bot", {
      session_id: sessionId,
      message: "Hello! How much is your 1L raw honey bottle?",
      page_url: "https://thehoneypalaceafrica.com/shop",
    });
    assert(status === 200, `Expected HTTP 200, got ${status} (${JSON.stringify(json)})`);
    assert(typeof json?.reply === "string" && json.reply.trim().length > 0, "Empty HoneyBot reply");
    assert(
      !json.reply.startsWith(BOT_FALLBACK_PREFIX),
      "Received Gemini fallback error reply (check GEMINI_API_KEY)"
    );
    const preview = json.reply.replace(/\s+/g, " ").trim().slice(0, 48);
    return `200 ok · "${preview}${json.reply.length > 48 ? "…" : ""}"`;
  });

  await runCheck("3b. HoneyBot: message 2 returns reply", async () => {
    const { status, json } = await postJson("/api/public/bot", {
      session_id: sessionId,
      message: "Is your honey Ghana FDA and Halal certified, and do you deliver in Accra?",
      page_url: "https://thehoneypalaceafrica.com/shop",
    });
    assert(status === 200, `Expected HTTP 200, got ${status} (${JSON.stringify(json)})`);
    assert(typeof json?.reply === "string" && json.reply.trim().length > 0, "Empty HoneyBot reply");
    assert(
      !json.reply.startsWith(BOT_FALLBACK_PREFIX),
      "Received Gemini fallback error reply (check GEMINI_API_KEY)"
    );
    const preview = json.reply.replace(/\s+/g, " ").trim().slice(0, 48);
    return `200 ok · "${preview}${json.reply.length > 48 ? "…" : ""}"`;
  });

  // (4a) Bad input rejected with HTTP 400 on both public endpoints
  await runCheck("4a. Capture: bad input rejected (400)", async () => {
    const { status, json } = await postJson(
      "/api/public/capture",
      { source: "not_a_valid_source", name: 12345 },
      { timeoutMs: 10_000 }
    );
    assert(status === 400, `Expected HTTP 400, got ${status} (${JSON.stringify(json)})`);
    return `400 rejected · ${json?.error || "Invalid input"}`;
  });

  await runCheck("4b. HoneyBot: bad input rejected (400)", async () => {
    const { status, json } = await postJson(
      "/api/public/bot",
      { session_id: "short", message: "" },
      { timeoutMs: 10_000 }
    );
    assert(status === 400, `Expected HTTP 400, got ${status} (${JSON.stringify(json)})`);
    return `400 rejected · ${json?.error || "Invalid input"}`;
  });

  // (4b) Flood requests rate-limited with HTTP 429 on both public endpoints
  // Uses invalid payloads because rateLimit() runs before schema validation,
  // avoiding junk DB records and unnecessary Gemini calls during flood checks.
  await runCheck("4c. Capture: flood rate-limited (429)", async () => {
    let hit429At = 0;
    let lastStatus = 0;
    for (let i = 1; i <= 15; i++) {
      const { status } = await postJson(
        "/api/public/capture",
        { source: "invalid_flood_probe" },
        { ip: floodIp, timeoutMs: 10_000 }
      );
      lastStatus = status;
      if (status === 429) {
        hit429At = i;
        break;
      }
    }
    assert(hit429At > 0, `Expected HTTP 429 within 15 requests, last status was ${lastStatus}`);
    return `429 triggered on request #${hit429At}`;
  });

  await runCheck("4d. HoneyBot: flood rate-limited (429)", async () => {
    let hit429At = 0;
    let lastStatus = 0;
    for (let i = 1; i <= 25; i++) {
      const { status } = await postJson(
        "/api/public/bot",
        { session_id: "short", message: "" },
        { ip: floodIp, timeoutMs: 10_000 }
      );
      lastStatus = status;
      if (status === 429) {
        hit429At = i;
        break;
      }
    }
    assert(hit429At > 0, `Expected HTTP 429 within 25 requests, last status was ${lastStatus}`);
    return `429 triggered on request #${hit429At}`;
  });

  printTable(results);
  const allPassed = results.every((r) => r.pass);
  process.exit(allPassed ? 0 : 1);
}

main().catch((err) => {
  console.error("Smoke runner crashed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
