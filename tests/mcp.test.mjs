import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PROVIDER_CAPABILITIES } from "@getpaseo/plugin/server/provider";

import { createGrokBuildProvider } from "../server/provider.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/fake-grok-mcp.mjs", import.meta.url));

function waitFor(events, predicate, timeoutMs = 8000) {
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

function readLogs(base) {
  const entries = [];
  for (const name of readdirSync(join(base, ".."))) {
    if (!name.startsWith("fake-grok-mcp") || !name.endsWith(".ndjson")) continue;
    const path = join(base, "..", name);
    for (const line of readFileSync(path, "utf8").trim().split("\n")) {
      if (line) entries.push(JSON.parse(line));
    }
  }
  return entries;
}

function logFiles(dir) {
  return readdirSync(dir)
    .filter((name) => name.startsWith("fake-grok-mcp") && name.endsWith(".ndjson"))
    .map((name) => {
      const lines = readFileSync(join(dir, name), "utf8").trim().split("\n");
      return lines.filter(Boolean).map((line) => JSON.parse(line));
    });
}

async function openProvider(mode, mcpServers = {}) {
  const dir = mkdtempSync(join(tmpdir(), "grok-mcp-test-"));
  const logBase = join(dir, "fake-grok-mcp");
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([, value]) => typeof value === "string"),
  );
  env.FAKE_GROK_LOG = logBase;
  env.FAKE_GROK_MODE = mode;

  const provider = createGrokBuildProvider();
  const connection = await provider.connect({
    versions: [1],
    capabilities: [...PROVIDER_CAPABILITIES],
    clientInfo: { name: "mcp-test", version: "1.0.0" },
    launch: { command: process.execPath, args: [FIXTURE], env },
  });
  const events = [];
  connection.onEvent((event) => events.push(event));
  const sessionId = "paseo-session-1";
  await connection.send({
    type: "session.open",
    requestId: "open-1",
    sessionId,
    config: { cwd: dir, env: {}, mcpServers, settings: {}, persist: false },
    history: "skip",
  });
  await waitFor(events, (event) => event.type === "session.ready" && event.requestId === "open-1");
  return { connection, events, dir, sessionId };
}

async function prompt(connection, sessionId = "paseo-session-1") {
  await connection.send({
    type: "session.prompt",
    sessionId,
    prompt: {
      clientMessageId: "client-1",
      delivery: "auto",
      input: { type: "message", content: [{ type: "text", text: "Use the MCP tool" }] },
    },
  });
}

function incomingResult(dir) {
  const entries = readLogs(join(dir, "log"));
  return entries.find(
    (entry) =>
      entry.direction === "in" &&
      typeof entry.message?.id === "number" &&
      entry.message.id >= 901 &&
      ("result" in entry.message || "error" in entry.message),
  );
}

function newSession(dir) {
  return readLogs(join(dir, "log")).find((entry) => entry.event === "session-new");
}

test("passes host MCP servers to the native session", async () => {
  const { connection, dir } = await openProvider("form", {
    echo: { type: "stdio", command: "echo-mcp", args: ["--flag"], env: { TOKEN: "secret" } },
    remote: { type: "http", url: "http://127.0.0.1:9/mcp", headers: { Authorization: "Bearer x" } },
    stream: { type: "sse", url: "http://127.0.0.1:9/sse" },
  });
  try {
    const session = newSession(dir);
    assert.deepEqual(session.params.mcpServers, [
      {
        name: "echo",
        command: "echo-mcp",
        args: ["--flag"],
        env: [{ name: "TOKEN", value: "secret" }],
      },
      {
        type: "http",
        name: "remote",
        url: "http://127.0.0.1:9/mcp",
        headers: [{ name: "Authorization", value: "Bearer x" }],
      },
      { type: "sse", name: "stream", url: "http://127.0.0.1:9/sse", headers: [] },
    ]);
  } finally {
    await connection.close();
  }
});

