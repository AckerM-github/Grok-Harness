// sessions: a brand new session accepts a prompt, the mock model's reply is
// rendered, the session appears in the rail, and starting another new session
// clears the thread.
//
// Requires a running desktop app with a reachable ACP leader and mock model
// (see e2e/README.md). Env:
//   E2E_SESSIONS_PROMPT - prompt to send (default "Reply with exactly: e2e sessions ok")
//   E2E_EXPECT_REPLY    - optional substring the assistant reply must contain

import { connect } from "../lib/cdp.mjs";
import {
  activeRow,
  assistantTexts,
  ensure,
  headerTitle,
  newSession,
  readState,
  safeScreenshot,
  sendPrompt,
  userBubbleTexts,
  waitReady,
  waitTurnDone,
} from "../lib/app.mjs";
import { createReporter } from "../lib/report.mjs";

const report = createReporter("sessions");
const prompt = process.env.E2E_SESSIONS_PROMPT || "Reply with exactly: e2e sessions ok";
const expectedReply = process.env.E2E_EXPECT_REPLY || "";

let cdp = null;

try {
  cdp = await connect();

  await report.check("ready", async () => {
    await waitReady(cdp, 60000);
  });

  await report.check("new-session", async () => {
    report.info("session-click", await newSession(cdp));
    const title = await headerTitle(cdp);
    ensure(title === "New session", "expected header title 'New session', got " + JSON.stringify(title));
  });

  await report.check("prompt-reply", async () => {
    await sendPrompt(cdp, prompt);
    await waitTurnDone(cdp, 1, 120000);
    const bubbles = await userBubbleTexts(cdp);
    ensure(
      bubbles.some((text) => text.includes(prompt)),
      "prompt bubble not rendered; bubbles=" + JSON.stringify(bubbles),
    );
    const texts = (await assistantTexts(cdp)).filter(Boolean);
    const reply = texts.length > 0 ? texts[texts.length - 1] : "";
    ensure(reply.trim().length > 0, "assistant reply is empty");
    if (expectedReply) {
      ensure(
        texts.some((text) => text.includes(expectedReply)),
        "reply does not contain E2E_EXPECT_REPLY " + JSON.stringify(expectedReply),
      );
    }
    report.info("reply", reply.slice(0, 200));
    await safeScreenshot(cdp, "sessions-reply");
  });

  await report.check("session-row", async () => {
    await cdp.waitFor(
      "document.querySelector(\".session-row.session-active\") !== null",
      15000,
      150,
    );
    const active = await activeRow(cdp);
    ensure(active && active.id, "active session row has no data-session-id");
    ensure(active.title.trim().length > 0, "active session row has no title");
    report.info("session-id", active.id);
    report.info("session-title", active.title);
  });

  await report.check("new-session-clears-thread", async () => {
    await newSession(cdp);
    const state = await readState(cdp);
    ensure(state.title === "New session", "expected cleared title, got " + JSON.stringify(state.title));
    ensure(state.userBubbles === 0, "expected 0 user bubbles, got " + state.userBubbles);
    ensure(state.assistantGroups === 0, "expected 0 assistant groups, got " + state.assistantGroups);
    await safeScreenshot(cdp, "sessions-new-session");
  });
} catch (err) {
  report.fatal(err);
} finally {
  if (cdp) {
    cdp.close();
  }
  report.finish();
}
