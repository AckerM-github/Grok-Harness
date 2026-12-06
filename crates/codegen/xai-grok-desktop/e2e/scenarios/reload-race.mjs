// reload-race: known-flaky area. After a webview reload, the automatic
// session restore and a user click on a rail row can both call session/load.
// This scenario clicks a row only ~250ms after Page.reload and checks that the
// clicked session wins: it is active within ~3s, the header shows its title,
// and localStorage grok.desktop.lastSessionId points at it.
//
// It runs 3 rounds and reports "INFO reload-race REPRO yes|no". This scenario
// is expected to be flaky while the race exists; it documents the behaviour
// and must not be used to gate unrelated changes. Do not fix UI code here.
//
// Requires a running desktop app with a reachable ACP leader and mock model and
// at least two existing sessions (created by this scenario if needed).

import { connect, sleep } from "../lib/cdp.mjs";
import {
  activeRow,
  createSession,
  ensure,
  readState,
  renameRowById,
  rows,
  safeScreenshot,
  waitReady,
} from "../lib/app.mjs";
import { createReporter } from "../lib/report.mjs";

const report = createReporter("reload-race");
const ROUNDS = 3;
const ROUND_SETTLE_MS = 250;
const CLICK_TOLERANCE_MS = 3000;
const ROW_TIMEOUT_MS = 8000;
const ALPHA_TITLE = "E2E Race Alpha";
const BETA_TITLE = "E2E Race Beta";

function findRow(cdpRows, id) {
  return cdpRows.find((row) => row.id === id) || null;
}

function afterReloadExpression() {
  return (
    "(function(){var rows=Array.from(document.querySelectorAll('.session-row'));" +
    "var active=rows.filter(function(row){return row.classList.contains('session-active');})[0];" +
    "var header=document.querySelector('.conversation-title');" +
    "return {activeId:active?active.getAttribute('data-session-id'):null," +
    "activeTitle:active&&active.querySelector('.session-title')?active.querySelector('.session-title').innerText.trim():null," +
    "header:header?header.innerText.trim():null," +
    "stored:localStorage.getItem('grok.desktop.lastSessionId')};})()"
  );
}

let cdp = null;

try {
  cdp = await connect();

  await report.check("ready", async () => {
    await waitReady(cdp, 60000);
  });

  let alphaId = null;
  let betaId = null;

  await report.check("two-sessions", async () => {
    alphaId = await createSession(cdp, "Reply with exactly: e2e race alpha");
    ensure(alphaId !== null, "first race session has no id in the rail");
    betaId = await createSession(cdp, "Reply with exactly: e2e race beta");
    ensure(betaId !== null, "second race session has no id in the rail");
    ensure(alphaId !== betaId, "both race sessions resolved to the same id");
    await renameRowById(cdp, alphaId, ALPHA_TITLE);
    await renameRowById(cdp, betaId, BETA_TITLE);
    report.info("sessions", JSON.stringify({ alphaId, betaId }));
  });

  let failedRounds = 0;
  let completedRounds = 0;

  for (let round = 1; round <= ROUNDS; round += 1) {
    const before = await rows(cdp);
    const alphaRow = findRow(before, alphaId);
    const betaRow = findRow(before, betaId);
    ensure(alphaRow !== null && betaRow !== null, "race sessions are missing from the rail before round " + round);
    const activeBefore = before.find((row) => row.active) || null;
    const target = activeBefore && activeBefore.id === alphaId ? betaRow : alphaRow;
    const targetId = target.id;
    const targetTitle = target.title;
    const startedAt = Date.now();

    await cdp.reload();
    await sleep(ROUND_SETTLE_MS);

    let appeared = false;
    let rosterMs = null;
    const rosterDeadline = Date.now() + ROW_TIMEOUT_MS;
    while (Date.now() < rosterDeadline) {
      let current = [];
      try {
        current = await rows(cdp);
      } catch {
        current = [];
      }
      if (findRow(current, targetId) !== null) {
        appeared = true;
        rosterMs = Date.now() - startedAt;
        break;
      }
      await sleep(50);
    }

    let clicked = false;
    let clickedMs = null;
    if (appeared) {
      try {
        clicked = await cdp.evaluate(
          "(function(){var id=" + JSON.stringify(String(targetId)) + ";" +
            "var row=Array.from(document.querySelectorAll('.session-row')).find(function(r){return r.getAttribute('data-session-id')===id;});" +
            "if(!row) return false; var open=row.querySelector('.session-open');" +
            "if(!open) return false; open.click(); return true;})()",
        );
        clickedMs = Date.now() - startedAt;
      } catch {
        clicked = false;
      }
    }

    let won = false;
    let after = null;
    if (clicked) {
      const deadline = Date.now() + CLICK_TOLERANCE_MS;
      while (Date.now() < deadline) {
        try {
          after = await cdp.evaluate(afterReloadExpression());
        } catch {
          after = null;
        }
        if (
          after &&
          after.activeId === targetId &&
          after.header === targetTitle &&
          after.stored === targetId
        ) {
          won = true;
          break;
        }
        await sleep(100);
      }
    }

    const result = {
      round,
      targetId,
      targetTitle,
      appeared,
      clicked,
      rosterMs,
      clickedMs,
      won,
      activeId: after ? after.activeId : null,
      header: after ? after.header : null,
      stored: after ? after.stored : null,
    };
    report.info("ROUND_" + round, JSON.stringify(result).slice(0, 700));
    completedRounds += 1;
    if (won) {
      report.pass("round-" + round);
    } else {
      failedRounds += 1;
      report.fail(
        "round-" + round,
        "clicked session " + JSON.stringify(targetId) + " did not win within " +
          CLICK_TOLERANCE_MS + "ms (active=" + JSON.stringify(result.activeId) +
          ", header=" + JSON.stringify(result.header) + ", stored=" + JSON.stringify(result.stored) + ")",
      );
      await safeScreenshot(cdp, "reload-race-round-" + round);
    }
    await sleep(800);
  }

  const repro = failedRounds > 0;
  report.info("REPRO", repro ? "yes" : "no");
  report.info("rounds", JSON.stringify({ completed: completedRounds, failed: failedRounds }));

  await report.check("no-race", async () => {
    ensure(!repro, "reload race reproduced in " + failedRounds + "/" + ROUNDS + " rounds");
  });

  await safeScreenshot(cdp, "reload-race-final");
} catch (err) {
  report.fatal(err);
} finally {
  if (cdp) {
    cdp.close();
  }
  report.finish();
}
