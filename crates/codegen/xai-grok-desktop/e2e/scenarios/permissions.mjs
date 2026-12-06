// permissions: a tool call raises a permission card, clicking "Allow once"
// resolves it, the card shows a resolved note, and the turn completes.
//
// The mock model must answer with a run_terminal_command tool call; the prompt
// defaults to one containing the literal token "run_command" because that is
// how .tmp/mock-model-tool.cjs is triggered. See e2e/README.md. Env:
//   E2E_PERMISSION_PROMPT       - first prompt (must trigger the tool call)
//   E2E_EXPECT_PERMISSION_NOTE  - optional exact expected note text
//   E2E_SECOND_CARD=1           - also verify a second prompt opens a new card
//   E2E_SECOND_PERMISSION_PROMPT- second prompt (default below)

import { connect, sleep } from "../lib/cdp.mjs";
import {
  assistantGroupCount,
  clickAllowOnce,
  ensure,
  hasText,
  newSession,
  openPermissionCount,
  permissionCardInfo,
  permissionNote,
  safeScreenshot,
  sendPrompt,
  waitPermissionCard,
  waitPermissionHandled,
  waitReady,
  waitTurnDone,
} from "../lib/app.mjs";
import { createReporter } from "../lib/report.mjs";

const report = createReporter("permissions");
const prompt =
  process.env.E2E_PERMISSION_PROMPT ||
  "Use the terminal tool with run_command to create the directory D:/dshworkspace/perm-once-a";
const expectedNote = process.env.E2E_EXPECT_PERMISSION_NOTE || "";
const secondEnabled = process.env.E2E_SECOND_CARD === "1";
const secondPrompt =
  process.env.E2E_SECOND_PERMISSION_PROMPT ||
  "Use the terminal tool with run_command to create the directory D:/dshworkspace/perm-once-b";

let cdp = null;

try {
  cdp = await connect();

  await report.check("ready", async () => {
    await waitReady(cdp, 60000);
    await newSession(cdp);
  });

  await report.check("card-appears", async () => {
    await sendPrompt(cdp, prompt);
    await waitPermissionCard(cdp, 90000);
    await sleep(250);
    const info = await permissionCardInfo(cdp);
    ensure(info !== null, "permission card disappeared before it could be read");
    report.info("card", JSON.stringify(info).slice(0, 500));
    await safeScreenshot(cdp, "permissions-card");
  });

  await report.check("allow-once-click", async () => {
    const label = await clickAllowOnce(cdp);
    ensure(label !== null, "no enabled 'Allow once' button on the permission card");
    report.info("clicked", label);
    await waitPermissionHandled(cdp, 20000);
  });

  await report.check("resolved-note", async () => {
    await cdp.waitFor(
      "document.querySelector(\".permission-card--handled .permission-note\") !== null",
      10000,
      150,
    );
    const note = await permissionNote(cdp);
    ensure(hasText(note), "resolved permission note is empty");
    if (expectedNote) {
      ensure(
        String(note).trim() === expectedNote,
        "expected note " + JSON.stringify(expectedNote) + ", got " + JSON.stringify(note),
      );
    }
    report.info("note", String(note).trim());
    await safeScreenshot(cdp, "permissions-resolved");
  });

  await report.check("turn-complete", async () => {
    await waitTurnDone(cdp, 1, 90000);
  });

  if (secondEnabled) {
    const baseline = await assistantGroupCount(cdp);
    await report.check("second-card", async () => {
      await sendPrompt(cdp, secondPrompt);
      await waitPermissionCard(cdp, 90000);
      const open = await openPermissionCount(cdp);
      ensure(open > 0, "second prompt produced no pending permission card");
      report.info("second-open-cards", String(open));
    });

    await report.check("second-allow", async () => {
      await sleep(250);
      const label = await clickAllowOnce(cdp);
      ensure(label !== null, "no enabled 'Allow once' button on the second card");
      await waitPermissionHandled(cdp, 20000);
    });

    await report.check("second-resolved", async () => {
      const note = await permissionNote(cdp);
      ensure(hasText(note), "second resolved note is empty");
      report.info("second-note", String(note).trim());
    });

    await report.check("second-turn-complete", async () => {
      await waitTurnDone(cdp, baseline + 1, 90000);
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
