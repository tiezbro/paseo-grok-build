import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const logPath = process.env.FAKE_GROK_LOG;
const envDump = process.env.FAKE_GROK_ENV_DUMP;
const mode = process.env.FAKE_GROK_MODE ?? "single";

if (envDump) {
  writeFileSync(
    `${envDump}.${process.pid}.json`,
    JSON.stringify({ ...process.env, __cwd: process.cwd() }),
  );
}

const record = (entry) => {
  if (logPath) appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
};
const send = (message) => {
  const wire = { jsonrpc: "2.0", ...message };
  record({ direction: "out", message: wire });
  process.stdout.write(`${JSON.stringify(wire)}\n`);
};

const questionMode = mode === "crash" ? "single" : mode;
const questions = {
  single: [
    {
      question: "Choose a colour",
      options: [{ label: "Blue", description: "Blue label" }, { label: "Green" }],
      multiSelect: false,
    },
  ],
  multi: [
    {
      question: "Pick colours",
      options: [{ label: "Blue" }, { label: "Green" }, { label: "Red" }],
      multiSelect: true,
    },
    { question: "Any notes?", options: [], multiSelect: false },
  ],
  malformed: [],
}[questionMode] ?? [];

const sessionId = `native-fake-${process.pid}`;
let promptRequestId = null;
let questionRequestId = null;
let promptCount = 0;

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
    send({ id: message.id, result: { sessionId } });
    return;
  }

  if (message.method === "session/set_mode") {
    send({ id: message.id, result: {} });
    send({
      method: "session/update",
      params: {
        sessionId,
        update: { sessionUpdate: "current_mode_update", currentModeId: message.params?.modeId },
      },
    });
    return;
  }

  if (message.method === "session/prompt") {
    promptRequestId = message.id;
    promptCount += 1;
    questionRequestId = 99 + promptCount;
    send({
      id: questionRequestId,
      method: "_x.ai/ask_user_question",
      params: { sessionId, toolCallId: "tool-call-1", questions, mode: "default" },
    });
    if (mode === "crash") setTimeout(() => process.exit(1), 20);
    return;
  }

  if (message.method === "session/cancel") {
    if (promptRequestId !== null) {
      send({ id: promptRequestId, result: { stopReason: "cancelled" } });
      promptRequestId = null;
    }
    return;
  }

  if (message.id === questionRequestId && ("result" in message || "error" in message)) {
    if (promptRequestId !== null) {
      send({
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "QUESTION_RESULT_RECORDED" },
          },
        },
      });
      send({ id: promptRequestId, result: { stopReason: "end_turn" } });
      promptRequestId = null;
    }
  }
});
