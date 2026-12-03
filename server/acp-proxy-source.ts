export const SESSION_SPEED_DESCRIPTION = "Request priority processing for this session";

export const ACP_PROXY_SOURCE = String.raw`"use strict";
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const { createInterface } = require("node:readline");

const CURRENT_SESSION_ID = "__paseo_current_session__";
const controlPath = process.argv[2];
const launchPath = process.argv[3];
const methodsPath = process.argv[4];
const launch = JSON.parse(fs.readFileSync(launchPath, "utf8"));
const methods = new Set(JSON.parse(fs.readFileSync(methodsPath, "utf8")));
const proxyToken = randomUUID();
const output = process.stdout;
const STDERR_LIMIT = 16384;
const STARTUP_FAILURE_WAIT_MS = 10000;
const childStderr = { text: "", truncated: false };
let discardStderrUntilNewline = false;
let initializeRequestId = undefined;
let initializeSettled = false;
let initializeFailureSent = false;
let childExit = null;
let childExitTimer = null;

const child = spawn(launch.command, launch.args, {
  cwd: process.cwd(),
  env: process.env,
  stdio: ["pipe", "pipe", "pipe"],
});
child.stderr.setEncoding("utf8");
child.stderr.on("data", function (chunk) {
  // Keep draining to avoid backpressure, but only retain the startup window.
  if (initializeSettled || initializeFailureSent) return;
  let piece = String(chunk);
  if (discardStderrUntilNewline) {
    const discardBreak = piece.indexOf("\n");
    if (discardBreak === -1) return;
    discardStderrUntilNewline = false;
    piece = piece.slice(discardBreak + 1);
    if (!piece) return;
  }
  childStderr.text += piece;
  while (childStderr.text.length > STDERR_LIMIT) {
    const cut = childStderr.text.length - STDERR_LIMIT;
    const newline = childStderr.text.indexOf("\n", cut);
    // Drop the partial first line so a truncated tail never starts with a
    // value whose key was cut off.
    if (newline === -1) {
      childStderr.text = "";
      childStderr.truncated = true;
      discardStderrUntilNewline = true;
      break;
    }
    childStderr.text = childStderr.text.slice(newline + 1);
    childStderr.truncated = true;
  }
});
child.stdin.on("error", function () {});
child.stdout.on("error", function () {});
child.on("error", function (error) {
  childExit = {
    code: null,
    signal: null,
    error: error && error.message ? error.message : String(error),
  };
  settleStartupFailure();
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

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function readString(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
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
    proxyToken: proxyToken,
    sessionId: sessionId,
    severity: severity,
    title: title,
    description: description,
  });
}

// The stderr above belongs only to this proxy's child. It is written only to
// this connection's pending initialize response, never to a global last-error.
// Obvious credentials are redacted before the error can enter task history.
function redactCredentials(text) {
  return text
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]")
    .replace(
      /((?:api[_-]?key|apikey|x-api-key|access[_-]?token|refresh[_-]?token|authorization|token|password|secret)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi,
      "$1[redacted]",
    );
}
let exitStarted = false;
function exitAfterChild() {
  if (exitStarted) return;
  exitStarted = true;
  try {
    if (control) control.end();
  } catch (error) {
    return;
  }
  process.exit(childExit && typeof childExit.code === "number" ? childExit.code : 1);
}
function sendInitializeFailure() {
  if (initializeFailureSent || initializeSettled) return false;
  if (initializeRequestId === undefined || childExit === null) return false;
  initializeFailureSent = true;
  if (childExitTimer !== null) {
    clearTimeout(childExitTimer);
    childExitTimer = null;
  }
  const stderr = redactCredentials(childStderr.text.trim());
  const status = childExit.error
    ? "spawn error: " + childExit.error
    : childExit.signal
      ? "signal " + childExit.signal
      : "exit code " + (childExit.code === null || childExit.code === undefined ? "unknown" : childExit.code);
  const detail = stderr
    ? "\n" + (childStderr.truncated ? "[stderr truncated]\n" : "") + stderr
    : "";
  const message =
    "ACP agent process exited before initialization completed (" + status + ")" + detail;
  const finish = setTimeout(exitAfterChild, 5000);
  try {
    output.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: initializeRequestId,
        error: { code: -32603, message: message },
      }) + "\n",
      function () {
        clearTimeout(finish);
        exitAfterChild();
      },
    );
  } catch (error) {
    clearTimeout(finish);
    exitAfterChild();
  }
  return true;
}
function settleStartupFailure() {
  if (initializeFailureSent) return;
  if (initializeSettled) {
    exitAfterChild();
    return;
  }
  if (initializeRequestId !== undefined) {
    sendInitializeFailure();
    return;
  }
  if (childExitTimer === null) {
    childExitTimer = setTimeout(function () {
      childExitTimer = null;
      if (!initializeFailureSent) exitAfterChild();
    }, STARTUP_FAILURE_WAIT_MS);
  }
}

let nativeSessionId = undefined;
let newSessionRequestId = undefined;
let vendorSequence = 0;
const pendingByVendor = new Map();
const pendingBySynthetic = new Map();

// One proxy follows one native ACP session. The egress adapter keys the same
// selection by Grok's x-grok-conv-id on the actual Responses request.
const path = require("node:path");
const dailySpeedDirectory = path.join(process.env.XDG_STATE_HOME || path.join(require("node:os").homedir(), ".local", "state"), "grok-build-speed", "daily");
const speedDirectory = process.env.GROK_BUILD_SPEED_DIR ||
  (fs.existsSync(path.join(dailySpeedDirectory, "enabled")) ? dailySpeedDirectory : undefined);
const speedModels = new Set(["grok-4.6", "grok-4.7", "composer-2.5"]);
let speedOptions = [];
function speedFile() {
  if (!speedDirectory || !path.isAbsolute(speedDirectory) ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(nativeSessionId || "")) return null;
  if (speedOptions.some(option => option.id === "fast")) return null;
  const model = speedOptions.find(option => option.id === "model");
  if (!model || !speedModels.has(model.currentValue)) return null;
  const info = fs.statSync(speedDirectory, { throwIfNoEntry: false });
  if (!info || !info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) return null;
  return path.join(speedDirectory, nativeSessionId + ".fast");
}
function withSpeed(options) {
  speedOptions = options;
  const file = speedFile();
  return file ? options.concat({ type: "boolean", category: "other", id: "fast", name: "Fast",
    description: ${JSON.stringify(SESSION_SPEED_DESCRIPTION)}, currentValue: fs.existsSync(file) }) : options;
}
function vendorIdFor() {
  vendorSequence += 1;
  return "grok-vendor-" + proxyToken + "-" + String(vendorSequence);
}
function clearFallback(pending) {
  if (pending.fallback) {
    clearTimeout(pending.fallback);
    pending.fallback = null;
  }
}
function handleVendorRequest(message) {
  const vendorId = vendorIdFor();
  const pending = {
    vendorId: vendorId,
    nativeRequestId: message.id,
    nativeSessionId: nativeSessionId,
    syntheticId: undefined,
    state: "pending",
    fallback: null,
  };
  pendingByVendor.set(vendorId, pending);
  sendControl({
    type: "vendor",
    proxyToken: proxyToken,
    vendorId: vendorId,
    method: message.method,
    params: message.params,
    nativeSessionId: nativeSessionId,
  });
}
function handleControl(message) {
  if (!isRecord(message)) return;
  if (message.type === "show") {
    const pending = pendingByVendor.get(message.vendorId);
    if (!pending || pending.state !== "pending" || !isRecord(message.message)) return;
    const synthetic = message.message;
    const syntheticKey = String(synthetic.id);
    pending.syntheticId = synthetic.id;
    pendingBySynthetic.set(syntheticKey, pending.vendorId);
    writePaseo(synthetic);
    return;
  }
  if (message.type === "hold") {
    const pending = pendingByVendor.get(message.vendorId);
    if (pending && pending.state === "pending") {
      pending.hold = true;
      clearFallback(pending);
    }
    return;
  }
  if (message.type === "answer") {
    const pending = pendingByVendor.get(message.vendorId);
    if (!pending || pending.state !== "pending") return;
    clearFallback(pending);
    pending.state = "answered";
    pendingByVendor.delete(message.vendorId);
    if (message.error) {
      writeAgent({ jsonrpc: "2.0", id: pending.nativeRequestId, error: message.error });
    } else {
      writeAgent({ jsonrpc: "2.0", id: pending.nativeRequestId, result: message.result });
    }
    return;
  }
  if (message.type === "expire") {
    const pending = pendingByVendor.get(message.vendorId);
    if (!pending || pending.state !== "pending") return;
    clearFallback(pending);
    pending.state = "expired";
    pendingByVendor.delete(message.vendorId);
    writeAgent({
      jsonrpc: "2.0",
      id: pending.nativeRequestId,
      error: {
        code: -32603,
        message: readString(message.reason) || "Vendor request was not delivered.",
      },
    });
  }
}
function handleSyntheticResponse(message) {
  const syntheticKey = String(message.id);
  const vendorId = pendingBySynthetic.get(syntheticKey);
  if (!vendorId) return false;
  pendingBySynthetic.delete(syntheticKey);
  const pending = pendingByVendor.get(vendorId);
  if (pending) {
    sendControl({
      type: "response",
      proxyToken: proxyToken,
      vendorId: vendorId,
      message: message,
    });
    if (pending.state === "pending" && !pending.hold) {
      pending.fallback = setTimeout(function () {
        if (pending.state !== "pending") return;
        pending.state = "expired";
        pendingByVendor.delete(vendorId);
        writeAgent({
          jsonrpc: "2.0",
          id: pending.nativeRequestId,
          error: { code: -32603, message: "Vendor request was not answered." },
        });
        notify(
          pending.nativeSessionId,
          "warning",
          "Grok request not delivered",
          "The turn ended before the request was answered.",
        );
      }, 1000);
      pending.fallback.unref();
    }
  }
  return true;
}
function rewriteSession(message) {
  if (!isRecord(message.params)) return message;
  if (message.params.sessionId !== CURRENT_SESSION_ID) return message;
  if (!nativeSessionId) return message;
  return Object.assign({}, message, {
    params: Object.assign({}, message.params, { sessionId: nativeSessionId }),
  });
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
      initializeRequestId !== undefined &&
      String(message.id) === String(initializeRequestId)
    ) {
      initializeSettled = true;
      childStderr.text = "";
      childStderr.truncated = false;
      discardStderrUntilNewline = false;
      if (childExitTimer !== null) {
        clearTimeout(childExitTimer);
        childExitTimer = null;
      }
    }
    if (
      newSessionRequestId !== undefined &&
      String(message.id) === String(newSessionRequestId)
    ) {
      const sessionId = isRecord(message.result) ? readString(message.result.sessionId) : undefined;
      if (sessionId) nativeSessionId = sessionId;
      newSessionRequestId = undefined;
    }
  }
  if (speedDirectory) {
    if (isRecord(message.result) && Array.isArray(message.result.configOptions)) {
      message.result.configOptions = withSpeed(message.result.configOptions);
    } else if (message.params?.update?.sessionUpdate === "config_option_update" &&
               Array.isArray(message.params.update.configOptions)) {
      message.params.update.configOptions = withSpeed(message.params.update.configOptions);
    }
  }
  if (
    typeof message.method === "string" &&
    methods.has(message.method) &&
    message.id !== undefined &&
    message.id !== null
  ) {
    handleVendorRequest(message);
    return;
  }
  if (message.method === "session/update" && isRecord(message.params)) {
    const update = message.params.update;
    if (
      isRecord(update) &&
      update.sessionUpdate === "current_mode_update"
    ) {
      sendControl({
        type: "notification",
        proxyToken: proxyToken,
        method: message.method,
        params: message.params,
        nativeSessionId: nativeSessionId,
      });
    }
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
    pendingBySynthetic.has(String(message.id))
  ) {
    handleSyntheticResponse(message);
    return;
  }
  if (speedDirectory && message.method === "session/set_config_option" && message.params?.configId === "fast") {
    try {
      const file = speedFile();
      if (file) {
        if (message.params.sessionId !== nativeSessionId || typeof message.params.value !== "boolean") {
          writePaseo({ jsonrpc: "2.0", id: message.id, error: { code: -32602, message: "Invalid Fast selection" } });
          return;
        }
        if (message.params.value) fs.closeSync(fs.openSync(file, "a", 0o600));
        else fs.rmSync(file, { force: true });
        writePaseo({ jsonrpc: "2.0", id: message.id, result: { configOptions: withSpeed(speedOptions) } });
        return;
      }
    } catch (error) {
      writePaseo({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "Cannot save session speed" } });
      return;
    }
  }
  if (message.method === "initialize") {
    if (message.id !== undefined && message.id !== null) {
      if (initializeRequestId === undefined) {
        initializeRequestId = message.id;
        initializeSettled = false;
      }
      if (childExit !== null && String(message.id) === String(initializeRequestId)) {
        if (sendInitializeFailure() || initializeFailureSent) return;
      }
    }
  } else if (message.method === "session/new") {
    if (typeof message.id === "string" || typeof message.id === "number") {
      newSessionRequestId = message.id;
    }
  } else if (message.method === "session/load") {
    const sessionId = isRecord(message.params) ? readString(message.params.sessionId) : undefined;
    if (sessionId) nativeSessionId = sessionId;
  }
  writeAgent(rewriteSession(message));
});

child.on("close", function (code, signal) {
  childExit = {
    code: code,
    signal: signal,
    error: childExit && childExit.error ? childExit.error : null,
  };
  settleStartupFailure();
});
process.stdin.on("end", function () {
  if (child.stdin.writable) child.stdin.end();
  if (childExit !== null && !initializeFailureSent) exitAfterChild();
});
`;
