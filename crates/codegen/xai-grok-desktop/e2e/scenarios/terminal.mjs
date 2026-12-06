// terminal: run_terminal_command output is rendered in the Inspector terminal
// panel (command line plus streamed output lines).
//
// The mock model must answer with a run_terminal_command tool call; the default
// prompt contains "run_command", which is what .tmp/mock-model-tool.cjs keys
// on. See e2e/README.md. Env:
//   E2E_TERMINAL_PROMPT - prompt (must trigger the tool call)

import { connect, sleep } from "../lib/cdp.mjs";
import {
  clickAllowOnce,
  ensure,
  hasText,
  newSession,
  openPermissionCount,
  safeScreenshot,
  sendPrompt,
  terminalState,
  waitReady,
  waitTurnDone,
} from "../lib/app.mjs";
import { createReporter } from "../lib/report.mjs";

const report = createReporter("terminal");
const prompt =
  process.env.E2E_TERMINAL_PROMPT ||
  "Use the terminal tool with run_command to show git log --oneline -1";

function outputExpression() {
  return (
    "(function(){var box=document.querySelector(\".inspector-terminal\"); if(!box) return false;" +
    "var lines=Array.from(box.querySelectorAll(\".inspector-term-line\"));" +
    "return lines.some(function(line){return !line.classList.contains(\"it-command\") && " +
    "!line.classList.contains(\"it-dim\") && (line.innerText||\"\").trim().length > 0;});})()"
  );
}

let cdp = null;

try {
  cdp = await connect();

  await report.check("ready", async () => {
    await waitReady(cdp, 60000);
    await newSession(cdp);
  });

  await cdp.evaluate("1");
  report.info("terminal-initial", JSON.stringify(await terminalState(cdp)).slice(0, 400));

  await report.check("command-rendered", async () => {
    await sendPrompt(cdp, prompt);
    const deadline = Date.now() + 90000;
    let state = await terminalState(cdp);
    let permissionsClicked = 0;
    while (Date.now() < deadline) {
      if (permissionsClicked < 5 && (await openPermissionCount(cdp)) > 0) {
        await sleep(250);
        const label = await clickAllowOnce(cdp);
        if (label !== null) {
          permissionsClicked += 1;
          report.info("permission-clicked", label);
        }
      }
      state = await terminalState(cdp);
      if (state && state.hasCommand) {
        break;
      }
      await sleep(500);
    }
    ensure(state !== null, ".inspector-terminal is not rendered");
    ensure(state.hasCommand, "terminal never showed a command line (.inspector-term-line.it-command)");
    ensure(hasText(state.command), "terminal command line is empty");
    report.info("command", String(state.command).slice(0, 300));
    await safeScreenshot(cdp, "terminal-command");
  });

  await report.check("output-rendered", async () => {
    await cdp.waitFor(outputExpression(), 60000, 250);
    const state = await terminalState(cdp);
    ensure(state !== null, ".inspector-terminal is not rendered");
    ensure(hasText(state.output), "terminal has no output lines");
    report.info("output", String(state.output).slice(0, 300));
    const cards = await cdp.evaluate("document.querySelectorAll(\".tool-card\").length");
    report.info("tool-cards", String(cards));
    await safeScreenshot(cdp, "terminal-output");
  });

  await report.check("turn-complete", async () => {
    await waitTurnDone(cdp, 1, 60000);
  });
} catch (err) {
  report.fatal(err);
} finally {
  if (cdp) {
    cdp.close();
  }
  report.finish();
}
