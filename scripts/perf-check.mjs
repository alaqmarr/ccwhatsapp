#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

function parseArgs(argv) {
  let baseUrl = process.env.PERF_BASE_URL || `http://127.0.0.1:${process.env.PORT || "3007"}`;
  let jsonOut = path.join(process.cwd(), "logs", "last-perf-check.json");
  let writeJson = true;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--base-url" && argv[i + 1]) {
      baseUrl = argv[++i];
    } else if (arg === "--json-out" && argv[i + 1]) {
      jsonOut = argv[++i];
    } else if (arg === "--no-write") {
      writeJson = false;
    }
  }

  return {
    baseUrl: baseUrl.replace(/\/+$/, ""),
    jsonOut,
    writeJson,
  };
}

const READ_ONLY_TARGETS = [
  {
    name: "Go Health (/api/version)",
    method: "GET",
    path: "/api/version",
    warmup: 5,
    requests: 100,
    concurrency: 10,
    expectedStatuses: [200],
    warnP95Ms: 150,
  },
  {
    name: "Go + Postgres Read (/api/tracking/lookup)",
    method: "GET",
    path: "/api/tracking/lookup?order=__perf_check_nonexistent__",
    warmup: 5,
    requests: 40,
    concurrency: 8,
    expectedStatuses: [200],
    warnP95Ms: 300,
  },
  {
    name: "Next.js SSR (/login)",
    method: "GET",
    path: "/login",
    warmup: 3,
    requests: 20,
    concurrency: 5,
    expectedStatuses: [200, 307],
    redirect: "manual",
    warnP95Ms: 500,
  },
  {
    name: "Go Auth Guard (/api/dashboard)",
    method: "GET",
    path: "/api/dashboard",
    warmup: 2,
    requests: 12,
    concurrency: 4,
    expectedStatuses: [401, 403],
    warnP95Ms: 100,
  },
  {
    name: "Go Auth Guard (/api/conversations)",
    method: "GET",
    path: "/api/conversations",
    warmup: 2,
    requests: 12,
    concurrency: 4,
    expectedStatuses: [401, 403],
    warnP95Ms: 100,
  },
  {
    name: "Go Auth Guard (/api/contacts)",
    method: "GET",
    path: "/api/contacts",
    warmup: 2,
    requests: 12,
    concurrency: 4,
    expectedStatuses: [401, 403],
    warnP95Ms: 100,
  },
  {
    name: "Go Auth Guard (/api/analytics)",
    method: "GET",
    path: "/api/analytics",
    warmup: 2,
    requests: 12,
    concurrency: 4,
    expectedStatuses: [401, 403],
    warnP95Ms: 100,
  },
];

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function round1(val) {
  return Math.round(val * 10) / 10;
}

async function timedGet(url, expectedStatuses, redirectMode = "follow") {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  const t0 = performance.now();
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { "cache-control": "no-cache" },
      redirect: redirectMode,
      signal: controller.signal,
    });
    await res.arrayBuffer();
    const ms = performance.now() - t0;
    const status = res.status;
    const ok = expectedStatuses.includes(status) && status < 500;
    return { ok, status, ms, error: ok ? null : `HTTP ${status}` };
  } catch (err) {
    const ms = performance.now() - t0;
    return {
      ok: false,
      status: 0,
      ms,
      error: err instanceof Error ? err.message : "Network error",
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function runTarget(baseUrl, target) {
  if (String(target.method || "").toUpperCase() !== "GET") {
    throw new Error(`Unsafe non-GET method configured for ${target.name}`);
  }
  const fullUrl = `${baseUrl}${target.path}`;

  for (let i = 0; i < target.warmup; i++) {
    await timedGet(fullUrl, target.expectedStatuses, target.redirect || "follow");
  }

  const durations = [];
  const statusHistogram = {};
  let errorCount = 0;
  let lastError = "";
  let cursor = 0;

  const tStart = performance.now();
  const workerCount = Math.min(target.concurrency, target.requests);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= target.requests) break;
        const sample = await timedGet(
          fullUrl,
          target.expectedStatuses,
          target.redirect || "follow"
        );
        durations.push(sample.ms);
        const sKey = String(sample.status);
        statusHistogram[sKey] = (statusHistogram[sKey] || 0) + 1;
        if (!sample.ok) {
          errorCount++;
          lastError = sample.error || `HTTP ${sample.status}`;
        }
      }
    })
  );
  const totalMs = Math.max(1, performance.now() - tStart);

  durations.sort((a, b) => a - b);
  const p50Ms = round1(percentile(durations, 50));
  const p95Ms = round1(percentile(durations, 95));
  const p99Ms = round1(percentile(durations, 99));
  const maxMs = round1(durations[durations.length - 1] || 0);
  const reqPerSec = Math.round((target.requests * 1000) / totalMs);
  const slowWarn = p95Ms > target.warnP95Ms;

  return {
    name: target.name,
    path: target.path,
    requests: target.requests,
    concurrency: workerCount,
    reqPerSec,
    p50Ms,
    p95Ms,
    p99Ms,
    maxMs,
    warnP95Ms: target.warnP95Ms,
    slowWarn,
    errorCount,
    lastError,
    statusHistogram,
  };
}

