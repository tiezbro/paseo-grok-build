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

const agentPath = fileURLToPath(new URL("./fixtures/fake-grok-agent.mjs", import.meta.url));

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

async function connectProvider(logPath, env = {}) {
  const provider = createGrokBuildProvider();
  const connection = await provider.connect({
    versions: [PROVIDER_PROTOCOL_VERSION],
    capabilities: [...PROVIDER_CAPABILITIES],
    launch: {
      command: process.execPath,
      args: [agentPath],
      env: { ...process.env, FAKE_AGENT_LOG: logPath, ...env },
    },
  });
  const events = [];
  connection.onEvent((event) => events.push(event));
  return { connection, events };
}

async function openSession(connection, events, cwd, extra = {}) {
  const requestId = `open-${Math.random()}`;
  const sessionId = extra.sessionId ?? `boundary-${Math.random()}`;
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
      ...(extra.mode ? { mode: extra.mode } : {}),
    },
    history: extra.history ?? "skip",
    ...(extra.persistence ? { persistence: extra.persistence } : {}),
  });
  await waitFor(
    () => events.find((event) => event.requestId === requestId && event.type === "session.ready"),
    "session ready",
  );
  return sessionId;
}

function lastConfig(events, sessionId) {
  return events.filter((event) => event.type === "session.config" && event.sessionId === sessionId).at(-1)?.config;
}

async function request(connection, events, input) {
  const requestId = `req-${Math.random()}`;
  await connection.send({ ...input, requestId });
  return waitFor(
    () =>
      events.find(
        (event) =>
          event.requestId === requestId &&
          (event.type === "request.completed" || event.type === "request.failed"),
      ),
    input.type,
  );
}

test("session config lists native modes and applies a mode switch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-plan-test-"));
  const logPath = join(dir, "agent.ndjson");
  const { connection, events } = await connectProvider(logPath);
  try {
    const sessionId = await openSession(connection, events, dir);
    const initial = lastConfig(events, sessionId);
    assert.deepEqual(
      initial.modes.map((mode) => mode.id).sort(),
      ["ask", "default", "plan"],
    );
    assert.equal(initial.mode, undefined);

    const switched = await request(connection, events, {
      type: "session.configure",
      sessionId,
      changes: { mode: "plan" },
    });
    assert.equal(switched.type, "request.completed");
    assert.equal(lastConfig(events, sessionId).mode, "plan");
    assert.ok(readLog(logPath).some((entry) => entry.kind === "set-mode" && entry.modeId === "plan"));

    const rejected = await request(connection, events, {
      type: "session.configure",
      sessionId,
      changes: { mode: "bogus" },
    });
    assert.equal(rejected.type, "request.failed");
    assert.equal(lastConfig(events, sessionId).mode, "plan");
  } finally {
    await connection.close();
  }
});

test("an acknowledged mode survives a quiet ACP reply on create, configure and restore", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-mode-readback-"));
  const logPath = join(dir, "agent.ndjson");
  // Grok 1.0.100 sends no current_mode_update for an already selected mode.
  const launch = { FAKE_AGENT_QUIET_MODE_ACK: "1" };
  const first = await connectProvider(logPath, launch);
  let saved;
  try {
    const id = await openSession(first.connection, first.events, dir, { mode: "default" });
    assert.equal(lastConfig(first.events, id).mode, "default");
    saved = first.events.find((e) => e.type === "session.opened" && e.sessionId === id).persistence;
    const select = (mode) => request(first.connection, first.events, {
      type: "session.configure", sessionId: id, changes: { mode },
    });
    for (const mode of ["plan", "default", "ask", "plan"]) {
      assert.equal((await select(mode)).type, "request.completed");
      assert.equal(lastConfig(first.events, id).mode, mode);
    }
    assert.equal((await select("bad-mode")).type, "request.failed");
    assert.equal(lastConfig(first.events, id).mode, "plan");
  } finally {
    await first.connection.close();
  }
  const restored = await connectProvider(logPath, { ...launch, FAKE_AGENT_REPLAY_MODE: "plan" });
  try {
    const id = await openSession(restored.connection, restored.events, dir, {
      persistence: saved, history: "replay", mode: "default",
    });
    assert.equal(lastConfig(restored.events, id).mode, "default");
  } finally {
    await restored.connection.close();
  }
});

async function prompt(connection, events, sessionId, text = "Make a plan") {
  await connection.send({
    type: "session.prompt",
    sessionId,
    prompt: {
      clientMessageId: `msg-${Math.random()}`,
      delivery: "auto",
      input: { type: "message", content: [{ type: "text", text }] },
    },
  });
  return waitFor(
    () => events.find((event) => event.type === "session.permission" && event.sessionId === sessionId),
    "plan permission",
  );
}

