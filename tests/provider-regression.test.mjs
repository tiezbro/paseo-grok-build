import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PROVIDER_CAPABILITIES } from "@getpaseo/plugin/server/provider";

import { createGrokBuildProvider } from "../server/provider.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/fake-grok.mjs", import.meta.url));

function waitFor(events, predicate, timeoutMs = 10000) {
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

async function connect(dir, label, extraEnv = {}) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([, value]) => typeof value === "string"),
  );
  env.FAKE_GROK_LOG = join(dir, `${label}.ndjson`);
  env.FAKE_GROK_ENV_DUMP = join(dir, "envdump");
  Object.assign(env, extraEnv);
  const provider = createGrokBuildProvider();
  const connection = await provider.connect({
    versions: [1],
    capabilities: [...PROVIDER_CAPABILITIES],
    clientInfo: { name: "regression-test", version: "1.0.0" },
    launch: { command: process.execPath, args: [FIXTURE], env },
  });
  const events = [];
  connection.onEvent((event) => events.push(event));
  return { provider, connection, events };
}

test("keeps launch wrap support and the session launch env", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-provider-regression-"));
  const project = join(dir, "project");
  mkdirSync(project);
  const { provider, connection, events } = await connect(dir, "env");
  try {
    assert.equal(provider.launchWrap, true);
    assert.equal(connection.capabilities.includes("session.launch_wrap"), true);

    await connection.send({
      type: "session.open",
      requestId: "open-env",
      sessionId: "paseo-session-env",
      config: {
        cwd: project,
        env: { PGB_SESSION_MARK: "session-scope-only" },
        mcpServers: {},
        settings: {},
        persist: false,
      },
      history: "skip",
    });
    await waitFor(events, (event) => event.type === "session.ready");

    const dumps = readdirSync(dir)
      .filter((file) => file.startsWith("envdump."))
      .map((file) => JSON.parse(readFileSync(join(dir, file), "utf8")));
    assert.equal(
      dumps.some(
        (dump) => dump.PGB_SESSION_MARK === "session-scope-only" && dump.__cwd === project,
      ),
      true,
    );
    assert.equal(
      dumps.some((dump) => dump.FAKE_GROK_LOG === join(dir, "env.ndjson")),
      true,
    );
  } finally {
    await connection.close();
  }
});

test("runs the real command behind a launch wrap", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grok-provider-wrap-"));
  const project = join(dir, "project");
  mkdirSync(project);
  const wrap = join(dir, "wrap.sh");
  const wrapLog = join(dir, "wrap.log");
  writeFileSync(
    wrap,
    `#!/bin/sh\nprintf '%s\\n' "$*" >> "$WRAP_LOG"\nexport PGB_WRAP=wrapped\nunset PGB_ONLY_PROVIDER\nexec "$@"\n`,
    { mode: 0o755 },
  );
  chmodSync(wrap, 0o755);

  const { connection, events } = await connect(dir, "wrap", {
    PGB_ORDER: "provider",
    PGB_ONLY_PROVIDER: "provider-only",
    PGB_CLEARED: "provider",
  });
  try {
    await connection.send({
      type: "session.open",
      requestId: "open-wrap",
      sessionId: "paseo-session-wrap",
      config: {
        cwd: project,
        env: {
          WRAP_LOG: wrapLog,
          PGB_ORDER: "session",
          PGB_CLEARED: "",
        },
        mcpServers: {},
        settings: {},
        persist: false,
        wrap: [wrap],
      },
      history: "skip",
    });
    const outcome = await Promise.race([
      waitFor(events, (event) => event.type === "session.ready"),
      waitFor(events, (event) => event.type === "session.runtime_failed").then((event) => ({
        failed: event.error,
      })),
    ]);
    assert.equal(outcome.type, "session.ready");
    assert.match(readFileSync(wrapLog, "utf8"), /proxy\.cjs/);
    const dumps = readdirSync(dir)
      .filter((file) => file.startsWith("envdump."))
      .map((file) => JSON.parse(readFileSync(join(dir, file), "utf8")))
      .filter((dump) => dump.__cwd === project);
    assert.equal(dumps.length, 1);
    const dump = dumps[0];
    assert.equal(dump.PGB_ORDER, "session");
    assert.equal(dump.PGB_CLEARED, "");
    assert.equal(dump.PGB_WRAP, "wrapped");
    assert.equal(dump.PGB_ONLY_PROVIDER, undefined);
  } finally {
    await connection.close();
  }
});
