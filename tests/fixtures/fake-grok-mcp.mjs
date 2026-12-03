import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const logBase = process.env.FAKE_GROK_LOG;
const mode = process.env.FAKE_GROK_MODE ?? "form";
const logPath = logBase ? `${logBase}.${process.pid}.ndjson` : undefined;
if (logBase) writeFileSync(logPath, "");

const record = (entry) => {
  if (logPath) appendFileSync(logPath, `${JSON.stringify({ pid: process.pid, ...entry })}\n`);
};
const send = (message) => {
  const wire = { jsonrpc: "2.0", ...message };
  record({ direction: "out", message: wire });
  process.stdout.write(`${JSON.stringify(wire)}\n`);
};

const sessionId = `native-mcp-${process.pid}`;
let promptRequestId = null;
let elicitRequestId = null;
let promptCount = 0;
let completedElicitation = false;

const formSchema = {
  type: "object",
  properties: {
    name: { type: "string", title: "Name", description: "Your name", minLength: 3 },
    count: { type: "integer", title: "Count", minimum: 1, maximum: 9 },
    confirm: { type: "boolean", title: "Confirm" },
    color: {
      type: "string",
      title: "Color",
      enum: ["red", "blue", "green"],
      enumNames: ["Red", "Blue", "Green"],
    },
    tags: {
      type: "array",
      title: "Tags",
      items: { type: "string", enum: ["one", "two", "three"] },
      minItems: 1,
    },
    note: { type: "string", title: "Note", maxLength: 5 },
  },
  required: ["name", "count", "confirm", "color"],
};

function elicitPayload() {
  if (mode === "url") {
    return {
      sessionId,
      toolCallId: `mcp-elicit-${process.pid}`,
      serverName: "echo",
      message: "Approve the browser step",
      mode: "url",
      url: "http://127.0.0.1:1/authorize",
      elicitationId: "elicitation-1",
    };
  }
  if (mode === "malformed") {
    return { sessionId, toolCallId: "tool-call-1", message: "Missing server" };
  }
  return {
    sessionId,
    toolCallId: `mcp-elicit-${process.pid}`,
    serverName: "echo",
    message: "Enter the requested values",
    mode: "form",
    requestedSchema: formSchema,
  };
}

createInterface({ input: process.stdin }).on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  record({ direction: "in", message });

  if (message.method === "initialize") {
    send({
      id: message.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { image: true } },
      },
    });
    return;
  }

  if (message.method === "session/new") {
    record({ event: "session-new", params: message.params });
    send({ id: message.id, result: { sessionId } });
    return;
  }

  if (message.method === "session/prompt") {
    promptRequestId = message.id;
    promptCount += 1;
    elicitRequestId = 900 + promptCount;
    send({
      id: elicitRequestId,
      method: "_x.ai/mcp/elicit",
      params: elicitPayload(),
    });
    return;
  }

  if (message.method === "session/cancel") {
    if (promptRequestId !== null) {
      send({ id: promptRequestId, result: { stopReason: "cancelled" } });
      promptRequestId = null;
    }
    return;
  }

  if (message.id === elicitRequestId && ("result" in message || "error" in message)) {
    elicitRequestId = null;
    if (mode === "url" && message.result?.outcome === "accept" && !completedElicitation) {
      completedElicitation = true;
      send({
        method: "_x.ai/mcp/elicit_complete",
        params: { sessionId, serverName: "echo", elicitationId: "elicitation-1" },
      });
    }
    if (promptRequestId !== null) {
      const text = "error" in message ? `MCP_ERROR ${JSON.stringify(message.error)}` : `MCP_RESULT ${JSON.stringify(message.result)}`;
      send({
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text },
          },
        },
      });
      send({ id: promptRequestId, result: { stopReason: "end_turn" } });
      promptRequestId = null;
    }
  }
});