test("plan review appears in Paseo and approval resumes execution", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-plan-test-"));
  const logPath = join(dir, "agent.ndjson");
  const { connection, events } = await connectProvider(logPath);
  try {
    const sessionId = await openSession(connection, events, dir);
    await request(connection, events, {
      type: "session.configure",
      sessionId,
      changes: { mode: "plan" },
    });

    const permission = await prompt(connection, events, sessionId);
    assert.equal(permission.request.kind, "plan");
    assert.equal(permission.request.title, "Plan");
    assert.equal(permission.request.metadata.planText, `${dir}::plan-1`);
    assert.deepEqual(
      permission.request.actions.map((action) => action.id),
      ["approve", "reject", "abandon"],
    );

    await connection.send({
      type: "session.permission",
      sessionId,
      permissionId: permission.request.id,
      response: { behavior: "allow", selectedActionId: "approve" },
    });

    const response = await waitFor(
      () => readLog(logPath).find((entry) => entry.kind === "plan-response"),
      "plan response on the wire",
    );
    assert.equal(response.outcome, "approved");
    await waitFor(() => lastConfig(events, sessionId)?.mode === "default", "default mode after approval");
  } finally {
    await connection.close();
  }
});

test("rejecting a plan returns the denial reason as feedback and keeps planning", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-plan-test-"));
  const logPath = join(dir, "agent.ndjson");
  const { connection, events } = await connectProvider(logPath);
  try {
    const sessionId = await openSession(connection, events, dir);
    await request(connection, events, { type: "session.configure", sessionId, changes: { mode: "plan" } });
    const permission = await prompt(connection, events, sessionId);

    await connection.send({
      type: "session.permission",
      sessionId,
      permissionId: permission.request.id,
      response: { behavior: "deny", selectedActionId: "reject", message: "Add a test step" },
    });

    const response = await waitFor(
      () => readLog(logPath).find((entry) => entry.kind === "plan-response"),
      "plan response on the wire",
    );
    assert.equal(response.outcome, "cancelled");
    assert.equal(response.feedback, "Add a test step");
    assert.equal(lastConfig(events, sessionId)?.mode, "plan");
  } finally {
    await connection.close();
  }
});

test("abandoning a plan returns the session to the native default mode", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-plan-test-"));
  const logPath = join(dir, "agent.ndjson");
  const { connection, events } = await connectProvider(logPath);
  try {
    const sessionId = await openSession(connection, events, dir);
    await request(connection, events, { type: "session.configure", sessionId, changes: { mode: "plan" } });
    const permission = await prompt(connection, events, sessionId);

    await connection.send({
      type: "session.permission",
      sessionId,
      permissionId: permission.request.id,
      response: { behavior: "deny", selectedActionId: "abandon" },
    });

    const response = await waitFor(
      () => readLog(logPath).find((entry) => entry.kind === "plan-response"),
      "plan response on the wire",
    );
    assert.equal(response.outcome, "abandoned");
    await waitFor(() => lastConfig(events, sessionId)?.mode === "default", "default mode after abandon");
  } finally {
    await connection.close();
  }
});

test("stopping while a plan waits ends the turn and cancels the native request", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-plan-test-"));
  const logPath = join(dir, "agent.ndjson");
  const { connection, events } = await connectProvider(logPath);
  try {
    const sessionId = await openSession(connection, events, dir);
    await request(connection, events, { type: "session.configure", sessionId, changes: { mode: "plan" } });
    await prompt(connection, events, sessionId);

    await connection.send({ type: "session.interrupt", requestId: "stop-1", sessionId });
    await waitFor(
      () => events.find((event) => event.type === "session.turn" && event.state === "canceled"),
      "canceled turn",
    );
    const response = await waitFor(
      () => readLog(logPath).find((entry) => entry.kind === "plan-response"),
      "plan response on the wire",
    );
    assert.equal(response.outcome, "cancelled");
  } finally {
    await connection.close();
  }
});

test("an empty native plan is still presented for review", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-plan-test-"));
  const logPath = join(dir, "agent.ndjson");
  const { connection, events } = await connectProvider(logPath, { FAKE_AGENT_EMPTY_PLAN: "1" });
  try {
    const sessionId = await openSession(connection, events, dir);
    await request(connection, events, { type: "session.configure", sessionId, changes: { mode: "plan" } });
    const permission = await prompt(connection, events, sessionId);

    assert.equal(permission.request.metadata.planText, "");
    assert.equal(permission.request.description, "Grok submitted an empty plan.");

    await connection.send({
      type: "session.permission",
      sessionId,
      permissionId: permission.request.id,
      response: { behavior: "allow", selectedActionId: "approve" },
    });
    const response = await waitFor(
      () => readLog(logPath).find((entry) => entry.kind === "plan-response"),
      "plan response on the wire",
    );
    assert.equal(response.outcome, "approved");
    assert.equal(response.planText, null);
  } finally {
    await connection.close();
  }
});

