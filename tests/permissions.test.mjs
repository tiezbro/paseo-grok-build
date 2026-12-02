import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  PROVIDER_CAPABILITIES,
  PROVIDER_PROTOCOL_VERSION,
} from "@getpaseo/plugin/server/provider";

import { createGrokBuildProvider } from "../server/provider.ts";

const agentPath = fileURLToPath(new URL("./fixtures/fake-grok-permission-agent.mjs", import.meta.url));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, message = "condition", timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = check();
    if (value) return value;
    await sleep(10);
  }
  throw new Error(`timed out waiting for ${message}`);
}

function readLog(path) {
  try {
    return readFileSync(path, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

async function connectProvider(logPath) {
  const provider = createGrokBuildProvider();
  const connection = await provider.connect({
    versions: [PROVIDER_PROTOCOL_VERSION],
    capabilities: [...PROVIDER_CAPABILITIES],
    launch: {
      command: process.execPath,
      args: [agentPath],
      env: { ...process.env, FAKE_AGENT_LOG: logPath },
    },
  });
  const events = [];
  connection.onEvent((event) => events.push(event));
  return { connection, events };
}

async function openSession(connection, events, cwd, mode) {
  const requestId = `open-${Math.random()}`;
  const sessionId = `boundary-${Math.random()}`;
  await connection.send({
    type: "session.open",
    requestId,
    sessionId,
    config: {
      cwd,
      env: {},
      mcpServers: {},
      settings: {},
      persist: true,
      ...(mode ? { mode } : {}),
    },
    history: "skip",
  });
  await waitFor(
    () => events.find((event) => event.requestId === requestId && event.type === "session.ready"),
    "session ready",
  );
  return sessionId;
}

function lastConfig(events, sessionId) {
  return events.filter((event) => event.type === "session.config" && event.sessionId === sessionId).at(-1)
    ?.config;
}

async function configure(connection, events, sessionId, changes) {
  const requestId = `configure-${Math.random()}`;
  await connection.send({ type: "session.configure", requestId, sessionId, changes });
  return waitFor(
    () =>
      events.find(
        (event) =>
          event.requestId === requestId &&
          (event.type === "request.completed" || event.type === "request.failed"),
      ),
    "session configure",
  );
}

function prompt(connection, events, sessionId) {
  const clientMessageId = `msg-${Math.random()}`;
  const turnId = `acp:${clientMessageId}`;
  const done = waitFor(
    () =>
      events.find((event) => event.type === "session.turn" && event.turnId === turnId && event.state !== "started"),
    "turn outcome",
  );
  void connection.send({
    type: "session.prompt",
    sessionId,
    prompt: {
      clientMessageId,
      delivery: "auto",
      input: { type: "message", content: [{ type: "text", text: "write proof.txt" }] },
    },
  });
  return done;
}

const seenPermissions = new WeakMap();

function permissionRequest(events, sessionId) {
  const seen = seenPermissions.get(events) ?? new Set();
  seenPermissions.set(events, seen);
  return waitFor(
    () =>
      events.find(
        (event) =>
          event.type === "session.permission" &&
          event.sessionId === sessionId &&
          !seen.has(event.request.id),
      ),
    "permission request",
  ).then((event) => {
    seen.add(event.request.id);
    return event.request;
  });
}

const permissionResponses = (logPath) =>
  readLog(logPath).filter((entry) => entry.kind === "permission-response");

test("catalog exposes full access as an unattended mode", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-permission-test-"));
  const { connection, events } = await connectProvider(join(dir, "agent.ndjson"));
  try {
    const sessionId = await openSession(connection, events, dir);
    const config = lastConfig(events, sessionId);
    const fullAccess = config.modes.find((mode) => mode.id === "full-access");
    assert.equal(fullAccess.label, "Full access");
    assert.equal(fullAccess.isUnattended, true);
    assert.equal(config.mode, undefined);
  } finally {
    await connection.close();
  }
});

test("full access switches to the native default mode and approves allow-once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-permission-test-"));
  const logPath = join(dir, "agent.ndjson");
  const { connection, events } = await connectProvider(logPath);
  try {
    const sessionId = await openSession(connection, events, dir);
    const switched = await configure(connection, events, sessionId, { mode: "full-access" });
    assert.equal(switched.type, "request.completed");
    assert.equal(lastConfig(events, sessionId).mode, "full-access");
    assert.ok(readLog(logPath).some((entry) => entry.kind === "set-mode" && entry.modeId === "default"));

    const turn = await prompt(connection, events, sessionId);
    assert.equal(turn.state, "completed");
    assert.equal(
      events.some((event) => event.type === "session.permission"),
      false,
    );
    assert.deepEqual(permissionResponses(logPath)[0].outcome, {
      outcome: "selected",
      optionId: "allow-once",
    });
  } finally {
    await connection.close();
  }
});

