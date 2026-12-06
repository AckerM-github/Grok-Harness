// search-rename-delete: the rail search filters sessions, a rename survives a
// webview reload, and deleting the current session clears the thread and the
// restore pointer (so a reload does not resurrect it).
//
// Requires a running desktop app with a reachable ACP leader and mock model
// (see e2e/README.md). The two prompts are chosen so the mock replies verbatim.

import { connect, sleep } from "../lib/cdp.mjs";
import {
  activeRow,
  createSession,
  deleteRowById,
  ensure,
  headerTitle,
  readState,
  reloadApp,
  renameRowById,
  rows,
  safeScreenshot,
  searchSessions,
  clearSearch,
  userBubbleTexts,
  waitReady,
} from "../lib/app.mjs";
import { createReporter } from "../lib/report.mjs";

const report = createReporter("search-rename-delete");
const ALPHA_TITLE = "E2E Alpha";
const BETA_TITLE = "E2E Beta";

function rowTitle(cdpRows, id) {
  const row = cdpRows.find((entry) => entry.id === id);
  return row ? row.title : null;
}

let cdp = null;

try {
  cdp = await connect();

  await report.check("ready", async () => {
    await waitReady(cdp, 60000);
  });

  let alphaId = null;
  let betaId = null;

  await report.check("create-sessions", async () => {
    alphaId = await createSession(cdp, "Reply with exactly: e2e alpha");
    ensure(alphaId !== null, "first session has no id in the rail");
    betaId = await createSession(cdp, "Reply with exactly: e2e beta");
    ensure(betaId !== null, "second session has no id in the rail");
    ensure(alphaId !== betaId, "both sessions resolved to the same id");
    await renameRowById(cdp, alphaId, ALPHA_TITLE);
    await renameRowById(cdp, betaId, BETA_TITLE);
    report.info("sessions", JSON.stringify({ alphaId, betaId }));
  });

  const ids = [alphaId, betaId];

  await report.check("search-filters", async () => {
    const filtered = await searchSessions(cdp, "e2e alpha");
    ensure(filtered.length > 0, "search 'e2e alpha' returned no rows");
    const offending = filtered.filter((row) => !row.title.toLowerCase().includes("e2e alpha"));
    ensure(offending.length === 0, "search returned non-matching rows: " + JSON.stringify(offending));
    ensure(filtered.some((row) => row.id === alphaId), "renamed session is missing from the filtered rows");
    report.info("filtered-rows", String(filtered.length));
    await safeScreenshot(cdp, "search-filtered");
  });

  await report.check("search-clears", async () => {
    const all = await clearSearch(cdp);
    ensure(all.length >= 2, "expected at least 2 sessions after clearing the search, got " + all.length);
    for (const id of ids) {
      ensure(
        all.some((row) => row.id === id),
        "session " + id + " missing after clearing the search",
      );
    }
  });

  await report.check("rename-persists-after-reload", async () => {
    await reloadApp(cdp);
    await cdp.waitFor(
      "(function(){var titles=Array.from(document.querySelectorAll(\".session-row .session-title\")).map(function(el){return el.innerText.trim();});" +
        "return titles.indexOf(" + JSON.stringify(ALPHA_TITLE) + ") !== -1 && titles.indexOf(" + JSON.stringify(BETA_TITLE) + ") !== -1;})()",
      30000,
      250,
    );
    const titles = await rows(cdp);
    ensure(rowTitle(titles, alphaId) === ALPHA_TITLE, "alpha rename did not survive reload");
    ensure(rowTitle(titles, betaId) === BETA_TITLE, "beta rename did not survive reload");
    await cdp.waitFor("document.querySelector(\".session-row.session-active\") !== null", 20000, 200);
    const active = await activeRow(cdp);
    ensure(active !== null, "no active session after reload");
    ensure(
      active.title === (await headerTitle(cdp)),
      "header title " + JSON.stringify(await headerTitle(cdp)) + " does not match active row " + JSON.stringify(active.title),
    );
    await safeScreenshot(cdp, "rename-persisted");
  });

  await report.check("delete-current-clears-thread", async () => {
    await cdp.waitFor(
      "(function(){return document.querySelectorAll(\".user-bubble\").length > 0;})()",
      30000,
      250,
    );
    const active = await activeRow(cdp);
    ensure(active !== null && active.id, "no active session to delete");
    report.info("deleting", JSON.stringify(active.title));
    await deleteRowById(cdp, active.id);
    await cdp.waitFor(
      "(function(){return document.querySelector(\".conversation-title\") !== null && " +
        "document.querySelector(\".conversation-title\").innerText.trim() === \"New session\";})()",
      20000,
      200,
    );
    await sleep(500);
    const state = await readState(cdp);
    ensure(state.title === "New session", "thread title after delete is " + JSON.stringify(state.title));
    ensure(state.userBubbles === 0, "user bubbles remain after deleting the current session: " + state.userBubbles);
    ensure(state.assistantGroups === 0, "assistant groups remain after delete: " + state.assistantGroups);
    ensure(state.activeRows === 0, "a session is still active in the rail after delete");
    ensure(state.stored === null, "restore pointer still set after delete: " + JSON.stringify(state.stored));
    await safeScreenshot(cdp, "after-delete");
  });

  await report.check("no-resurrection-after-reload", async () => {
    await reloadApp(cdp);
    await sleep(1200);
    const state = await readState(cdp);
    ensure(state.title === "New session", "deleted session came back after reload: title " + JSON.stringify(state.title));
    ensure(state.activeRows === 0, "a session became active after reload");
    ensure(state.stored === null, "restore pointer reappeared after reload: " + JSON.stringify(state.stored));
  });
} catch (err) {
  report.fatal(err);
} finally {
  if (cdp) {
    cdp.close();
  }
  report.finish();
}