test("two sessions keep their own plan review", async () => {
  const first = mkdtempSync(join(tmpdir(), "grok-plan-a-"));
  const second = mkdtempSync(join(tmpdir(), "grok-plan-b-"));
  const logPath = join(first, "agent.ndjson");
  const { connection, events } = await connectProvider(logPath);
  try {
    const firstSession = await openSession(connection, events, first);
    const secondSession = await openSession(connection, events, second);
    for (const sessionId of [firstSession, secondSession]) {
      await request(connection, events, { type: "session.configure", sessionId, changes: { mode: "plan" } });
    }

    const firstPermission = await prompt(connection, events, firstSession);
    const secondPermission = await prompt(connection, events, secondSession);
    assert.equal(firstPermission.request.metadata.planText, `${first}::plan-1`);
    assert.equal(secondPermission.request.metadata.planText, `${second}::plan-1`);

    await connection.send({
      type: "session.permission",
      sessionId: firstSession,
      permissionId: firstPermission.request.id,
      response: { behavior: "allow", selectedActionId: "approve" },
    });
    await waitFor(
      () => readLog(logPath).find((entry) => entry.kind === "plan-response" && entry.cwd === first),
      "first plan response",
    );
    assert.equal(
      readLog(logPath).some((entry) => entry.kind === "plan-response" && entry.cwd === second),
      false,
    );

    await connection.send({
      type: "session.permission",
      sessionId: secondSession,
      permissionId: secondPermission.request.id,
      response: { behavior: "allow", selectedActionId: "approve" },
    });
    await waitFor(
      () => readLog(logPath).find((entry) => entry.kind === "plan-response" && entry.cwd === second),
      "second plan response",
    );
  } finally {
    await connection.close();
  }
});

test("a restored session reads back the native plan mode", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-plan-test-"));
  const logPath = join(dir, "agent.ndjson");
  const first = await connectProvider(logPath);
  let persistence;
  const sessionId = await openSession(first.connection, first.events, dir);
  try {
    await request(first.connection, first.events, {
      type: "session.configure",
      sessionId,
      changes: { mode: "plan" },
    });
    persistence = first.events.find(
      (event) => event.type === "session.opened" && event.sessionId === sessionId,
    ).persistence;
  } finally {
    await first.connection.close();
  }

  const second = await connectProvider(logPath, { FAKE_AGENT_REPLAY_MODE: "plan" });
  try {
    const restoredId = await openSession(second.connection, second.events, dir, {
      persistence,
      history: "replay",
    });
    await waitFor(() => lastConfig(second.events, restoredId)?.mode === "plan", "restored plan mode");
    assert.ok(readLog(logPath).some((entry) => entry.kind === "session-load"));
  } finally {
    await second.connection.close();
  }
});

test("the mode control works while a plan review waits", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-plan-test-"));
  const logPath = join(dir, "agent.ndjson");
  const { connection, events } = await connectProvider(logPath);
  try {
    const sessionId = await openSession(connection, events, dir);
    await request(connection, events, { type: "session.configure", sessionId, changes: { mode: "plan" } });
    const permission = await prompt(connection, events, sessionId);

    const switched = await request(connection, events, {
      type: "session.configure",
      sessionId,
      changes: { mode: "default" },
    });
    assert.equal(switched.type, "request.completed");
    assert.equal(lastConfig(events, sessionId)?.mode, "default");
    assert.ok(
      readLog(logPath).some(
        (entry) => entry.kind === "set-mode" && entry.modeId === "default",
      ),
    );

    await connection.send({
      type: "session.permission",
      sessionId,
      permissionId: permission.request.id,
      response: { behavior: "deny", selectedActionId: "abandon" },
    });
    await waitFor(
      () => readLog(logPath).find((entry) => entry.kind === "plan-response"),
      "plan response on the wire",
    );
  } finally {
    await connection.close();
  }
});

test("feedback belongs to the session that denied its own plan", async () => {
  const first = mkdtempSync(join(tmpdir(), "grok-plan-a-"));
  const second = mkdtempSync(join(tmpdir(), "grok-plan-b-"));
  const logPath = join(first, "agent.ndjson");
  const { connection, events } = await connectProvider(logPath);
  try {
    const firstSession = await openSession(connection, events, first);
    const secondSession = await openSession(connection, events, second);
    for (const sessionId of [firstSession, secondSession]) {
      await request(connection, events, { type: "session.configure", sessionId, changes: { mode: "plan" } });
    }
    const firstPermission = await prompt(connection, events, firstSession);
    const secondPermission = await prompt(connection, events, secondSession);

    await connection.send({
      type: "session.permission",
      sessionId: firstSession,
      permissionId: firstPermission.request.id,
      response: { behavior: "deny", selectedActionId: "reject", message: "Only for the first plan" },
    });
    await connection.send({
      type: "session.permission",
      sessionId: secondSession,
      permissionId: secondPermission.request.id,
      response: { behavior: "allow", selectedActionId: "approve" },
    });

    const responses = await waitFor(() => {
      const entries = readLog(logPath).filter((entry) => entry.kind === "plan-response");
      return entries.length === 2 ? entries : null;
    }, "both plan responses");
    const firstResponse = responses.find((entry) => entry.cwd === first);
    const secondResponse = responses.find((entry) => entry.cwd === second);
    assert.equal(firstResponse.feedback, "Only for the first plan");
    assert.equal(secondResponse.outcome, "approved");
    assert.equal(secondResponse.feedback, null);
  } finally {
    await connection.close();
  }
});
