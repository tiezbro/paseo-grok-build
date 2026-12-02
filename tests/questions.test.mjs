import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PROVIDER_CAPABILITIES } from "@getpaseo/plugin/server/provider";

import { createGrokBuildProvider } from "../server/provider.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/fake-grok.mjs", import.meta.url));

function waitFor(events, predicate, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      const found = events.find(predicate);
      if (found) {
        resolve(found);
        return;
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error(`timed out; events: ${JSON.stringify(events)}`));
        return;
      }
      setTimeout(check, 10);
    };
    check();
  });
}

function waitUntil(predicate, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      if (predicate()) {
        resolve(undefined);
        return;
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error("timed out waiting for condition"));
        return;
      }
      setTimeout(check, 10);
    };
    check();
  });
}

function readLog(path) {
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function openProvider(mode) {
  const dir = mkdtempSync(join(tmpdir(), "grok-question-test-"));
  const logPath = join(dir, "fake-grok.ndjson");
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([, value]) => typeof value === "string"),
  );
  env.FAKE_GROK_LOG = logPath;
  env.FAKE_GROK_MODE = mode;

  const provider = createGrokBuildProvider();
  const connection = await provider.connect({
    versions: [1],
    capabilities: [...PROVIDER_CAPABILITIES],
    clientInfo: { name: "question-test", version: "1.0.0" },
    launch: { command: process.execPath, args: [FIXTURE], env },
  });
  const events = [];
  connection.onEvent((event) => events.push(event));
  await connection.send({
    type: "session.open",
    requestId: "open-1",
    sessionId: "paseo-session-1",
    config: { cwd: dir, env: {}, mcpServers: {}, settings: {}, persist: false },
    history: "skip",
  });
  await waitFor(events, (event) => event.type === "session.ready" && event.requestId === "open-1");
  return { connection, events, logPath };
}

async function prompt(connection, text = "Please ask me a question") {
  await connection.send({
    type: "session.prompt",
    sessionId: "paseo-session-1",
    prompt: {
      clientMessageId: "client-1",
      delivery: "auto",
      input: { type: "message", content: [{ type: "text", text }] },
    },
  });
}

function incomingAnswer(logPath) {
  return readLog(logPath).find(
    (entry) =>
      entry.direction === "in" &&
      entry.message.id === 100 &&
      ("result" in entry.message || "error" in entry.message),
  );
}

test("delivers a single-choice answer to the original native request", async () => {
  const { connection, events, logPath } = await openProvider("single");
  try {
    await prompt(connection);
    const permission = await waitFor(
      events,
      (event) => event.type === "session.permission",
    );

    assert.equal(permission.sessionId, "paseo-session-1");
    assert.equal(permission.request.kind, "question");
    assert.equal(permission.request.name, "ask_user_question");
    assert.deepEqual(permission.request.input.questions, [
      {
        question: "Choose a colour",
        header: "Choose a colour",
        options: [{ label: "Blue", description: "Blue label" }, { label: "Green" }],
        multiSelect: false,
        allowOther: true,
      },
    ]);

    await connection.send({
      type: "session.permission",
      sessionId: "paseo-session-1",
      permissionId: permission.request.id,
      response: {
        behavior: "allow",
        updatedInput: { answers: { "Choose a colour": "Blue" } },
      },
    });
    await waitFor(
      events,
      (event) => event.type === "session.turn" && event.state === "completed",
    );

    assert.deepEqual(incomingAnswer(logPath).message.result, {
      outcome: "accepted",
      answers: { "Choose a colour": "Blue" },
      annotations: {},
    });
  } finally {
    await connection.close();
  }
});

test("delivers multi-select and free-text answers", async () => {
  const { connection, events, logPath } = await openProvider("multi");
  try {
    await prompt(connection);
    const permission = await waitFor(
      events,
      (event) => event.type === "session.permission",
    );
    await connection.send({
      type: "session.permission",
      sessionId: "paseo-session-1",
      permissionId: permission.request.id,
      response: {
        behavior: "allow",
        updatedInput: { answers: { "Pick colours": "Blue, Green", "Any notes?": "A note" } },
      },
    });
    await waitFor(
      events,
      (event) => event.type === "session.turn" && event.state === "completed",
    );

    assert.deepEqual(incomingAnswer(logPath).message.result, {
      outcome: "accepted",
      answers: { "Pick colours": "Blue, Green", "Any notes?": "A note" },
      annotations: {},
    });
  } finally {
    await connection.close();
  }
});