function loadPreviousSnapshot(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && Array.isArray(parsed.results) ? parsed : null;
  } catch {
    return null;
  }
}

async function main() {
  const { baseUrl, jsonOut, writeJson } = parseArgs(process.argv.slice(2));
  const prevSnapshot = writeJson ? loadPreviousSnapshot(jsonOut) : null;
  const prevByName = new Map();
  if (prevSnapshot) {
    for (const row of prevSnapshot.results) {
      prevByName.set(row.name, row);
    }
  }

  console.log("----------------------------------------------------------------------");
  console.log(`Read-Only Performance Check (${baseUrl})`);
  console.log("Mode: HTTP GET only | Zero dummy records created | Zero data modified");
  console.log("----------------------------------------------------------------------");

  const results = [];
  let totalErrors = 0;

  for (const target of READ_ONLY_TARGETS) {
    const res = await runTarget(baseUrl, target);
    results.push(res);
    totalErrors += res.errorCount;

    const prev = prevByName.get(res.name);
    let deltaText = "";
    if (prev && typeof prev.p95Ms === "number") {
      const diff = round1(res.p95Ms - prev.p95Ms);
      deltaText = diff >= 0 ? ` (+${diff}ms vs prev)` : ` (${diff}ms vs prev)`;
    }

    const statusBadge =
      res.errorCount > 0 ? "FAIL" : res.slowWarn ? "WARN" : "PASS";
    console.log(
      `[${statusBadge}] ${res.name.padEnd(40)} ${String(res.reqPerSec).padStart(5)} req/s | p50 ${String(res.p50Ms).padStart(5)}ms | p95 ${String(res.p95Ms).padStart(5)}ms${deltaText} | max ${res.maxMs}ms | err ${res.errorCount}`
    );
    if (res.errorCount > 0 && res.lastError) {
      console.log(`       Last error: ${res.lastError} (statuses: ${JSON.stringify(res.statusHistogram)})`);
    }
  }

  const summary = {
    checkedAt: new Date().toISOString(),
    baseUrl,
    readOnly: true,
    totalErrors,
    results,
  };

  if (writeJson) {
    try {
      fs.mkdirSync(path.dirname(jsonOut), { recursive: true });
      fs.writeFileSync(jsonOut, JSON.stringify(summary, null, 2) + "\n", "utf8");
    } catch {
      // Ignore write failures if logs directory is read-only
    }
  }

  console.log("----------------------------------------------------------------------");
  console.log("Read-only GET check complete: 0 dummy records created, 0 data modified.");
  if (totalErrors > 0) {
    console.log(`RESULT: ${totalErrors} unexpected request error(s) detected.`);
    process.exit(1);
  }
  console.log("RESULT: All read-only endpoints answered cleanly.");
}

main().catch((err) => {
  console.error("Performance check error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