test("shows a form and submits typed content to the original request", async () => {
  const { connection, events, dir } = await openProvider("form");
  try {
    await prompt(connection);
    const permission = await waitFor(events, (event) => event.type === "session.permission");
    assert.equal(permission.request.kind, "question");
    assert.equal(permission.request.name, "mcp_elicit");
    assert.match(permission.request.title, /echo/);
    const questions = permission.request.input.questions;
    assert.equal(questions.length, 6);
    assert.deepEqual(questions.map((question) => question.header), [
      "Name",
      "Count",
      "Confirm",
      "Color",
      "Tags",
      "Note",
    ]);
    assert.deepEqual(questions[3].options.map((option) => option.label), ["Red", "Blue", "Green"]);
    assert.equal(questions[4].multiSelect, true);
    assert.match(permission.request.description, /Name: string required/);

    await connection.send({
      type: "session.permission",
      sessionId: "paseo-session-1",
      permissionId: permission.request.id,
      response: {
        behavior: "allow",
        updatedInput: {
          answers: {
            Name: "Ada",
            Count: "3",
            Confirm: "yes",
            Color: "Blue",
            Tags: "one, three",
            Note: "hi",
          },
        },
      },
    });
    await waitFor(events, (event) => event.type === "session.turn" && event.state === "completed");
    assert.deepEqual(incomingResult(dir).message.result, {
      outcome: "accept",
      content: {
        name: "Ada",
        count: 3,
        confirm: true,
        color: "blue",
        tags: ["one", "three"],
        note: "hi",
      },
    });
  } finally {
    await connection.close();
  }
});

test("rejects an invalid form locally and asks again", async () => {
  const { connection, events, dir } = await openProvider("form");
  try {
    await prompt(connection);
    const first = await waitFor(events, (event) => event.type === "session.permission");
    await connection.send({
      type: "session.permission",
      sessionId: "paseo-session-1",
      permissionId: first.request.id,
      response: {
        behavior: "allow",
        updatedInput: {
          answers: { Name: "Al", Count: "x", Confirm: "yes", Color: "purple", Note: "toolong" },
        },
      },
    });
    const second = await waitFor(
      events,
      (event) => event.type === "session.permission" && event.request.id !== first.request.id,
    );
    assert.equal(second.request.input.round, 2);
    assert.match(second.request.description, /Not submitted:/);
    assert.match(second.request.description, /Name must be at least 3/);
    assert.match(second.request.description, /Count must be a number/);
    assert.match(second.request.description, /Color must be one of Red, Blue, Green/);
    assert.equal(incomingResult(dir), undefined);

    await connection.send({
      type: "session.permission",
      sessionId: "paseo-session-1",
      permissionId: second.request.id,
      response: {
        behavior: "allow",
        updatedInput: {
          answers: { Name: "Ada", Count: "4", Confirm: "no", Color: "red", Note: "ok" },
        },
      },
    });
    await waitFor(events, (event) => event.type === "session.turn" && event.state === "completed");
    assert.deepEqual(incomingResult(dir).message.result, {
      outcome: "accept",
      content: { name: "Ada", count: 4, confirm: false, color: "red", note: "ok" },
    });
  } finally {
    await connection.close();
  }
});

test("deny and cancel end the native wait", async () => {
  for (const [interrupt, outcome] of [
    [false, "decline"],
    [true, "cancel"],
  ]) {
    const { connection, events, dir } = await openProvider("form");
    try {
      await prompt(connection);
      const permission = await waitFor(events, (event) => event.type === "session.permission");
      await connection.send({
        type: "session.permission",
        sessionId: "paseo-session-1",
        permissionId: permission.request.id,
        response: { behavior: "deny", interrupt },
      });
      await waitFor(events, (event) => event.type === "session.turn" && event.state === "completed");
      assert.deepEqual(incomingResult(dir).message.result, { outcome });
    } finally {
      await connection.close();
    }
  }
});

