import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync as makeTemp } from "node:fs";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { CURRENT_SESSION_ID, createAcpLaunchBridge } from "../server/acp-launch-bridge.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/fake-grok.mjs", import.meta.url));

function waitFor(events, predicate, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      const found = events.find(predicate);
      if (found) return resolve(found);
      if (Date.now() - started > timeoutMs) {
        return reject(new Error(`timed out; events: ${JSON.stringify(events)}`));
      }
      setTimeout(check, 10);
    };
    check();
  });
}

test("rewrites the current-session sentinel and forwards mode notifications", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-launch-bridge-"));
  const logPath = join(dir, "fake-grok.ndjson");
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([, value]) => typeof value === "string"),
  );
  env.FAKE_GROK_LOG = logPath;
  env.FAKE_GROK_MODE = "single";
  const bridge = await createAcpLaunchBridge({
    launch: { command: process.execPath, args: [FIXTURE], env },
    methods: [],
  });
  const launchDescription = JSON.parse(readFileSync(bridge.command[3], "utf8"));
  assert.deepEqual(launchDescription, { command: process.execPath, args: [FIXTURE] });
  assert.equal(JSON.stringify(launchDescription).includes("FAKE_GROK_LOG"), false);
  const notifications = [];
  bridge.onNotification((notification) => notifications.push(notification));
  const child = spawn(bridge.command[0], bridge.command.slice(1), {
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const replies = [];
  createInterface({ input: child.stdout }).on("line", (line) => {
    try {
      replies.push(JSON.parse(line));
    } catch {
      return;
    }
  });
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  try {
    send({ id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } });
    await waitFor(replies, (message) => message.id === 1);
    send({ id: 2, method: "session/new", params: { cwd: dir, mcpServers: [] } });
    const created = await waitFor(replies, (message) => message.id === 2);
    const nativeSessionId = created.result.sessionId;

    send({
      id: 3,
      method: "session/set_mode",
      params: { sessionId: CURRENT_SESSION_ID, modeId: "plan" },
    });
    await waitFor(replies, (message) => message.id === 3);
    const notification = await waitFor(
      notifications,
      (entry) => entry.method === "session/update",
    );
    assert.equal(notification.nativeSessionId, nativeSessionId);

    const logged = readFileSync(logPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .find((entry) => entry.direction === "in" && entry.message.method === "session/set_mode");
    assert.equal(logged.message.params.sessionId, nativeSessionId);
  } finally {
    child.kill();
    await bridge.close();
  }
});

test(
  "cleans its temporary directory when a setup write fails",
  { skip: process.platform === "win32" },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "grok-bridge-cleanup-"));
    const bridgeUrl = new URL("../server/acp-launch-bridge.ts", import.meta.url).href;
    const script = join(root, "fail.mjs");
    writeFileSync(
      script,
      `import { createAcpLaunchBridge } from ${JSON.stringify(bridgeUrl)};\n` +
        `process.env.TMPDIR = ${JSON.stringify(root)};\n` +
        "try {\n" +
        '  await createAcpLaunchBridge({ launch: { command: "grok", args: [], env: {} }, methods: [] });\n' +
        "  process.exit(2);\n" +
        "} catch {\n" +
        "  process.exit(0);\n" +
        "}\n",
    );
    try {
      const child = spawn(
        "bash",
        [
          "-c",
          `ulimit -f 1; exec ${JSON.stringify(process.execPath)} --experimental-strip-types ${JSON.stringify(script)}`,
        ],
        { env: { ...process.env, TMPDIR: root }, stdio: "ignore" },
      );
      const code = await new Promise((resolve) => child.once("exit", (value) => resolve(value)));
      assert.equal(code, 0);
      assert.deepEqual(
        readdirSync(root).filter((name) => name.startsWith("paseo-grok-bridge-")),
        [],
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