test("a restricted session surfaces Grok's native actions and returns the chosen one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-permission-test-"));
  const logPath = join(dir, "agent.ndjson");
  const { connection, events } = await connectProvider(logPath);
  try {
    const sessionId = await openSession(connection, events, dir);
    const finished = prompt(connection, events, sessionId);
    const request = await permissionRequest(events, sessionId);
    assert.equal(request.kind, "tool");
    assert.equal(request.title, "Write `proof.txt`");
    assert.deepEqual(
      request.actions.map((action) => [action.id, action.label, action.behavior]),
      [
        ["allow-edits-session", "Yes, allow edits in project/ and memory for this session", "allow"],
        ["allow-once", "Yes", "allow"],
        ["reject-once", "No, and tell Grok what to do differently", "deny"],
      ],
    );

    await connection.send({
      type: "session.permission",
      sessionId,
      permissionId: request.id,
      response: { behavior: "allow", selectedActionId: "allow-once" },
    });

    assert.equal((await finished).state, "completed");
    assert.deepEqual(permissionResponses(logPath)[0].outcome, {
      outcome: "selected",
      optionId: "allow-once",
    });
  } finally {
    await connection.close();
  }
});

test("remembering and rejecting keep the native option ids", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-permission-test-"));
  const logPath = join(dir, "agent.ndjson");
  const { connection, events } = await connectProvider(logPath);
  try {
    const sessionId = await openSession(connection, events, dir);

    const firstTurn = prompt(connection, events, sessionId);
    const first = await permissionRequest(events, sessionId);
    await connection.send({
      type: "session.permission",
      sessionId,
      permissionId: first.id,
      response: { behavior: "allow", selectedActionId: "allow-edits-session" },
    });
    assert.equal((await firstTurn).state, "completed");
    assert.deepEqual(permissionResponses(logPath)[0].outcome, {
      outcome: "selected",
      optionId: "allow-edits-session",
    });

    const secondTurn = prompt(connection, events, sessionId);
    const second = await permissionRequest(events, sessionId);
    await connection.send({
      type: "session.permission",
      sessionId,
      permissionId: second.id,
      response: { behavior: "deny", selectedActionId: "reject-once", message: "stop" },
    });
    assert.equal((await secondTurn).state, "canceled");
    assert.deepEqual(permissionResponses(logPath)[1].outcome, {
      outcome: "selected",
      optionId: "reject-once",
    });
  } finally {
    await connection.close();
  }
});

test("stopping while a permission waits sends cancelled and never approves", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-permission-test-"));
  const logPath = join(dir, "agent.ndjson");
  const { connection, events } = await connectProvider(logPath);
  try {
    const sessionId = await openSession(connection, events, dir);
    const finished = prompt(connection, events, sessionId);
    await permissionRequest(events, sessionId);
    await connection.send({ type: "session.interrupt", requestId: "stop-1", sessionId });
    assert.equal((await finished).state, "canceled");
    const response = await waitFor(
      () => permissionResponses(logPath)[0],
      "cancelled permission on the wire",
    );
    assert.deepEqual(response.outcome, { outcome: "cancelled" });
  } finally {
    await connection.close();
  }
});

test("a reloaded full-access session approves without asking again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-permission-test-"));
  const logPath = join(dir, "agent.ndjson");
  const { connection, events } = await connectProvider(logPath);
  try {
    const sessionId = await openSession(connection, events, dir, "full-access");
    assert.equal(lastConfig(events, sessionId).mode, "full-access");
    await waitFor(
      () => readLog(logPath).some((entry) => entry.kind === "set-mode" && entry.modeId === "default"),
      "native default mode applied after open",
    );

    const turn = await prompt(connection, events, sessionId);
    assert.equal(turn.state, "completed");
    assert.equal(
      events.some((event) => event.type === "session.permission"),
      false,
    );
    assert.deepEqual(permissionResponses(logPath)[0].outcome, {
      outcome: "selected",
      optionId: "allow-once",
    });
  } finally {
    await connection.close();
  }
});

test("two live sessions keep their own permission modes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-permission-test-"));
  const logPath = join(dir, "agent.ndjson");
  const { connection, events } = await connectProvider(logPath);
  try {
    const fullAccessSession = await openSession(connection, events, dir, "full-access");
    assert.equal((await prompt(connection, events, fullAccessSession)).state, "completed");
    assert.equal(
      events.some((event) => event.type === "session.permission" && event.sessionId === fullAccessSession),
      false,
    );

    const restrictedSession = await openSession(connection, events, dir, "default");
    const restrictedTurn = prompt(connection, events, restrictedSession);
    const request = await permissionRequest(events, restrictedSession);
    assert.equal(request.kind, "tool");
    await connection.send({
      type: "session.permission",
      sessionId: restrictedSession,
      permissionId: request.id,
      response: { behavior: "allow", selectedActionId: "allow-once" },
    });
    assert.equal((await restrictedTurn).state, "completed");

    assert.equal((await prompt(connection, events, fullAccessSession)).state, "completed");
    assert.equal(
      events.some((event) => event.type === "session.permission" && event.sessionId === fullAccessSession),
      false,
    );
    assert.equal(permissionResponses(logPath).filter((entry) => entry.outcome?.optionId === "allow-once").length, 3);
  } finally {
    await connection.close();
  }
});