test("sends a user skip as a cancelled native answer", async () => {
  const { connection, events, logPath } = await openProvider("single");
  try {
    await prompt(connection);
    const permission = await waitFor(
      events,
      (event) => event.type === "session.permission",
    );
    await connection.send({
      type: "session.permission",
      sessionId: "paseo-session-1",
      permissionId: permission.request.id,
      response: { behavior: "deny", message: "Dismissed by user" },
    });
    await waitFor(
      events,
      (event) => event.type === "session.turn" && event.state === "completed",
    );

    assert.deepEqual(incomingAnswer(logPath).message.result, { outcome: "cancelled" });
  } finally {
    await connection.close();
  }
});

test("reports a question that cannot be parsed instead of showing it", async () => {
  const { connection, events, logPath } = await openProvider("malformed");
  try {
    await prompt(connection);
    await waitFor(
      events,
      (event) => event.type === "session.turn" && event.state === "completed",
    );

    assert.equal(events.some((event) => event.type === "session.permission"), false);
    const notice = await waitFor(
      events,
      (event) =>
        event.type === "session.notice" && event.sessionId === "paseo-session-1",
    );
    assert.equal(notice.notice.severity, "error");
    assert.match(notice.notice.description ?? "", /questions must be a non-empty array/);

    assert.equal(incomingAnswer(logPath).message.error.code, -32602);
  } finally {
    await connection.close();
  }
});

test("does not deliver a late answer after the turn is stopped", async () => {
  const { connection, events, logPath } = await openProvider("single");
  try {
    await prompt(connection);
    const permission = await waitFor(
      events,
      (event) => event.type === "session.permission",
    );

    await connection.send({
      type: "session.interrupt",
      requestId: "interrupt-1",
      sessionId: "paseo-session-1",
    });
    await waitFor(events, (event) => event.type === "request.completed" && event.requestId === "interrupt-1");
    await waitFor(events, (event) => event.type === "session.turn" && event.state === "canceled");
    const expired = await waitFor(
      events,
      (event) => event.type === "session.notice" && event.sessionId === "paseo-session-1",
    );
    assert.match(expired.notice.description ?? "", /turn ended/);

    await connection.send({
      type: "session.permission",
      sessionId: "paseo-session-1",
      permissionId: permission.request.id,
      response: {
        behavior: "allow",
        updatedInput: { answers: { "Choose a colour": "Blue" } },
      },
    });
    const late = await waitFor(
      events,
      (event) =>
        event.type === "session.notice" &&
        event.sessionId === "paseo-session-1" &&
        /no longer active/.test(event.notice.description ?? ""),
    );
    assert.equal(late.notice.severity, "warning");

    await waitUntil(() => incomingAnswer(logPath) !== undefined);
    const answer = incomingAnswer(logPath);
    assert.equal(answer.message.error.code, -32603);
    assert.equal(
      readLog(logPath).some(
        (entry) => entry.direction === "in" && entry.message.result?.outcome === "accepted",
      ),
      false,
    );
  } finally {
    await connection.close();
  }
});

test("clears a pending question when the Grok transport drops", async () => {
  const { connection, events } = await openProvider("crash");
  try {
    await prompt(connection);
    const permission = await waitFor(
      events,
      (event) => event.type === "session.permission",
    );
    await waitFor(events, (event) => event.type === "session.runtime_failed");
    const resolved = await waitFor(
      events,
      (event) =>
        event.type === "session.permission_resolved" &&
        event.permissionId === permission.request.id,
    );
    assert.equal(resolved.sessionId, "paseo-session-1");
    const notice = await waitFor(
      events,
      (event) =>
        event.type === "session.notice" &&
        /transport disconnected/.test(event.notice.description ?? ""),
    );
    assert.equal(notice.notice.severity, "warning");
  } finally {
    await connection.close();
  }
});