test("shows a URL consent and reports the browser completion", async () => {
  const { connection, events, dir } = await openProvider("url");
  try {
    await prompt(connection);
    const permission = await waitFor(events, (event) => event.type === "session.permission");
    assert.equal(permission.request.name, "mcp_auth");
    assert.equal(permission.request.input.mode, "url");
    assert.equal(permission.request.input.url, "http://127.0.0.1:1/authorize");
    assert.match(permission.request.description, /http:\/\/127\.0\.0\.1:1\/authorize/);

    await connection.send({
      type: "session.permission",
      sessionId: "paseo-session-1",
      permissionId: permission.request.id,
      response: { behavior: "allow" },
    });
    await waitFor(events, (event) => event.type === "session.notice" && /authorization completed/.test(event.notice.title));
    await waitFor(events, (event) => event.type === "session.turn" && event.state === "completed");
    assert.deepEqual(incomingResult(dir).message.result, { outcome: "accept" });
  } finally {
    await connection.close();
  }
});

test("reports a malformed MCP request to the native side", async () => {
  const { connection, events, dir } = await openProvider("malformed");
  try {
    await prompt(connection);
    await waitFor(events, (event) => event.type === "session.notice" && /could not be delivered/.test(event.notice.title));
    await waitFor(events, (event) => event.type === "session.turn" && event.state === "completed");
    assert.equal(incomingResult(dir).message.error.code, -32602);
    assert.equal(
      events.some((event) => event.type === "session.permission"),
      false,
    );
  } finally {
    await connection.close();
  }
});

test("two sessions keep their own MCP answer", async () => {
  const { connection, events, dir } = await openProvider("form");
  const second = "paseo-session-2";
  try {
    const secondDir = join(dir, "two");
    mkdirSync(secondDir, { recursive: true });
    await connection.send({
      type: "session.open",
      requestId: "open-2",
      sessionId: second,
      config: { cwd: secondDir, env: {}, mcpServers: {}, settings: {}, persist: false },
      history: "skip",
    });
    await waitFor(events, (event) => event.type === "session.ready" && event.requestId === "open-2");
    await prompt(connection);
    await prompt(connection, second);
    const firstPermission = await waitFor(
      events,
      (event) => event.type === "session.permission" && event.sessionId === "paseo-session-1",
    );
    const secondPermission = await waitFor(
      events,
      (event) => event.type === "session.permission" && event.sessionId === second,
    );
    assert.notEqual(firstPermission.request.id, secondPermission.request.id);

    await connection.send({
      type: "session.permission",
      sessionId: "paseo-session-1",
      permissionId: firstPermission.request.id,
      response: {
        behavior: "allow",
        updatedInput: { answers: { Name: "Ada", Count: "3", Confirm: "yes", Color: "red" } },
      },
    });
    await connection.send({
      type: "session.permission",
      sessionId: second,
      permissionId: secondPermission.request.id,
      response: {
        behavior: "allow",
        updatedInput: { answers: { Name: "Bob", Count: "5", Confirm: "no", Color: "blue" } },
      },
    });
    await waitFor(
      events,
      (event) => event.type === "session.turn" && event.state === "completed" && event.sessionId === "paseo-session-1",
    );
    await waitFor(
      events,
      (event) => event.type === "session.turn" && event.state === "completed" && event.sessionId === second,
    );
    const answers = logFiles(dir)
      .map(
        (entries) =>
          entries.find(
            (entry) =>
              entry.direction === "in" &&
              typeof entry.message?.id === "number" &&
              entry.message.id >= 901 &&
              entry.message.result?.outcome === "accept",
          )?.message.result.content?.name,
      )
      .filter(Boolean)
      .sort();
    assert.deepEqual(answers, ["Ada", "Bob"]);
  } finally {
    await connection.close();
  }
});


