import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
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
