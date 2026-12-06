// App-specific helpers shared by the grok desktop e2e scenarios.
//
// These wrap the selectors and UI flows of the desktop UI (React 19 in the
// Tauri webview). Keep the DOM knowledge here so a UI refactor has one place
// to update; scenarios should read like user stories.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { sleep } from "./cdp.mjs";

export const LAST_SESSION_STORAGE_KEY = "grok.desktop.lastSessionId";

const LIB_DIR = path.dirname(fileURLToPath(import.meta.url));
export const E2E_DIR = path.resolve(LIB_DIR, "..");
export const OUT_DIR = path.join(E2E_DIR, "out");

function jsString(value) {
  return JSON.stringify(String(value));
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

// ---------------------------------------------------------------------------
// Small assertions used by scenarios through reporter.check().
// ---------------------------------------------------------------------------

export function ensure(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

// ---------------------------------------------------------------------------
// Page state helpers.
// ---------------------------------------------------------------------------

const ROWS_EXPRESSION =
  "(function(){return Array.from(document.querySelectorAll(\".session-row\")).map(function(row){" +
  "var title=row.querySelector(\".session-title\");" +
  "return {id:row.getAttribute(\"data-session-id\"), title:title?title.innerText.trim():\"\", active:row.classList.contains(\"session-active\")};});})()";

const PILL_EXPRESSION =
  "(function(){var pill=document.querySelector(\".status-pill\"); return pill?pill.innerText.trim():\"\";})()";

export async function pill(cdp) {
  return String(await cdp.evaluate(PILL_EXPRESSION));
}

export async function rows(cdp) {
  const value = await cdp.evaluate(ROWS_EXPRESSION);
  return Array.isArray(value) ? value : [];
}

export async function activeRow(cdp) {
  const railRows = await rows(cdp);
  return railRows.find((row) => row.active) || null;
}

export async function headerTitle(cdp) {
  return await cdp.text(".conversation-title");
}

export async function assistantTexts(cdp) {
  const value = await cdp.evaluate(
    "(function(){return Array.from(document.querySelectorAll(\".assistant-content\")).map(function(el){return (el.innerText||\"\").trim();});})()",
  );
  return Array.isArray(value) ? value : [];
}

export async function userBubbleTexts(cdp) {
  const value = await cdp.evaluate(
    "(function(){return Array.from(document.querySelectorAll(\".user-bubble\")).map(function(el){return (el.innerText||\"\").trim();});})()",
  );
  return Array.isArray(value) ? value : [];
}

export async function storedSessionId(cdp) {
  const value = await cdp.evaluate(
    "localStorage.getItem(" + jsString(LAST_SESSION_STORAGE_KEY) + ")",
  );
  return value === undefined ? null : value;
}

export async function readState(cdp) {
  const value = await cdp.evaluate(
    "(function(){var header=document.querySelector(\".conversation-title\");" +
      "var pill=document.querySelector(\".status-pill\");" +
      "return {title:header?header.innerText.trim():null," +
      "pill:pill?pill.innerText.trim():null," +
      "userBubbles:document.querySelectorAll(\".user-bubble\").length," +
      "assistantGroups:document.querySelectorAll(\".assistant-group\").length," +
      "activeRows:document.querySelectorAll(\".session-row.session-active\").length," +
      "stored:localStorage.getItem(" + jsString(LAST_SESSION_STORAGE_KEY) + ")};})()",
  );
  if (!value || typeof value !== "object") {
    throw new Error("could not read the app state");
  }
  return value;
}

// ---------------------------------------------------------------------------
// Basic user actions.
// ---------------------------------------------------------------------------

// The pill carries data-status for the tests, so the UI language never matters.
// The text fallback keeps older builds (and the Chinese labels) working.
export async function waitReady(cdp, timeoutMs = 60000) {
  await cdp.waitFor(
    "(function(){var app=document.querySelector(\".app\");" +
      "var pill=document.querySelector(\".status-pill\");" +
      "if(!app||!pill) return false;" +
      "if(pill.getAttribute(\"data-status\") === \"idle\") return true;" +
      "var text=pill.innerText.trim();" +
      "return text.indexOf(\"Ready\") === 0 || text.indexOf(\"就绪\") === 0;})()",
    timeoutMs,
    200,
  );
}

// The welcome/branding cover swallows input until dismissed; it is only open
// when explicitly requested, but a previous scenario may have left it open.
export async function dismissWelcome(cdp) {
  const open = await cdp.evaluate("document.querySelector(\".welcome\") !== null");
  if (!open) {
    return false;
  }
  await cdp.pressKey("Escape");
  try {
    await cdp.waitFor("document.querySelector(\".welcome\") === null", 5000, 150);
  } catch {
    await cdp.evaluate(
      "(function(){window.dispatchEvent(new KeyboardEvent(\"keydown\",{key:\"x\",bubbles:true}));" +
        "window.dispatchEvent(new PointerEvent(\"pointerdown\",{bubbles:true}));return true;})()",
    );
    await cdp.waitFor("document.querySelector(\".welcome\") === null", 5000, 150);
  }
  return true;
}

export async function newSession(cdp, timeoutMs = 60000) {
  const clicked = await cdp.evaluate(
    "(function(){var direct=document.querySelector(\".new-session\");" +
      "if(direct){direct.click();return \"new-session\";}" +
      "var buttons=Array.from(document.querySelectorAll(\"button\"));" +
      "for(var i=0;i<buttons.length;i++){" +
      "if(/^new session$/i.test((buttons[i].innerText||\"\").trim())){buttons[i].click();return \"button\";}}" +
      "return null;})()",
  );
  if (!clicked) {
    throw new Error("new session button not found (.new-session)");
  }
  await sleep(250);
  await waitReady(cdp, timeoutMs);
  return clicked;
}

export async function setInputValue(cdp, selector, value) {
  const expression =
    "(function(){var el=document.querySelector(" + jsString(selector) + ");" +
    "if(!el) return false;" +
    "var proto=el.tagName === \"TEXTAREA\" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;" +
    "var setter=Object.getOwnPropertyDescriptor(proto, \"value\").set;" +
    "setter.call(el, " + jsString(value) + ");" +
    "el.dispatchEvent(new Event(\"input\",{bubbles:true}));" +
    "return el.value;})()";
  const result = await cdp.evaluate(expression);
  if (result === false || result === null || result === undefined) {
    throw new Error("setInputValue: no element matches " + JSON.stringify(selector));
  }
  return result;
}

// Type the prompt into the composer and press Enter. Prefers real text input
// (Input.insertText) and falls back to setting the value when React ignored it.
export async function sendPrompt(cdp, text) {
  const prompt = String(text);
  const focused = await cdp.evaluate(
    "(function(){var el=document.querySelector(\".composer-input\");" +
      "if(!el) return false; el.focus(); return true;})()",
  );
  if (!focused) {
    throw new Error(".composer-input not found");
  }
  const existing = String(
    (await cdp.evaluate(
      "(function(){var el=document.querySelector(\".composer-input\"); return el?el.value:\"\";})()",
    )) || "",
  );
  if (existing.length > 0) {
    await setInputValue(cdp, ".composer-input", "");
  }
  await cdp.insertText(prompt);
  await sleep(80);
  let value = String(
    (await cdp.evaluate(
      "(function(){var el=document.querySelector(\".composer-input\"); return el?el.value:\"\";})()",
    )) || "",
  );
  if (value.indexOf(prompt) === -1) {
    await setInputValue(cdp, ".composer-input", prompt);
    await sleep(80);
    value = String(
      (await cdp.evaluate(
        "(function(){var el=document.querySelector(\".composer-input\"); return el?el.value:\"\";})()",
      )) || "",
    );
  }
  if (value.indexOf(prompt) === -1) {
    throw new Error("the composer did not receive the prompt text");
  }
  await cdp.pressKey("Enter");
  await sleep(120);
  return value;
}

export async function assistantGroupCount(cdp) {
  return Number(
    (await cdp.evaluate(
      "document.querySelectorAll(\".assistant-group\").length",
    )) || 0,
  );
}

// Wait until the turn is finished (pill back to Ready) and at least
// minAssistantGroups assistant groups exist. Pass the pre-turn group count + 1
// when the preceding conversation already has assistant groups.
export async function waitTurnDone(cdp, minAssistantGroups = 1, timeoutMs = 120000) {
  const minimum = Math.max(1, Math.floor(minAssistantGroups));
  await cdp.waitFor(
    "(function(){var pill=document.querySelector(\".status-pill\");" +
      "if(!pill) return false;" +
      "var ready=pill.getAttribute(\"data-status\") === \"idle\" ||" +
      "pill.innerText.trim().indexOf(\"Ready\") === 0 || pill.innerText.trim().indexOf(\"就绪\") === 0;" +
      "if(!ready) return false;" +
      "return document.querySelectorAll(\".assistant-group\").length >= " +
      String(minimum) +
      ";})()",
    timeoutMs,
    200,
  );
}

// Create a session, optionally run one prompt, and return the active session id.
export async function createSession(cdp, promptText, options = {}) {
  await newSession(cdp, options.readyTimeoutMs || 60000);
  if (promptText) {
    await sendPrompt(cdp, promptText);
    await waitTurnDone(cdp, options.minAssistantGroups || 1, options.turnTimeoutMs || 120000);
  }
  const active = await activeRow(cdp);
  return active ? active.id : null;
}

// ---------------------------------------------------------------------------
// Session rail: open / rename / delete / search.
// ---------------------------------------------------------------------------

export async function clickRowById(cdp, sessionId) {
  const id = jsString(sessionId);
  const clicked = await cdp.evaluate(
    "(function(){var id=" + id + ";" +
      "var row=Array.from(document.querySelectorAll(\".session-row\")).find(function(r){return r.getAttribute(\"data-session-id\") === id;});" +
      "if(!row) return false;" +
      "var open=row.querySelector(\".session-open\"); if(!open) return false;" +
      "open.click(); return true;})()",
  );
  if (!clicked) {
    throw new Error("session row not found for id " + JSON.stringify(sessionId));
  }
  await sleep(150);
}

async function clickRowAction(cdp, sessionId, actionSelector) {
  const id = jsString(sessionId);
  const clicked = await cdp.evaluate(
    "(function(){var id=" + id + ";" +
      "var row=Array.from(document.querySelectorAll(\".session-row\")).find(function(r){return r.getAttribute(\"data-session-id\") === id;});" +
      "if(!row) return false;" +
      "var button=row.querySelector(" + jsString(actionSelector) + ");" +
      "if(!button) return false; button.click(); return true;})()",
  );
  if (!clicked) {
    throw new Error(
      "session row action " + JSON.stringify(actionSelector) + " not found for id " +
        JSON.stringify(sessionId),
    );
  }
}

async function waitForRowTitle(cdp, sessionId, title, timeoutMs = 20000) {
  const id = jsString(sessionId);
  await cdp.waitFor(
    "(function(){var id=" + id + ";" +
      "var row=Array.from(document.querySelectorAll(\".session-row\")).find(function(r){return r.getAttribute(\"data-session-id\") === id;});" +
      "if(!row) return false;" +
      "var title=row.querySelector(\".session-title\");" +
      "return !!title && title.innerText.trim() === " + jsString(title) + ";})()",
    timeoutMs,
    150,
  );
}

export async function renameRowById(cdp, sessionId, newTitle, timeoutMs = 25000) {
  await clickRowAction(cdp, sessionId, ".session-action");
  await cdp.waitFor("document.querySelector(\".session-rename\") !== null", 5000, 100);
  await setInputValue(cdp, ".session-rename", newTitle);
  await sleep(120);
  await cdp.pressKey("Enter");
  await waitForRowTitle(cdp, sessionId, newTitle, timeoutMs);
  return newTitle;
}

export async function waitForRowGone(cdp, sessionId, timeoutMs = 20000) {
  const id = jsString(sessionId);
  await cdp.waitFor(
    "(function(){var id=" + id + ";" +
      "return !Array.from(document.querySelectorAll(\".session-row\")).some(function(r){return r.getAttribute(\"data-session-id\") === id;});})()",
    timeoutMs,
    150,
  );
}

export async function deleteRowById(cdp, sessionId, timeoutMs = 25000) {
  const id = jsString(sessionId);
  await clickRowAction(cdp, sessionId, ".session-action-danger");
  await cdp.waitFor(
    "(function(){var id=" + id + ";" +
      "var row=Array.from(document.querySelectorAll(\".session-row\")).find(function(r){return r.getAttribute(\"data-session-id\") === id;});" +
      "return !!row && row.querySelector(\".session-confirm\") !== null;})()",
    5000,
    100,
  );
  const confirmed = await cdp.evaluate(
    "(function(){var id=" + id + ";" +
      "var row=Array.from(document.querySelectorAll(\".session-row\")).find(function(r){return r.getAttribute(\"data-session-id\") === id;});" +
      "if(!row) return false; var yes=row.querySelector(\".session-confirm-yes\");" +
      "if(!yes) return false; yes.click(); return true;})()",
  );
  if (!confirmed) {
    throw new Error("delete confirm button not found for " + JSON.stringify(sessionId));
  }
  await waitForRowGone(cdp, sessionId, timeoutMs);
}

export async function searchSessions(cdp, query) {
  await setInputValue(cdp, ".search-box input", query);
  await sleep(200);
  return await rows(cdp);
}

export async function clearSearch(cdp) {
  await setInputValue(cdp, ".search-box input", "");
  await sleep(200);
  return await rows(cdp);
}

// ---------------------------------------------------------------------------
// Permission card.
// ---------------------------------------------------------------------------

export async function openPermissionCount(cdp) {
  return Number(
    (await cdp.evaluate(
      "(function(){return Array.from(document.querySelectorAll(\".permission-card\")).filter(function(card){" +
        "return !card.classList.contains(\"permission-card--handled\");}).length;})()",
    )) || 0,
  );
}

export async function waitPermissionCard(cdp, timeoutMs = 90000) {
  await cdp.waitFor(
    "(function(){return Array.from(document.querySelectorAll(\".permission-card\")).some(function(card){" +
      "return !card.classList.contains(\"permission-card--handled\");});})()",
    timeoutMs,
    250,
  );
}

export async function permissionCardInfo(cdp) {
  const value = await cdp.evaluate(
    "(function(){var card=Array.from(document.querySelectorAll(\".permission-card\")).filter(function(c){" +
      "return !c.classList.contains(\"permission-card--handled\");})[0];" +
      "if(!card) return null;" +
      "var tool=card.querySelector(\".permission-tool\");" +
      "var title=card.querySelector(\".permission-title\");" +
      "var command=card.querySelector(\".permission-command\");" +
      "return {tool:tool?tool.innerText.trim():null," +
      "title:title?title.innerText.trim():null," +
      "command:command?command.innerText.trim():null," +
      "submitting:card.classList.contains(\"permission-card--submitting\")};})()",
  );
  return value && typeof value === "object" ? value : null;
}

export async function clickAllowOnce(cdp) {
  // data-decision is language independent; the label match keeps builds
  // without the attribute working.
  const clicked = await cdp.evaluate(
    "(function(){var cards=Array.from(document.querySelectorAll(\".permission-card\")).filter(function(c){return !c.classList.contains(\"permission-card--handled\");});" +
      "for(var i=0;i<cards.length;i++){" +
      "var direct=cards[i].querySelector('button[data-decision=\"allow_once\"]');" +
      "if(direct && !direct.disabled){direct.click();return (direct.innerText||'').trim();}" +
      "var buttons=Array.from(cards[i].querySelectorAll(\"button\"));" +
      "for(var j=0;j<buttons.length;j++){" +
      "var label=(buttons[j].innerText||\"\").trim();" +
      "if(/^(allow once|允许一次)$/i.test(label)){buttons[j].click();return label;}}}" +
      "return null;})()",
  );
  return clicked === undefined ? null : clicked;
}

export async function waitPermissionHandled(cdp, timeoutMs = 20000) {
  await cdp.waitFor(
    "(function(){return document.querySelector(\".permission-card--handled\") !== null;})()",
    timeoutMs,
    150,
  );
}

export async function permissionNote(cdp) {
  return await cdp.text(".permission-card--handled .permission-note");
}

// ---------------------------------------------------------------------------
// Inspector terminal.
// ---------------------------------------------------------------------------

export async function terminalState(cdp) {
  const value = await cdp.evaluate(
    "(function(){var box=document.querySelector(\".inspector-terminal\");" +
      "if(!box) return null;" +
      "var commandEls=Array.from(box.querySelectorAll(\".inspector-term-line.it-command\"));" +
      "var outputEls=Array.from(box.querySelectorAll(\".inspector-term-line\")).filter(function(line){" +
      "return !line.classList.contains(\"it-command\") && !line.classList.contains(\"it-dim\");});" +
      "return {text:(box.innerText||\"\").trim()," +
      "hasCommand:commandEls.length > 0," +
      "command:commandEls.length > 0 ? commandEls[0].innerText.trim() : null," +
      "output:outputEls.map(function(line){return line.innerText.trim();}).filter(Boolean).join(\" | \")," +
      "placeholder:commandEls.length === 0};})()",
  );
  return value && typeof value === "object" ? value : null;
}

// ---------------------------------------------------------------------------
// Reload + screenshots.
// ---------------------------------------------------------------------------

export async function reloadApp(cdp, options = {}) {
  const timeoutMs = options.timeoutMs || 60000;
  await cdp.reload();
  await sleep(typeof options.settleMs === "number" ? options.settleMs : 400);
  await waitReady(cdp, timeoutMs);
  await dismissWelcome(cdp);
}

export function outPath(name) {
  const fileName = /\.png$/i.test(String(name)) ? String(name) : String(name) + ".png";
  return path.join(OUT_DIR, fileName);
}

export async function screenshot(cdp, name) {
  return await cdp.screenshot(outPath(name));
}

export async function safeScreenshot(cdp, name) {
  try {
    return await screenshot(cdp, name);
  } catch (err) {
    console.log("INFO screenshot-failed " + name + " : " + (err && err.message ? err.message : String(err)));
    return null;
  }
}

// True when the string contains a non-empty value (helper for assertions).
export function hasText(value) {
  return isNonEmptyString(value) && value.trim().length > 0;
}