test("an answer must come from the owning session", async () => {
  const { connection, events, dir } = await openProvider("form");
  const second = "paseo-session-2";
  try {
    const secondDir = join(dir, "two");
    mkdirSync(secondDir, { recursive: true });
    await connection.send({
      type: "session.open",
      requestId: "open-2",
      sessionId: second,
      config: { cwd: secondDir, env: {}, mcpServers: {}, settings: {}, persist: false },
      history: "skip",
    });
    await waitFor(events, (event) => event.type === "session.ready" && event.requestId === "open-2");
    await prompt(connection);
    await prompt(connection, second);
    const first = await waitFor(
      events,
      (event) => event.type === "session.permission" && event.sessionId === "paseo-session-1",
    );
    const secondPermission = await waitFor(
      events,
      (event) => event.type === "session.permission" && event.sessionId === second,
    );
    await connection.send({
      type: "session.permission",
      sessionId: second,
      permissionId: first.request.id,
      response: {
        behavior: "allow",
        updatedInput: { answers: { Name: "Mallory", Count: "2", Confirm: "yes", Color: "red" } },
      },
    });
    await waitFor(
      events,
      (event) => event.type === "session.notice" && event.notice.title === "MCP form answer rejected",
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(
      logFiles(dir).some((entries) =>
        entries.some(
          (entry) =>
            entry.direction === "in" &&
            typeof entry.message?.id === "number" &&
            entry.message.id >= 901 &&
            entry.message.result?.content?.name === "Mallory",
        ),
      ),
      false,
    );
    assert.equal(
      events.some(
        (event) =>
          event.type === "session.permission_resolved" &&
          event.permissionId === first.request.id,
      ),
      false,
    );

    await connection.send({
      type: "session.permission",
      sessionId: "paseo-session-1",
      permissionId: first.request.id,
      response: {
        behavior: "allow",
        updatedInput: { answers: { Name: "Alice", Count: "3", Confirm: "yes", Color: "blue" } },
      },
    });
    await waitFor(
      events,
      (event) =>
        event.type === "session.turn" &&
        event.state === "completed" &&
        event.sessionId === "paseo-session-1",
    );
    const aliceAccepted = () =>
      logFiles(dir).filter((entries) =>
        entries.some(
          (entry) =>
            entry.direction === "in" &&
            typeof entry.message?.id === "number" &&
            entry.message.id >= 901 &&
            entry.message.result?.content?.name === "Alice",
        ),
      ).length;
    assert.equal(aliceAccepted(), 1);

    await connection.send({
      type: "session.permission",
      sessionId: "paseo-session-1",
      permissionId: first.request.id,
      response: {
        behavior: "allow",
        updatedInput: { answers: { Name: "Grace", Count: "4", Confirm: "no", Color: "green" } },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(aliceAccepted(), 1);
    assert.equal(
      logFiles(dir).some((entries) =>
        entries.some(
          (entry) =>
            entry.direction === "in" &&
            typeof entry.message?.id === "number" &&
            entry.message.id >= 901 &&
            entry.message.result?.content?.name === "Grace",
        ),
      ),
      false,
    );

    await connection.send({
      type: "session.permission",
      sessionId: second,
      permissionId: secondPermission.request.id,
      response: {
        behavior: "allow",
        updatedInput: { answers: { Name: "Bobby", Count: "8", Confirm: "no", Color: "green" } },
      },
    });
    await waitFor(
      events,
      (event) =>
        event.type === "session.turn" &&
        event.state === "completed" &&
        event.sessionId === second,
    );
    assert.equal(
      logFiles(dir).some((entries) =>
        entries.some(
          (entry) =>
            entry.direction === "in" &&
            typeof entry.message?.id === "number" &&
            entry.message.id >= 901 &&
            entry.message.result?.content?.name === "Bobby",
        ),
      ),
      true,
    );
  } finally {
    await connection.close();
  }
});
