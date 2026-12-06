// palette: Ctrl K opens the command palette, typing filters the rows, Escape
// closes it, and Ctrl Shift P opens the palette focused on session modes.
//
// Requires a running desktop app with a reachable ACP leader (see
// e2e/README.md); the palette has no commands until a session exists.

import { connect, MODIFIER, sleep } from "../lib/cdp.mjs";
import {
  ensure,
  newSession,
  safeScreenshot,
  setInputValue,
  waitReady,
} from "../lib/app.mjs";
import { createReporter } from "../lib/report.mjs";

const report = createReporter("palette");

const ROWS_EXPRESSION =
  "(function(){return Array.from(document.querySelectorAll(\".palette-row\")).map(function(row){" +
  "var label=row.querySelector(\".palette-row-label\");" +
  "return {label:label?label.innerText.trim():(row.innerText||\"\").trim()," +
  "text:(row.innerText||\"\").replace(/\\s+/g,\" \").trim()};});})()";

let cdp = null;

try {
  cdp = await connect();

  await report.check("ready", async () => {
    await waitReady(cdp, 60000);
    await newSession(cdp);
  });

  await report.check("ctrl-k-opens", async () => {
    await cdp.pressKey("k", MODIFIER.ctrl);
    await cdp.waitFor("document.querySelector(\".palette\") !== null", 10000, 100);
    const groups = await cdp.evaluate(
      "(function(){return Array.from(document.querySelectorAll(\".palette-group-label\")).map(function(el){return el.innerText.trim();});})()",
    );
    report.info("groups", JSON.stringify(groups).slice(0, 300));
    await safeScreenshot(cdp, "palette-open");
  });

  await report.check("palette-content", async () => {
    const rows = await cdp.evaluate(ROWS_EXPRESSION);
    ensure(Array.isArray(rows) && rows.length > 0, "palette has no rows");
    report.info("rows", String(rows.length));
    report.info(
      "row-labels",
      rows
        .slice(0, 6)
        .map((row) => row.label)
        .join(" | ")
        .slice(0, 400),
    );
  });

  await report.check("filter", async () => {
    const rows = await cdp.evaluate(ROWS_EXPRESSION);
    ensure(Array.isArray(rows) && rows.length > 0, "palette has no rows to filter");
    const label = String(rows[0].label || rows[0].text);
    const token = label.replace(/[^a-zA-Z0-9 ]/g, " ").trim().split(/\s+/)[0] || "";
    ensure(token.length > 1, "could not derive a filter token from " + JSON.stringify(label));
    await setInputValue(cdp, ".palette-input", token.toLowerCase());
    await sleep(250);
    const filtered = await cdp.evaluate(ROWS_EXPRESSION);
    ensure(Array.isArray(filtered) && filtered.length > 0, "filtering by " + JSON.stringify(token) + " returned no rows");
    const query = token.toLowerCase();
    const offending = filtered.filter((row) => !row.text.toLowerCase().includes(query));
    ensure(offending.length === 0, "rows not matching filter: " + JSON.stringify(offending.map((row) => row.text)));
    report.info("filter-token", token);
    report.info("filtered-rows", String(filtered.length));
  });

  await report.check("escape-closes", async () => {
    await cdp.pressKey("Escape");
    await cdp.waitFor("document.querySelector(\".palette\") === null", 8000, 100);
  });

  await report.check("ctrl-shift-p-modes", async () => {
    await cdp.pressKey("P", MODIFIER.ctrl | MODIFIER.shift);
    await cdp.waitFor("document.querySelector(\".palette\") !== null", 10000, 100);
  });

  await report.check("mode-pick-closes", async () => {
    const rows = await cdp.evaluate(ROWS_EXPRESSION);
    if (!Array.isArray(rows) || rows.length === 0) {
      report.skip("mode-pick-closes", "mode palette has no rows (session offers no modes)");
      return;
    }
    let index = rows.findIndex((row) => /plan/i.test(row.label || row.text));
    if (index < 0) {
      index = 0;
    }
    const clicked = await cdp.evaluate(
      "(function(){var rows=document.querySelectorAll(\".palette-row\");" +
        "var row=rows[" + String(index) + "];" +
        "if(!row) return false; row.click(); return true;})()",
    );
    ensure(clicked, "could not click palette row index " + index);
    report.info("mode-row", rows[index].label);
    await cdp.waitFor("document.querySelector(\".palette\") === null", 8000, 100);
  });
} catch (err) {
  report.fatal(err);
} finally {
  if (cdp) {
    cdp.close();
  }
  report.finish();
}
