#!/usr/bin/env node
// e2e/run.mjs: run every CDP e2e scenario against an ALREADY RUNNING desktop
// app, print a summary table and exit non-zero when any scenario fails.
//
// This runner never starts or stops the app and never touches port 9222 by
// itself; each scenario child process connects over CDP. Start the app first,
// exactly as described in e2e/README.md.
//
// Usage:
//   node e2e/run.mjs
//   node e2e/run.mjs --only sessions,palette
//   CDP_PORT=9333 node e2e/run.mjs
//
// Marker grammar parsed from each scenario's stdout (see lib/report.mjs):
//   PASS <scenario> <check>
//   FAIL <scenario> <check> : <detail>
//   SKIP <scenario> <check> : <reason>
//   INFO <scenario> <key> <value>
//   RESULT <scenario> PASS|FAIL

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { DEFAULT_CDP_PORT, connect, defaultPort, sleep } from "./lib/cdp.mjs";

const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));

const SCENARIOS = [
  { name: "sessions", file: "scenarios/sessions.mjs", timeoutMs: 180000 },
  { name: "palette", file: "scenarios/palette.mjs", timeoutMs: 180000 },
  { name: "permissions", file: "scenarios/permissions.mjs", timeoutMs: 240000 },
  { name: "terminal", file: "scenarios/terminal.mjs", timeoutMs: 240000 },
  { name: "effort", file: "scenarios/effort.mjs", timeoutMs: 180000 },
  { name: "search-rename-delete", file: "scenarios/search-rename-delete.mjs", timeoutMs: 240000 },
  { name: "reload-race", file: "scenarios/reload-race.mjs", timeoutMs: 180000 },
];

// The chrome copy is bilingual now, so the scenarios pin the UI to English
// before they run and assert on English labels (plus the data-* hooks).
const LANG_STORAGE_KEY = "grok.desktop.lang";

async function pinUiLanguage(port) {
  const cdp = await connect(port);
  try {
    const stored = await cdp.evaluate(
      "localStorage.getItem(" + JSON.stringify(LANG_STORAGE_KEY) + ")",
    );
    if (stored === "en") {
      return "already English";
    }
    await cdp.evaluate(
      "localStorage.setItem(" + JSON.stringify(LANG_STORAGE_KEY) + ", \"en\")",
    );
    await cdp.reload();
    await sleep(800);
    return "was " + JSON.stringify(stored) + ", reloaded in English";
  } finally {
    cdp.close();
  }
}

const USAGE = [
  "Usage: node e2e/run.mjs [--only scenario1,scenario2] [--help]",
  "",
  "Runs the e2e scenarios sequentially against a running desktop app.",
  "The CDP port comes from CDP_PORT (default " + DEFAULT_CDP_PORT + ").",
  "",
  "Available scenarios:",
  ...SCENARIOS.map((scenario) => "  " + scenario.name.padEnd(20, " ") + scenario.file),
].join("\n");

function usageError(message) {
  process.stderr.write("error: " + message + "\n\n" + USAGE + "\n");
  process.exit(2);
}

function parseArgs(argv) {
  const options = { only: null, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--only") {
      const value = argv[index + 1];
      if (value === undefined) {
        usageError("--only needs a comma separated scenario list");
      }
      options.only = value;
      index += 1;
    } else if (arg.startsWith("--only=")) {
      options.only = arg.slice("--only=".length);
    } else {
      usageError("unknown argument " + JSON.stringify(arg));
    }
  }
  if (options.only !== null) {
    const known = new Set(SCENARIOS.map((scenario) => scenario.name));
    const names = String(options.only)
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
    if (names.length === 0) {
      usageError("--only needs at least one scenario name");
    }
    for (const name of names) {
      if (!known.has(name)) {
        usageError("unknown scenario " + JSON.stringify(name) + "; known: " + [...known].join(", "));
      }
    }
    options.only = names;
  }
  return options;
}

function parseMarker(line) {
  const match = /^(PASS|FAIL|SKIP|RESULT)\s+(\S+)\s+(.*)$/.exec(line);
  if (!match) {
    return null;
  }
  return { kind: match[1], scenario: match[2], detail: match[3].trim() };
}