test("two sessions on one connection get distinct question requests", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-question-multi-session-"));
  const logPath = join(dir, "fake-grok.ndjson");
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([, value]) => typeof value === "string"),
  );
  env.FAKE_GROK_LOG = logPath;
  env.FAKE_GROK_MODE = "single";

  const provider = createGrokBuildProvider();
  const connection = await provider.connect({
    versions: [1],
    capabilities: [...PROVIDER_CAPABILITIES],
    clientInfo: { name: "question-test", version: "1.0.0" },
    launch: { command: process.execPath, args: [FIXTURE], env },
  });
  const events = [];
  connection.onEvent((event) => events.push(event));
  try {
    for (const [sessionId, requestId, text] of [
      ["paseo-session-a", "open-a", "First session"],
      ["paseo-session-b", "open-b", "Second session"],
    ]) {
      await connection.send({
        type: "session.open",
        requestId,
        sessionId,
        config: { cwd: dir, env: {}, mcpServers: {}, settings: {}, persist: false },
        history: "skip",
      });
      await waitFor(events, (event) => event.type === "session.ready" && event.requestId === requestId);
      await connection.send({
        type: "session.prompt",
        sessionId,
        prompt: {
          clientMessageId: `client-${sessionId}`,
          delivery: "auto",
          input: { type: "message", content: [{ type: "text", text }] },
        },
      });
    }

    const permissionA = await waitFor(
      events,
      (event) => event.type === "session.permission" && event.sessionId === "paseo-session-a",
    );
    const permissionB = await waitFor(
      events,
      (event) => event.type === "session.permission" && event.sessionId === "paseo-session-b",
    );
    assert.notEqual(permissionA.request.id, permissionB.request.id);

    await connection.send({
      type: "session.permission",
      sessionId: "paseo-session-a",
      permissionId: permissionA.request.id,
      response: {
        behavior: "allow",
        updatedInput: { answers: { "Choose a colour": "Blue" } },
      },
    });
    await connection.send({
      type: "session.permission",
      sessionId: "paseo-session-b",
      permissionId: permissionB.request.id,
      response: {
        behavior: "allow",
        updatedInput: { answers: { "Choose a colour": "Green" } },
      },
    });
    await waitFor(
      events,
      (event) =>
        event.type === "session.turn" &&
        event.state === "completed" &&
        event.sessionId === "paseo-session-a",
    );
    await waitFor(
      events,
      (event) =>
        event.type === "session.turn" &&
        event.state === "completed" &&
        event.sessionId === "paseo-session-b",
    );

    const answers = readLog(logPath)
      .filter(
        (entry) =>
          entry.direction === "in" &&
          entry.message.id === 100 &&
          entry.message.result?.outcome === "accepted",
      )
      .map((entry) => entry.message.result.answers["Choose a colour"]);
    assert.deepEqual(answers.sort(), ["Blue", "Green"]);
  } finally {
    await connection.close();
  }
});

test("does not treat ordinary chat text as the answer", async () => {
  const { connection, events, logPath } = await openProvider("single");
  try {
    await prompt(connection);
    const permission = await waitFor(
      events,
      (event) => event.type === "session.permission",
    );

    await connection.send({
      type: "session.prompt",
      sessionId: "paseo-session-1",
      prompt: {
        clientMessageId: "client-2",
        delivery: "auto",
        input: { type: "message", content: [{ type: "text", text: "Blue" }] },
      },
    });

    await waitFor(events, () => incomingAnswer(logPath) !== undefined);
    assert.equal("result" in incomingAnswer(logPath).message, false);
    assert.equal(incomingAnswer(logPath).message.error.code, -32603);
    assert.equal(
      readLog(logPath).some(
        (entry) => entry.direction === "in" && entry.message.result?.outcome === "accepted",
      ),
      false,
    );
  } finally {
    await connection.close();
  }
});
