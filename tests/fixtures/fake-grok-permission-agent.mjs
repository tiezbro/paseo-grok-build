import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const log = (entry) => {
  if (process.env.FAKE_AGENT_LOG) {
    appendFileSync(process.env.FAKE_AGENT_LOG, `${JSON.stringify(entry)}\n`);
  }
};

const modes = new Set(["plan", "ask", "default"]);
const sessions = new Map();
let nextSession = 0;

const send = (message) => {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
};

const finishPrompt = (session, stopReason) => {
  if (!session.pendingPrompt) return;
  send({ id: session.pendingPrompt.id, result: { stopReason } });
  session.pendingPrompt = null;
};

const permissionOptions = [
  { optionId: "allow-edits-session", name: "Yes, allow edits in project/ and memory for this session", kind: "allow_always" },
  { optionId: "allow-once", name: "Yes", kind: "allow_once" },
  { optionId: "reject-once", name: "No, and tell Grok what to do differently", kind: "reject_once" },
];

const askPermission = (session) => {
  const toolCallId = `call-${nextSession}-${String(session.pendingPrompt.id)}`;
  const id = `permission-${toolCallId}`;
  session.pendingPermission = { id, toolCallId };
  send({
    id,
    method: "session/request_permission",
    params: {
      sessionId: session.id,
      toolCall: {
        toolCallId,
        title: "Write `proof.txt`",
        kind: "edit",
        status: "pending",
        rawInput: { file_path: "proof.txt", content: "evidence" },
      },
      options: permissionOptions,
    },
  });
};

const handle = (message) => {
  if (message.method && message.id !== undefined) {
    handleRequest(message);
    return;
  }
  if (message.method) {
    if (message.method === "session/cancel") {
      const session = sessions.get(message.params?.sessionId);
      if (session) {
        log({ kind: "cancel", sessionId: session.id });
        finishPrompt(session, "cancelled");
      }
    }
    return;
  }
  const session = [...sessions.values()].find(
    (candidate) => candidate.pendingPermission?.id === message.id,
  );
  if (!session) return;
  const pending = session.pendingPermission;
  session.pendingPermission = null;
  const outcome = message.result?.outcome ?? null;
  log({
    kind: "permission-response",
    sessionId: session.id,
    toolCallId: pending.toolCallId,
    outcome,
  });
  const allowed = outcome?.outcome === "selected" && String(outcome.optionId).startsWith("allow");
  send({
    method: "session/update",
    params: {
      sessionId: session.id,
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: pending.toolCallId,
        status: allowed ? "completed" : "failed",
        ...(allowed
          ? { content: [{ type: "content", content: { type: "text", text: "wrote proof.txt" } }] }
          : { content: [{ type: "content", content: { type: "text", text: "User rejected the execution for tool `write`" } }] }),
      },
    },
  });
  finishPrompt(session, allowed ? "end_turn" : "cancelled");
};

const handleRequest = (message) => {
  const { id, method, params } = message;
  if (method === "initialize") {
    send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
    return;
  }
  if (method === "session/new") {
    nextSession += 1;
    const session = {
      id: `fake-${process.pid}-${nextSession}`,
      cwd: params?.cwd ?? process.cwd(),
      pendingPrompt: null,
      pendingPermission: null,
    };
    sessions.set(session.id, session);
    log({ kind: "session-new", sessionId: session.id, cwd: session.cwd, meta: params?._meta ?? null });
    send({ id, result: { sessionId: session.id, configOptions: [], modes: null } });
    return;
  }
  if (method === "session/load") {
    const sessionId = params?.sessionId;
    const session = {
      id: sessionId,
      cwd: params?.cwd ?? process.cwd(),
      pendingPrompt: null,
      pendingPermission: null,
    };
    sessions.set(sessionId, session);
    log({ kind: "session-load", sessionId, cwd: session.cwd, meta: params?._meta ?? null });
    send({ id, result: { sessionId, configOptions: [], modes: null } });
    return;
  }
  if (method === "session/set_mode") {
    if (!modes.has(params?.modeId)) {
      send({ id, error: { code: -32602, message: "Invalid params", data: `unknown mode id: ${params?.modeId}` } });
      return;
    }
    log({ kind: "set-mode", sessionId: params?.sessionId, modeId: params?.modeId });
    send({ id, result: {} });
    return;
  }
  if (method === "session/prompt") {
    const session = sessions.get(params?.sessionId);
    if (!session) {
      send({ id, error: { code: -32602, message: "Invalid params" } });
      return;
    }
    session.pendingPrompt = { id };
    log({ kind: "prompt", sessionId: session.id });
    askPermission(session);
    return;
  }
  if (method === "session/cancel" || method === "session/close") {
    send({ id, result: {} });
    return;
  }
  send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
};

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (line.trim().length === 0) return;
  handle(JSON.parse(line));
});
process.stdin.on("end", () => process.exit(0));
