import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import test, { after } from "node:test";

import { ACP_PROXY_SOURCE } from "../server/acp-proxy-source.ts";

const FIXTURES = mkdtempSync(join(tmpdir(), "paseo-acp-proxy-fixtures-"));

after(() => rmSync(FIXTURES, { recursive: true, force: true }));

function fixture(name, source) {
  const path = join(FIXTURES, name);
  writeFileSync(path, source);
  return path;
}

function startProxy(fakeChild) {
  const directory = mkdtempSync(join(tmpdir(), "paseo-acp-proxy-test-"));
  const proxyPath = join(directory, "proxy.cjs");
  const launchPath = join(directory, "launch.json");
  const methodsPath = join(directory, "methods.json");
  const controlPath = join(directory, "control.sock");
  writeFileSync(proxyPath, ACP_PROXY_SOURCE);
  writeFileSync(launchPath, JSON.stringify({ command: process.execPath, args: [fakeChild] }));
  writeFileSync(methodsPath, "[]");
  const child = spawn(process.execPath, [proxyPath, controlPath, launchPath, methodsPath], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  const received = [];
  const pending = [];
  const waiters = [];
  createInterface({ input: child.stdout }).on("line", (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    received.push(message);
    const waiter = waiters.shift();
    if (waiter) waiter.resolve(message);
    else pending.push(message);
  });
  const next = (timeoutMs = 3000) => {
    if (pending.length > 0) return Promise.resolve(pending.shift());
    return new Promise((resolve, reject) => {
      const waiter = { resolve };
      waiters.push(waiter);
      const timer = setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        reject(new Error("timed out waiting for proxy output"));
      }, timeoutMs);
      const resolveOnce = resolve;
      waiter.resolve = (message) => {
        clearTimeout(timer);
        resolveOnce(message);
      };
    });
  };
  return {
    child,
    received,
    send(message) {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    },
    next,
    close() {
      try {
        child.kill("SIGKILL");
      } catch {
        // already gone
      }
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

const failA = fixture("fail-a.cjs", 'process.stderr.write("FAKE-A-STDERR\\n"); process.exit(7);\n');
const failB = fixture("fail-b.cjs", 'process.stderr.write("FAKE-B-STDERR\\n"); process.exit(8);\n');
const failDelayed = fixture(
  "fail-delayed.cjs",
  'setTimeout(() => { process.stderr.write("FAKE-DELAYED-STDERR\\n"); process.exit(7); }, 150);\n',
);
const longStderr = fixture(
  "long-stderr.cjs",
  'process.stderr.write("A".repeat(20000) + "\\nTAIL-MARKER\\n"); process.exit(9);\n',
);
const truncatedSecret = fixture(
  "truncated-secret.cjs",
  'process.stderr.write("SECRET-FRAGMENT " + "X".repeat(20000) + "\\nvisible-tail-line\\n"); process.exit(9);\n',
);
const chunkedPartialLine = fixture(
  "chunked-partial-line.cjs",
  [
    'process.stderr.write("P".repeat(20000));',
    "setTimeout(() => {",
    '  process.stderr.write("DROPPED-PARTIAL-CHUNK-NO-NEWLINE");',
    "  setTimeout(() => {",
    '    process.stderr.write("\\nGOOD-DIAGNOSTIC-LINE\\n");',
    "    process.exit(9);",
    "  }, 40);",
    "}, 40);",
    "",
  ].join("\n"),
);
const normal = fixture(
  "normal.cjs",
  [
    'const readline = require("node:readline");',
    'const rl = readline.createInterface({ input: process.stdin });',
    "rl.on(\"line\", (line) => {",
    "  let message;",
    "  try { message = JSON.parse(line); } catch { return; }",
    "  if (message.method === \"initialize\") {",
    '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } }) + "\\n");',
    "  }",
    "});",
    'process.stdin.on("end", () => process.exit(0));',
    "",
  ].join("\n"),
);
const lateStderr = fixture(
  "late-stderr.cjs",
  [
    'const readline = require("node:readline");',
    'const rl = readline.createInterface({ input: process.stdin });',
    "rl.on(\"line\", (line) => {",
    "  let message;",
    "  try { message = JSON.parse(line); } catch { return; }",
    "  if (message.method === \"initialize\") {",
    '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } }) + "\\n");',
    '    process.stderr.write("LATE-STDERR-AFTER-INITIALIZE\\n");',
    "    setTimeout(() => process.exit(0), 50);",
    "  }",
    "});",
    'process.stdin.on("end", () => process.exit(0));',
    "",
  ].join("\n"),
);
const secretStderr = fixture(
  "secret-stderr.cjs",
  'process.stderr.write(\'{"api_key": "SYNTHETIC-JSON-KEY", "Authorization": "Bearer SYNTHETIC-JSON-BEARER", "note": "visible"}\\nAuthorization: Bearer SYNTHETIC-BEARER\\napi_key=SYNTHETIC-API-KEY\\nvisible failure line\\n\'); process.exit(9);\n',
);
const protocolError = fixture(
  "protocol-error.cjs",
  [
    'const readline = require("node:readline");',
    'const rl = readline.createInterface({ input: process.stdin });',
    "rl.on(\"line\", (line) => {",
    "  let message;",
    "  try { message = JSON.parse(line); } catch { return; }",
    "  if (message.method === \"initialize\") {",
    '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: "AUTH REQUIRED" } }) + "\\n");',
    "  }",
    "});",
    'process.stdin.on("end", () => process.exit(0));',
    "",
  ].join("\n"),
);

function initialize(id) {
  return { jsonrpc: "2.0", id, method: "initialize", params: {} };
}

test("child exits before initialize: the later initialize gets that child's stderr and exit code", async () => {
  const proxy = startProxy(failA);
  try {
    await delay(300);
    proxy.send(initialize(41));
    const message = await proxy.next();
    assert.equal(message.id, 41);
    assert.match(message.error.message, /exit code 7/);
    assert.match(message.error.message, /FAKE-A-STDERR/);
    await delay(300);
    assert.equal(proxy.received.length, 1);
  } finally {
    proxy.close();
  }
});

test("initialize before child exit: the pending initialize gets that child's stderr and exit code", async () => {
  const proxy = startProxy(failDelayed);
  try {
    proxy.send(initialize(42));
    const message = await proxy.next();
    assert.equal(message.id, 42);
    assert.match(message.error.message, /exit code 7/);
    assert.match(message.error.message, /FAKE-DELAYED-STDERR/);
    await delay(300);
    assert.equal(proxy.received.length, 1);
  } finally {
    proxy.close();
  }
});

test("successful initialize is forwarded and no startup failure is injected", async () => {
  const proxy = startProxy(normal);
  try {
    proxy.send(initialize(43));
    const message = await proxy.next();
    assert.equal(message.id, 43);
    assert.deepEqual(message.result, { protocolVersion: 1, agentCapabilities: {} });
    await delay(300);
    assert.equal(proxy.received.length, 1);
  } finally {
    proxy.close();
  }
});

test("stderr after a successful initialize is drained and discarded", async () => {
  const proxy = startProxy(lateStderr);
  try {
    proxy.send(initialize(48));
    const message = await proxy.next();
    assert.equal(message.id, 48);
    assert.deepEqual(message.result, { protocolVersion: 1, agentCapabilities: {} });
    await delay(500);
    assert.equal(proxy.received.length, 1);
  } finally {
    proxy.close();
  }
});

test("obvious credentials are redacted before the error is delivered", async () => {
  const proxy = startProxy(secretStderr);
  try {
    proxy.send(initialize(49));
    const message = await proxy.next();
    assert.equal(message.id, 49);
    assert.match(message.error.message, /exit code 9/);
    assert.match(message.error.message, /\[redacted\]/);
    assert.match(message.error.message, /visible failure line/);
    assert.match(message.error.message, /"note": "visible"/);
    assert.doesNotMatch(message.error.message, /SYNTHETIC-BEARER/);
    assert.doesNotMatch(message.error.message, /SYNTHETIC-API-KEY/);
    assert.doesNotMatch(message.error.message, /SYNTHETIC-JSON-KEY/);
    assert.doesNotMatch(message.error.message, /SYNTHETIC-JSON-BEARER/);
  } finally {
    proxy.close();
  }
});

test("a native protocol error is forwarded unchanged", async () => {
  const proxy = startProxy(protocolError);
  try {
    proxy.send(initialize(44));
    const message = await proxy.next();
    assert.equal(message.id, 44);
    assert.equal(message.error.message, "AUTH REQUIRED");
    assert.doesNotMatch(message.error.message, /ACP agent process exited/);
    await delay(300);
    assert.equal(proxy.received.length, 1);
  } finally {
    proxy.close();
  }
});

test("stderr is bounded and marked truncated", async () => {
  const proxy = startProxy(longStderr);
  try {
    proxy.send(initialize(45));
    const message = await proxy.next();
    assert.equal(message.id, 45);
    assert.match(message.error.message, /exit code 9/);
    assert.match(message.error.message, /\[stderr truncated\]/);
    assert.match(message.error.message, /TAIL-MARKER/);
    assert.ok(message.error.message.length < 17000, `message length ${message.error.message.length}`);
  } finally {
    proxy.close();
  }
});

test("a truncated tail never exposes a partial secret line", async () => {
  const proxy = startProxy(truncatedSecret);
  try {
    proxy.send(initialize(50));
    const message = await proxy.next();
    assert.equal(message.id, 50);
    assert.match(message.error.message, /\[stderr truncated\]/);
    assert.match(message.error.message, /visible-tail-line/);
    assert.doesNotMatch(message.error.message, /SECRET-FRAGMENT/);
  } finally {
    proxy.close();
  }
});

test("after a limit flush with no newline, multi-chunk stderr drops the partial line then keeps the next full line", async () => {
  const proxy = startProxy(chunkedPartialLine);
  try {
    proxy.send(initialize(51));
    const message = await proxy.next();
    assert.equal(message.id, 51);
    assert.match(message.error.message, /exit code 9/);
    assert.match(message.error.message, /\[stderr truncated\]/);
    assert.match(message.error.message, /GOOD-DIAGNOSTIC-LINE/);
    assert.doesNotMatch(message.error.message, /DROPPED-PARTIAL-CHUNK-NO-NEWLINE/);
    assert.doesNotMatch(message.error.message, /P{20,}/);
  } finally {
    proxy.close();
  }
});

test("two proxy instances do not reuse each other's stderr", async () => {
  const first = startProxy(failA);
  const second = startProxy(failB);
  try {
    first.send(initialize(46));
    second.send(initialize(47));
    const [a, b] = await Promise.all([first.next(), second.next()]);
    assert.equal(a.id, 46);
    assert.equal(b.id, 47);
    assert.match(a.error.message, /FAKE-A-STDERR/);
    assert.doesNotMatch(a.error.message, /FAKE-B-STDERR/);
    assert.match(b.error.message, /FAKE-B-STDERR/);
    assert.doesNotMatch(b.error.message, /FAKE-A-STDERR/);
  } finally {
    first.close();
    second.close();
  }
});
