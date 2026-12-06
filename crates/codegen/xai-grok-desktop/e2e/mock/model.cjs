// Minimal OpenAI-compatible model server used by the e2e scenarios.
//
// It answers three shapes so one process can drive every scenario:
//
//   * last user message contains "run_command"  -> a run_terminal_command
//     tool call (once; after the tool result comes back it replies "done"),
//   * last user message contains "Reply with exactly: X" -> X,
//   * anything else -> "done".
//
// The trigger is deliberately literal: the leader sends the whole conversation
// on every turn, so "last user message" is the current prompt.
//
//   node e2e/mock/model.cjs          # listens on 127.0.0.1:8899
//   MOCK_PORT=8901 node e2e/mock/model.cjs
//   MOCK_LOG=C:\tmp\mock.log node ...   # also append every request to a file
//
// No dependencies: Node 18+ only.

const http = require("http");
const fs = require("fs");

const PORT = Number(process.env.MOCK_PORT || 8899);
const HOST = process.env.MOCK_HOST || "127.0.0.1";
const LOG = process.env.MOCK_LOG || "";

function log(...parts) {
  const line =
    new Date().toISOString() +
    " " +
    parts
      .map((part) => (typeof part === "string" ? part : JSON.stringify(part)))
      .join(" ");
  console.log(line);
  if (LOG) {
    try {
      fs.appendFileSync(LOG, line + "\n");
    } catch {
      // Logging is best-effort; a missing directory must not kill the mock.
    }
  }
}

function textOf(content) {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part.text === "string" ? part.text : ""))
      .join("");
  }
  return "";
}

/** Text the mock should answer with for this conversation. */
function replyText(prompt) {
  const match = /Reply with exactly:\s*(.+)/i.exec(prompt);
  if (match) {
    return match[1].trim().replace(/^["']|["']$/g, "");
  }
  return "done";
}

/** Command the mock asks the leader to run. */
function toolCommand() {
  return process.env.MOCK_COMMAND || 'node -e "console.log(1)"';
}

function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

function streamChat(res, prompt, wantTool) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  const base = {
    id: "chatcmpl-mock",
    object: "chat.completion.chunk",
    created: 1,
    model: "mock-model",
  };
  const chunks = [];
  const chunk = (delta, finish, usage) => {
    const item = {
      ...base,
      choices: [
        { index: 0, delta, finish_reason: finish === undefined ? null : finish },
      ],
    };
    if (usage) {
      item.usage = usage;
    }
    chunks.push(item);
  };

  if (wantTool) {
    // Split the arguments across two deltas, the way real providers stream
    // them, so the client has to concatenate before parsing.
    const args = JSON.stringify({
      command: toolCommand(),
      description: "Run node to verify the permission flow",
    });
    const split = Math.ceil(args.length / 2);
    chunk({ role: "assistant", content: "" });
    chunk({
      tool_calls: [
        {
          index: 0,
          id: "call_1",
          type: "function",
          function: { name: "run_terminal_command", arguments: "" },
        },
      ],
    });
    chunk({ tool_calls: [{ index: 0, function: { arguments: args.slice(0, split) } }] });
    chunk({ tool_calls: [{ index: 0, function: { arguments: args.slice(split) } }] });
    chunks.push({
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    });
  } else {
    const text = replyText(prompt);
    chunk({ role: "assistant", content: "" });
    chunk({ content: text });
    chunks.push({
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: {
        prompt_tokens: 100,
        completion_tokens: text.length,
        total_tokens: 100 + text.length,
      },
    });
  }

  let index = 0;
  const timer = setInterval(() => {
    if (index < chunks.length) {
      res.write("data: " + JSON.stringify(chunks[index++]) + "\n\n");
      return;
    }
    res.write("data: [DONE]\n\n");
    clearInterval(timer);
    res.end();
  }, 40);
}

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (part) => (body += part));
  req.on("end", () => {
    let parsed = null;
    try {
      parsed = JSON.parse(body);
    } catch {
      // GET requests and junk bodies both land here.
    }

    if ((req.url || "").includes("/models")) {
      sendJson(res, 200, {
        object: "list",
        data: [{ id: "mock-model", object: "model", created: 1, owned_by: "local" }],
      });
      return;
    }

    if (!(req.url || "").includes("/chat/completions")) {
      sendJson(res, 404, { error: { message: "not found", type: "invalid_request_error" } });
      return;
    }

    const messages = parsed && Array.isArray(parsed.messages) ? parsed.messages : [];
    let lastUser = -1;
    for (let i = 0; i < messages.length; i += 1) {
      if (messages[i] && messages[i].role === "user") {
        lastUser = i;
      }
    }
    const prompt = lastUser >= 0 ? textOf(messages[lastUser].content) : "";
    const toolAfter =
      lastUser >= 0 &&
      messages.slice(lastUser + 1).some((message) => message && message.role === "tool");
    const wantTool = /run_command/.test(prompt) && !toolAfter;

    log(
      "REQ",
      req.method,
      req.url,
      "stream=" + String(parsed && parsed.stream),
      "prompt=" + JSON.stringify(prompt.slice(0, 120)),
      "toolAfter=" + toolAfter,
      "wantTool=" + wantTool,
    );
    streamChat(res, prompt, wantTool);
  });
});

server.listen(PORT, HOST, () => log("mock model server on http://" + HOST + ":" + PORT));
