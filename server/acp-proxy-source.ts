export const ACP_PROXY_SOURCE = String.raw`"use strict";
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const { createInterface } = require("node:readline");

const controlPath = process.argv[2];
const launchPath = process.argv[3];
const launch = JSON.parse(fs.readFileSync(launchPath, "utf8"));
const proxyToken = randomUUID();
const output = process.stdout;
const QUESTION_METHODS = new Set([
  "_x.ai/ask_user_question",
  "x.ai/ask_user_question",
  "ask_user_question",
]);

const child = spawn(launch.command, launch.args, {
  cwd: process.cwd(),
  env: Object.assign({}, launch.env, process.env),
  stdio: ["pipe", "pipe", "pipe"],
});
child.stderr.on("data", function () {});
child.stdin.on("error", function () {});
child.stdout.on("error", function () {});
child.on("error", function (error) {
  process.stderr.write(
    "grok question proxy: " + (error && error.message ? error.message : String(error)) + "\n",
  );
  process.exit(1);
});

let control = null;
let controlReady = false;
let controlBuffer = "";
const controlQueue = [];
function sendControl(message) {
  if (control && controlReady) {
    try {
      control.write(JSON.stringify(message) + "\n");
      return true;
    } catch (error) {
      controlReady = false;
    }
  }
  controlQueue.push(message);
  return false;
}
function flushControl() {
  while (controlQueue.length > 0 && control && controlReady) {
    const next = controlQueue.shift();
    try {
      control.write(JSON.stringify(next) + "\n");
    } catch (error) {
      controlReady = false;
      controlQueue.unshift(next);
    }
  }
}
try {
  control = net.connect(controlPath);
  control.setEncoding("utf8");
  control.on("connect", function () {
    controlReady = true;
    try {
      control.write(
        JSON.stringify({ type: "hello", proxyToken: proxyToken, pid: process.pid }) + "\n",
      );
    } catch (error) {
      controlReady = false;
    }
    flushControl();
  });
  control.on("data", function (chunk) {
    controlBuffer += chunk;
    let index = controlBuffer.indexOf("\n");
    while (index >= 0) {
      const line = controlBuffer.slice(0, index);
      controlBuffer = controlBuffer.slice(index + 1);
      if (line.trim()) {
        let message = null;
        try {
          message = JSON.parse(line);
        } catch (error) {
          message = null;
        }
        if (message) handleControl(message);
      }
      index = controlBuffer.indexOf("\n");
    }
  });
  control.on("error", function () {
    controlReady = false;
  });
  control.on("close", function () {
    controlReady = false;
  });
} catch (error) {
  control = null;
}

function readString(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function parseOption(value) {
  const label = readString(value);
  if (label !== undefined) return { label: label };
  if (!isRecord(value)) return null;
  const text =
    readString(value.label) ||
    readString(value.title) ||
    readString(value.name) ||
    readString(value.text);
  if (!text) return null;
  const description = readString(value.description);
  return description === undefined
    ? { label: text }
    : { label: text, description: description };
}
function parseQuestions(params) {
  if (!isRecord(params)) return { ok: false, message: "question params must be an object" };
  const rawQuestions = params.questions;
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    return { ok: false, message: "questions must be a non-empty array" };
  }
  const questions = [];
  for (let index = 0; index < rawQuestions.length; index += 1) {
    const raw = rawQuestions[index];
    if (!isRecord(raw)) {
      return { ok: false, message: "questions[" + index + "] must be an object" };
    }
    const text = readString(raw.question);
    if (!text) {
      return { ok: false, message: "questions[" + index + "].question is required" };
    }
    const options = [];
    if (raw.options !== undefined) {
      if (!Array.isArray(raw.options)) {
        return { ok: false, message: "questions[" + index + "].options must be an array" };
      }
      for (const option of raw.options) {
        const parsedOption = parseOption(option);
        if (!parsedOption) {
          return { ok: false, message: "questions[" + index + "].options must have labels" };
        }
        options.push(parsedOption);
      }
    }
    questions.push({
      question: text,
      header: readString(raw.header) || text,
      options: options,
      multiSelect: raw.multiSelect === true || raw.multi_select === true,
      allowOther: true,
    });
  }
  return {
    ok: true,
    sessionId: readString(params.sessionId),
    questions: questions,
  };
}
function questionTitle(questions) {
  if (questions.length === 1) return questions[0] ? questions[0].question : "Question";
  return "Ask " + String(questions.length) + " questions";
}
function writeAgent(message) {
  if (!child.stdin.writable) return false;
  try {
    child.stdin.write(JSON.stringify(message) + "\n");
    return true;
  } catch (error) {
    return false;
  }
}
function writePaseo(message) {
  try {
    output.write(JSON.stringify(message) + "\n");
  } catch (error) {
    return;
  }
}
function notify(sessionId, severity, title, description) {
  sendControl({
    type: "notice",
    sessionId: sessionId,
    severity: severity,
    title: title,
    description: description,
  });
}

let nativeSessionId = undefined;
let newSessionRequestId = undefined;
let syntheticSequence = 0;
const pendingBySynthetic = new Map();
const pendingByToken = new Map();

function rejectQuestion(requestId, code, message, sessionId) {
  writeAgent({ jsonrpc: "2.0", id: requestId, error: { code: code, message: message } });
  notify(sessionId, "error", "Grok question could not be delivered", message);
}
function expireQuestion(pending, reason) {
  if (pending.state !== "pending") return;
  if (pending.expiryTimer) {
    clearTimeout(pending.expiryTimer);
    pending.expiryTimer = null;
  }
  pendingByToken.delete(pending.questionToken);
  pending.state = "expired";
  writeAgent({
    jsonrpc: "2.0",
    id: pending.nativeRequestId,
    error: { code: -32603, message: reason },
  });
}
function handleNativeQuestion(message) {
  const requestId = message.id;
  const parsed = parseQuestions(message.params);
  if (!parsed.ok) {
    rejectQuestion(
      requestId,
      -32602,
      parsed.message,
      isRecord(message.params) ? readString(message.params.sessionId) : undefined,
    );
    return;
  }
  if (
    parsed.sessionId !== undefined &&
    nativeSessionId !== undefined &&
    parsed.sessionId !== nativeSessionId
  ) {
    rejectQuestion(
      requestId,
      -32602,
      "sessionId does not match this Grok session",
      parsed.sessionId,
    );
    return;
  }
  syntheticSequence += 1;
  const syntheticId = "grok-question-" + proxyToken + "-" + String(syntheticSequence);
  const questionToken = randomUUID();
  const pending = {
    nativeRequestId: requestId,
    syntheticId: syntheticId,
    questionToken: questionToken,
    nativeSessionId: parsed.sessionId || nativeSessionId,
    state: "pending",
    expiryTimer: null,
  };
  pendingBySynthetic.set(syntheticId, pending);
  pendingByToken.set(questionToken, pending);
  writePaseo({
    jsonrpc: "2.0",
    id: syntheticId,
    method: "session/request_permission",
    params: {
      sessionId: pending.nativeSessionId || "unknown",
      toolCall: {
        toolCallId: syntheticId,
        title: questionTitle(parsed.questions),
        kind: "other",
        status: "pending",
        content: [],
        locations: [],
        rawInput: {
          questions: parsed.questions,
          _grokQuestion: {
            proxyToken: proxyToken,
            questionToken: questionToken,
            sessionId: pending.nativeSessionId,
          },
        },
      },
      options: [{ optionId: "grok-question-allow", name: "Answer", kind: "allow_once" }],
    },
  });
}
function handleControl(message) {
  if (!isRecord(message)) return;
  if (message.type === "answer") {
    const pending = pendingByToken.get(message.questionToken);
    if (!pending || pending.state !== "pending") return;
    if (pending.expiryTimer) {
      clearTimeout(pending.expiryTimer);
      pending.expiryTimer = null;
    }
    pending.state = "answered";
    pendingByToken.delete(message.questionToken);
    if (message.error) {
      writeAgent({ jsonrpc: "2.0", id: pending.nativeRequestId, error: message.error });
    } else {
      writeAgent({ jsonrpc: "2.0", id: pending.nativeRequestId, result: message.result });
    }
    return;
  }
  if (message.type === "expire") {
    const pending = pendingByToken.get(message.questionToken);
    if (!pending || pending.state !== "pending") return;
    pendingByToken.delete(message.questionToken);
    expireQuestion(pending, readString(message.reason) || "Question not delivered.");
  }
}

createInterface({ input: child.stdout }).on("line", function (line) {
  let message = null;
  try {
    message = JSON.parse(line);
  } catch (error) {
    return;
  }
  if (!isRecord(message)) return;
  if (message.id !== undefined && !("method" in message)) {
    if (
      newSessionRequestId !== undefined &&
      String(message.id) === String(newSessionRequestId)
    ) {
      const sessionId = isRecord(message.result) ? readString(message.result.sessionId) : undefined;
      if (sessionId) nativeSessionId = sessionId;
      newSessionRequestId = undefined;
    }
  }
  if (
    "method" in message &&
    typeof message.method === "string" &&
    QUESTION_METHODS.has(message.method) &&
    message.id !== undefined &&
    message.id !== null
  ) {
    handleNativeQuestion(message);
    return;
  }
  writePaseo(message);
});

createInterface({ input: process.stdin }).on("line", function (line) {
  let message = null;
  try {
    message = JSON.parse(line);
  } catch (error) {
    return;
  }
  if (!isRecord(message)) return;
  if (
    message.id !== undefined &&
    !("method" in message) &&
    typeof message.id === "string" &&
    pendingBySynthetic.has(message.id)
  ) {
    const pending = pendingBySynthetic.get(message.id);
    pendingBySynthetic.delete(message.id);
    if (pending.state === "pending") {
      pending.expiryTimer = setTimeout(function () {
        if (pending.state !== "pending") return;
        expireQuestion(
          pending,
          "Question not delivered: the turn ended before it was answered.",
        );
      }, 300);
      pending.expiryTimer.unref();
    }
    return;
  }
  if (message.method === "session/new") {
    if (typeof message.id === "string" || typeof message.id === "number") {
      newSessionRequestId = message.id;
    }
  } else if (message.method === "session/load") {
    const sessionId = isRecord(message.params) ? readString(message.params.sessionId) : undefined;
    if (sessionId) nativeSessionId = sessionId;
  }
  writeAgent(message);
});

child.on("close", function (code) {
  try {
    if (control) control.end();
  } catch (error) {
    return;
  }
  process.exit(code === null ? 1 : code);
});
process.stdin.on("end", function () {
  if (child.stdin.writable) child.stdin.end();
});
`;