function runScenario(scenario, port) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const counts = { pass: 0, fail: 0, skip: 0, checks: 0 };
    let result = null;
    let timedOut = false;
    let stdoutBuffer = "";
    let stderrBuffer = "";

    const child = spawn(process.execPath, [path.join(E2E_DIR, scenario.file)], {
      cwd: E2E_DIR,
      env: { ...process.env, CDP_PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, scenario.timeoutMs);

    function handleLine(line) {
      if (line.trim().length === 0) {
        return;
      }
      const marker = parseMarker(line);
      if (marker !== null) {
        if (marker.kind === "RESULT") {
          result = marker.detail.toUpperCase();
        } else {
          counts.checks += 1;
          counts[marker.kind.toLowerCase()] += 1;
        }
      }
      process.stdout.write("  " + line + "\n");
    }

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdoutBuffer += chunk;
      let newline = stdoutBuffer.indexOf("\n");
      while (newline >= 0) {
        const line = stdoutBuffer.slice(0, newline).replace(/\r$/, "");
        stdoutBuffer = stdoutBuffer.slice(newline + 1);
        handleLine(line);
        newline = stdoutBuffer.indexOf("\n");
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderrBuffer += chunk;
      let newline = stderrBuffer.indexOf("\n");
      while (newline >= 0) {
        const line = stderrBuffer.slice(0, newline).replace(/\r$/, "");
        stderrBuffer = stderrBuffer.slice(newline + 1);
        if (line.trim().length > 0) {
          process.stderr.write("  [stderr] " + line + "\n");
        }
        newline = stderrBuffer.indexOf("\n");
      }
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({
        name: scenario.name,
        counts,
        result: "FAIL",
        seconds: (Date.now() - startedAt) / 1000,
        reason: "could not spawn scenario: " + err.message,
      });
    });

    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (stdoutBuffer.trim().length > 0) {
        handleLine(stdoutBuffer.replace(/\r$/, ""));
      }
      if (stderrBuffer.trim().length > 0) {
        process.stderr.write("  [stderr] " + stderrBuffer.trim() + "\n");
      }
      const seconds = (Date.now() - startedAt) / 1000;
      let passed = false;
      let reason = "";
      if (timedOut) {
        reason = "timed out after " + scenario.timeoutMs + "ms";
      } else if (counts.fail > 0 || result === "FAIL") {
        reason = counts.fail + " failed check(s)";
      } else if (code !== 0) {
        reason = "scenario exited with code " + String(code) + (signal ? " (" + signal + ")" : "");
      } else if (result === null) {
        reason = "scenario produced no RESULT marker";
      } else {
        passed = true;
      }
      resolve({
        name: scenario.name,
        counts,
        result: passed ? "PASS" : "FAIL",
        seconds,
        reason,
      });
    });
  });
}

function printSummary(results, port) {
  const nameWidth = Math.max(
    "scenario".length,
    ...SCENARIOS.map((scenario) => scenario.name.length),
  );
  const header = [
    "scenario".padEnd(nameWidth, " "),
    "checks".padStart(6, " "),
    "pass".padStart(5, " "),
    "fail".padStart(5, " "),
    "skip".padStart(5, " "),
    "result".padStart(6, " "),
    "seconds".padStart(8, " "),
  ].join("  ");
  const total = { checks: 0, pass: 0, fail: 0, skip: 0, scenarios: results.length, failed: 0 };
  process.stdout.write("\n");
  process.stdout.write("=== grok desktop e2e summary (CDP port " + port + ") ===\n");
  process.stdout.write(header + "\n");
  process.stdout.write("-".repeat(header.length) + "\n");
  for (const result of results) {
    total.checks += result.counts.checks;
    total.pass += result.counts.pass;
    total.fail += result.counts.fail;
    total.skip += result.counts.skip;
    if (result.result !== "PASS") {
      total.failed += 1;
    }
    process.stdout.write(
      [
        result.name.padEnd(nameWidth, " "),
        String(result.counts.checks).padStart(6, " "),
        String(result.counts.pass).padStart(5, " "),
        String(result.counts.fail).padStart(5, " "),
        String(result.counts.skip).padStart(5, " "),
        result.result.padStart(6, " "),
        result.seconds.toFixed(1).padStart(8, " "),
      ].join("  ") + "\n",
    );
  }
  process.stdout.write("-".repeat(header.length) + "\n");
  process.stdout.write(
    [
      "total".padEnd(nameWidth, " "),
      String(total.checks).padStart(6, " "),
      String(total.pass).padStart(5, " "),
      String(total.fail).padStart(5, " "),
      String(total.skip).padStart(5, " "),
      (total.failed === 0 ? "PASS" : "FAIL").padStart(6, " "),
      "",
    ].join("  ") + "\n",
  );
  for (const result of results) {
    if (result.result !== "PASS") {
      process.stdout.write("  " + result.name + ": " + result.reason + "\n");
    }
  }
  process.stdout.write("\n");
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(USAGE + "\n");
    return;
  }

  const port = defaultPort();
  const selected = options.only === null
    ? SCENARIOS
    : SCENARIOS.filter((scenario) => options.only.includes(scenario.name));

  process.stdout.write(
    "Running " + selected.length + " scenario(s) against CDP port " + port +
      " (http://127.0.0.1:" + port + "/json/list).\n",
  );
  process.stdout.write("The app must already be running; see e2e/README.md.\n");

  try {
    process.stdout.write("UI language pinned: " + (await pinUiLanguage(port)) + "\n\n");
  } catch (err) {
    process.stdout.write(
      "warning: could not pin the UI language (" +
        (err && err.message ? err.message : String(err)) +
        "); scenarios rely on the data-* hooks and English copy.\n\n",
    );
  }

  const results = [];
  for (const scenario of selected) {
    process.stdout.write("--- " + scenario.name + " ---\n");
    const result = await runScenario(scenario, port);
    results.push(result);
    process.stdout.write(
      "--- " + scenario.name + ": " + result.result +
        " (" + result.counts.fail + " fail, " + result.counts.skip + " skip, " +
        result.seconds.toFixed(1) + "s)" +
        (result.reason ? " - " + result.reason : "") + "\n\n",
    );
  }

  printSummary(results, port);

  const failed = results.filter((result) => result.result !== "PASS").length;
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((err) => {
  process.stderr.write("fatal: " + (err && err.stack ? err.stack : String(err)) + "\n");
  process.exitCode = 1;
});
