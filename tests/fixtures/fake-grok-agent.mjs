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
let nextPlan = 0;
let nextRequest = 0;

const send = (message) => {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
};

const notifyMode = (session, mode) => {
  session.mode = mode;
  send({
    method: "session/update",
    params: { sessionId: session.id, update: { sessionUpdate: "current_mode_update", currentModeId: mode } },
  });
};

const finishPrompt = (session, stopReason) => {
  if (!session.pendingPrompt || session.promptReplied) return;
  session.promptReplied = true;
  send({ id: session.pendingPrompt.id, result: { stopReason } });
  session.pendingPrompt = null;
};

const planRequest = (session) => {
  nextPlan += 1;
  const planText = process.env.FAKE_AGENT_EMPTY_PLAN === "1" ? null : `${session.cwd}::plan-${nextPlan}`;
  const id = `plan-${nextPlan}`;
  session.pendingPlan = { id, planText };
  send({
    id,
    method: "_x.ai/exit_plan_mode",
    params: { sessionId: session.id, toolCallId: `call-${nextPlan}`, planContent: planText },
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
  const session = [...sessions.values()].find((candidate) => candidate.pendingPlan?.id === message.id);
  if (!session) return;
  const plan = session.pendingPlan;
  session.pendingPlan = null;
  const result = message.result ?? {};
  log({
    kind: "plan-response",
    sessionId: session.id,
    cwd: session.cwd,
    planText: plan.planText,
    outcome: result.outcome ?? null,
    feedback: result.feedback ?? null,
  });
  if (result.outcome === "approved" || result.outcome === "abandoned") {
    notifyMode(session, "default");
  }
  finishPrompt(session, "end_turn");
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
      mode: null,
      pendingPrompt: null,
      pendingPlan: null,
      promptReplied: false,
    };
    sessions.set(session.id, session);
    log({ kind: "session-new", sessionId: session.id, cwd: session.cwd });
    send({ id, result: { sessionId: session.id, configOptions: [], modes: null } });
    return;
  }
  if (method === "session/load") {
    const sessionId = params?.sessionId;
    const session = {
      id: sessionId,
      cwd: params?.cwd ?? process.cwd(),
      mode: null,
      pendingPrompt: null,
      pendingPlan: null,
      promptReplied: false,
    };
    sessions.set(sessionId, session);
    log({ kind: "session-load", sessionId, cwd: session.cwd });
    if (process.env.FAKE_AGENT_REPLAY_MODE) {
      send({
        method: "session/update",
        params: {
          sessionId,
          update: { sessionUpdate: "current_mode_update", currentModeId: process.env.FAKE_AGENT_REPLAY_MODE },
        },
      });
    }
    send({ id, result: { sessionId, configOptions: [], modes: null } });
    return;
  }
  if (method === "session/set_mode") {
    const session = sessions.get(params?.sessionId);
    if (!modes.has(params?.modeId)) {
      log({ kind: "set-mode-rejected", sessionId: params?.sessionId, modeId: params?.modeId });
      send({ id, error: { code: -32602, message: "Invalid params", data: `unknown mode id: ${params?.modeId}` } });
      return;
    }
    log({ kind: "set-mode", sessionId: params?.sessionId, modeId: params?.modeId });
    if (session && process.env.FAKE_AGENT_QUIET_MODE_ACK) session.mode = params.modeId;
    else if (session) notifyMode(session, params.modeId);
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
    session.promptReplied = false;
    log({ kind: "prompt", sessionId: session.id, mode: session.mode });
    planRequest(session);
    return;
  }
  if (method === "session/close") {
    send({ id, result: {} });
    return;
  }
  nextRequest += 1;
  send({ id, error: { code: -32601, message: `Method not found: ${method}`, data: { request: nextRequest } } });
};

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (line.trim().length === 0) return;
  handle(JSON.parse(line));
});
process.stdin.on("end", () => process.exit(0));
