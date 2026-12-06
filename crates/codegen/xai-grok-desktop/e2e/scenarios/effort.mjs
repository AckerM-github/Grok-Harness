// effort: the reasoning-effort chip appears when the model publishes a
// reasoning_effort config option, opening it lists the options, selecting one
// updates the chip label, and the choice survives a webview reload.
//
// Skips (and still passes) when the model publishes no reasoning-effort option,
// e.g. a mock config without reasoning_efforts. See e2e/README.md. Env:
//   E2E_EFFORT_TARGET - preferred option label (default "Low")

import { connect, sleep } from "../lib/cdp.mjs";
import { ensure, newSession, reloadApp, safeScreenshot, waitReady } from "../lib/app.mjs";
import { createReporter } from "../lib/report.mjs";

const report = createReporter("effort");
const preferred = process.env.E2E_EFFORT_TARGET || "Low";

const CHIP_LABEL =
  "(function(){var chip=document.querySelector('button[title=\"Reasoning effort\"]');" +
  "return chip?chip.innerText.trim():null;})()";

function menuLabelsExpression() {
  return (
    "(function(){var menu=document.querySelector('.model-menu[aria-label=\"Reasoning effort\"]');" +
    "if(!menu) return null;" +
    "return Array.from(menu.querySelectorAll('.model-row')).map(function(row){" +
    "var name=row.querySelector('.model-row-name');" +
    "return name?name.innerText.trim():row.innerText.trim();});})()"
  );
}

function chipIsExpression(label) {
  return (
    "(function(){var chip=document.querySelector('button[title=\"Reasoning effort\"]');" +
    "return !!chip && chip.innerText.trim()===" + JSON.stringify(label) + ";})()"
  );
}

let cdp = null;
let hasChip = false;
let selectedLabel = null;

try {
  cdp = await connect();

  await report.check("ready", async () => {
    await waitReady(cdp, 60000);
    await newSession(cdp);
  });

  try {
    await cdp.waitFor(CHIP_LABEL + " !== null", 30000, 250);
    hasChip = true;
  } catch {
    hasChip = false;
  }

  if (!hasChip) {
    report.skip("chip-appears", "no reasoning effort chip: model/leader did not publish reasoning_effort");
    report.skip("menu-options", "no reasoning effort chip");
    report.skip("switch-updates-chip", "no reasoning effort chip");
    report.skip("persists-after-reload", "no reasoning effort chip");
    report.info("chip", "absent");
  } else {
    report.pass("chip-appears");
    report.info("chip-label", String(await cdp.evaluate(CHIP_LABEL)));

    await report.check("menu-options", async () => {
      await cdp.click('button[title="Reasoning effort"]');
      await cdp.waitFor(menuLabelsExpression() + " !== null", 10000, 100);
      const labels = await cdp.evaluate(menuLabelsExpression());
      ensure(Array.isArray(labels) && labels.length >= 2, "effort menu lists fewer than 2 options: " + JSON.stringify(labels));
      report.info("menu-options", labels.join(","));
      await safeScreenshot(cdp, "effort-menu");
    });

    await report.check("switch-updates-chip", async () => {
      const current = String(await cdp.evaluate(CHIP_LABEL));
      const labels = await cdp.evaluate(menuLabelsExpression());
      ensure(Array.isArray(labels) && labels.length > 0, "no effort options are listed");
      let targetIndex = labels.findIndex((label) => label.toLowerCase() === preferred.toLowerCase());
      if (targetIndex < 0) {
        targetIndex = labels.findIndex((label) => label !== current);
      }
      ensure(targetIndex >= 0, "no effort option differs from the current value " + JSON.stringify(current));
      const target = labels[targetIndex];
      const clicked = await cdp.evaluate(
        "(function(){var menu=document.querySelector('.model-menu[aria-label=\"Reasoning effort\"]');" +
          "if(!menu) return false;" +
          "var row=menu.querySelectorAll('.model-row')[" + String(targetIndex) + "];" +
          "if(!row) return false; row.click(); return true;})()",
      );
      ensure(clicked, "could not click effort option " + JSON.stringify(target));
      await cdp.waitFor(chipIsExpression(target), 15000, 150);
      selectedLabel = target;
      report.info("selected", target);
      ensure(
        String((await cdp.evaluate(CHIP_LABEL))).trim() === String(target).trim(),
        "chip label did not change to " + JSON.stringify(target),
      );
    });

    await report.check("persists-after-reload", async () => {
      ensure(selectedLabel !== null, "no effort option was selected before reload");
      await reloadApp(cdp);
      await cdp.waitFor(chipIsExpression(selectedLabel), 30000, 250);
      report.info("chip-label-after-reload", String(await cdp.evaluate(CHIP_LABEL)));
      await safeScreenshot(cdp, "effort-after-reload");
    });
  }
} catch (err) {
  report.fatal(err);
} finally {
  if (cdp) {
    cdp.close();
  }
  report.finish();
}
