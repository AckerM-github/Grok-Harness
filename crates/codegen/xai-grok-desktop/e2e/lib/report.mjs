// Machine-readable marker reporter shared by every e2e scenario.
//
// Marker format (one line per event, stable and greppable):
//   PASS <scenario> <check>
//   FAIL <scenario> <check> : <detail>
//   SKIP <scenario> <check> : <reason>
//   INFO <scenario> <key> <value>
//   RESULT <scenario> PASS|FAIL
//
// e2e/run.mjs parses these lines to build its summary table. Scenarios exit
// non-zero when any PASS/FAIL check failed (RESULT FAIL).

function oneLine(value) {
  const text = String(value === undefined || value === null ? "" : value);
  return text.replace(/[\r\n\t]+/g, " | ").replace(/\s{2,}/g, " ").slice(0, 1200);
}

function normalizeCheck(name) {
  return String(name).trim().replace(/\s+/g, "-");
}

export class Reporter {
  constructor(scenario) {
    this.scenario = String(scenario).trim();
    if (!/^[a-z0-9-]+$/.test(this.scenario)) {
      throw new Error("invalid scenario name " + JSON.stringify(scenario));
    }
    this.checks = [];
    this.failures = [];
    this.skips = [];
    this.finished = false;
  }

  pass(check) {
    const name = normalizeCheck(check);
    this.checks.push({ name, status: "PASS" });
    console.log("PASS " + this.scenario + " " + name);
    return true;
  }

  fail(check, detail) {
    const name = normalizeCheck(check);
    const message = oneLine(detail === undefined ? "check failed" : detail);
    this.checks.push({ name, status: "FAIL" });
    this.failures.push(name);
    console.log("FAIL " + this.scenario + " " + name + " : " + message);
    return false;
  }

  skip(check, reason) {
    const name = normalizeCheck(check);
    this.checks.push({ name, status: "SKIP" });
    this.skips.push(name);
    console.log("SKIP " + this.scenario + " " + name + " : " + oneLine(reason));
    return false;
  }

  info(key, value) {
    console.log(
      "INFO " + this.scenario + " " + normalizeCheck(key) + " " + oneLine(value),
    );
  }

  // Run one named check; a failed check is reported and rethrown so the
  // scenario stops at the first broken assumption.
  async check(name, fn) {
    try {
      await fn();
      this.pass(name);
      return true;
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      this.fail(name, message);
      throw err;
    }
  }

  fatal(err) {
    const message = err && err.message ? err.message : String(err);
    return this.fail("fatal", message);
  }

  finish() {
    if (this.finished) {
      return this.failures.length > 0;
    }
    this.finished = true;
    const failed = this.failures.length > 0;
    console.log("RESULT " + this.scenario + " " + (failed ? "FAIL" : "PASS"));
    if (failed) {
      process.exitCode = 1;
    }
    return failed;
  }
}

export function createReporter(scenario) {
  return new Reporter(scenario);
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
