import { createInterface } from "node:readline";

const sessionId = `native-context-${process.pid}`;
const configOptions = [
  {
    id: "model",
    type: "select",
    category: "model",
    label: "Model",
    currentValue: "fake",
    options: [{ value: "fake", name: "Fake" }],
  },
];
let pendingSlow = null;

const send = (message) => {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
};

const contextInfo = () => ({
  result: {
    context: {
      used: 100,
      total: 1000,
      systemPromptTokens: 80,
      messageTokens: 20,
      freeTokens: 900,
      usagePct: 10,
      autoCompactThresholdPercent: 85,
      toolDefinitionsTokens: 40,
      toolDefinitionsCount: 2,
      messageCount: 1,
      turnCount: 1,
      toolCallCount: 0,
      compactionCount: 0,
      usageCategories: [{ label: "Workflows", tokens: 5, detail: "1 workflow" }],
    },
  },
});

createInterface({ input: process.stdin }).on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.method === "initialize") {
    send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
    return;
  }
  if (message.method === "session/new") {
    send({ id: message.id, result: { sessionId, configOptions, modes: null } });
    return;
  }
  if (message.method === "session/set_config_option") {
    send({ id: message.id, result: { configOptions } });
    return;
  }
  if (message.method === "_x.ai/session/info") {
    send({ id: message.id, ...contextInfo() });
    return;
  }
  if (message.method === "session/prompt") {
    const text = message.params.prompt.map((part) => part.text ?? "").join("");
    if (text === "/slow") {
      pendingSlow = message.id;
      return;
    }
    if (text === "/context") {
      send({ id: message.id, result: { stopReason: "end_turn" } });
      return;
    }
    send({
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "OK" },
        },
      },
    });
    send({ id: message.id, result: { stopReason: "end_turn" } });
    return;
  }
  if (message.method === "session/cancel") {
    if (pendingSlow !== null) {
      send({
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "LATE_FROM_OLD_TURN" },
          },
        },
      });
      send({ id: pendingSlow, result: { stopReason: "cancelled" } });
      pendingSlow = null;
    }
    return;
  }
  if (message.id !== undefined) {
    send({ id: message.id, error: { code: -32601, message: "Method not found" } });
  }
});
