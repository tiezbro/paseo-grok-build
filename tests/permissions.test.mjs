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

async function openSession(connection, events, cwd) {
  const requestId = `open-${Math.random()}`;
  const sessionId = `boundary-${Math.random()}`;
  await connection.send({
    type: "session.open",
    requestId,
    sessionId,
    config: { cwd, env: {}, mcpServers: {}, settings: {}, persist: true },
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

function nextPermission(events, sessionId) {
  return waitFor(
    () => events.find((event) => event.type === "session.permission" && event.sessionId === sessionId),
    "permission request",
  ).then((event) => event.request);
}

const permissionResponses = (logPath) =>
  readLog(logPath).filter((entry) => entry.kind === "permission-response");

test("the session advertises only Grok's native modes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-permission-test-"));
  const { connection, events } = await connectProvider(join(dir, "agent.ndjson"));
  try {
    const sessionId = await openSession(connection, events, dir);
    const modes = lastConfig(events, sessionId).modes;
    assert.deepEqual(modes.map((mode) => mode.id).sort(), ["ask", "default", "plan"]);
    assert.equal(modes.some((mode) => mode.id === "full-access"), false);
  } finally {
    await connection.close();
  }
});

test("a real permission request waits for the user and returns the chosen native option", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-permission-test-"));
  const logPath = join(dir, "agent.ndjson");
  const { connection, events } = await connectProvider(logPath);
  try {
    const sessionId = await openSession(connection, events, dir);
    const finished = prompt(connection, events, sessionId);
    const request = await nextPermission(events, sessionId);
    assert.equal(request.kind, "tool");
    assert.deepEqual(
      request.actions.map((action) => [action.id, action.behavior]),
      [
        ["allow-edits-session", "allow"],
        ["allow-once", "allow"],
        ["reject-once", "deny"],
      ],
    );
    assert.equal(
      events.some((event) => event.type === "session.permission_resolved"),
      false,
    );
    assert.equal(permissionResponses(logPath).length, 0);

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

test("rejecting a request ends the turn without approving it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-permission-test-"));
  const logPath = join(dir, "agent.ndjson");
  const { connection, events } = await connectProvider(logPath);
  try {
    const sessionId = await openSession(connection, events, dir);
    const finished = prompt(connection, events, sessionId);
    const request = await nextPermission(events, sessionId);
    await connection.send({
      type: "session.permission",
      sessionId,
      permissionId: request.id,
      response: { behavior: "deny", selectedActionId: "reject-once", message: "stop" },
    });
    assert.equal((await finished).state, "canceled");
    assert.deepEqual(permissionResponses(logPath)[0].outcome, {
      outcome: "selected",
      optionId: "reject-once",
    });
  } finally {
    await connection.close();
  }
});

test("stopping while a request waits sends cancelled and never approves", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-permission-test-"));
  const logPath = join(dir, "agent.ndjson");
  const { connection, events } = await connectProvider(logPath);
  try {
    const sessionId = await openSession(connection, events, dir);
    const finished = prompt(connection, events, sessionId);
    await nextPermission(events, sessionId);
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
