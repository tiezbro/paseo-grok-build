import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { ACP_PROXY_SOURCE } from "../server/acp-proxy-source.ts";

test("an explicitly enabled local installation publishes Fast only for eligible sessions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "grok-speed-option-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const childPath = join(root, "native.cjs");
  const sessionId = "12345678-abcd-4321-abcd-123456789abc";
  await writeFile(
    childPath,
    `require('node:readline').createInterface({input:process.stdin}).on('line', line => {
    const m = JSON.parse(line);
    const configOptions = [{id:'model',type:'select',currentValue:'grok-4.7'}];
    console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{ sessionId:'${sessionId}', configOptions }}));
  });`,
  );
  await writeFile(join(root, "proxy.cjs"), ACP_PROXY_SOURCE);
  await writeFile(
    join(root, "launch.json"),
    JSON.stringify({ command: process.execPath, args: [childPath] }),
  );
  await writeFile(join(root, "methods.json"), "[]");
  const env = { ...process.env, XDG_STATE_HOME: root };
  delete env.GROK_BUILD_SPEED_DIR;
  const dir = join(root, "grok-build-speed", "daily");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  async function offered() {
    const proxy = spawn(
      process.execPath,
      ["proxy.cjs", "control.sock", "launch.json", "methods.json"],
      { cwd: root, env, stdio: ["pipe", "pipe", "inherit"] },
    );
    const lines = createInterface({ input: proxy.stdout });
    try {
      proxy.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "session/new",
          params: { cwd: root, mcpServers: [] },
        }) + "\n",
      );
      for await (const line of lines) {
        const msg = JSON.parse(line);
        if (msg.id === 1)
          return msg.result.configOptions.find((o) => o.id === "fast");
      }
      throw new Error("ACP closed before publishing options");
    } finally {
      lines.close();
      proxy.kill();
    }
  }
  assert.equal(await offered(), undefined);
  await writeFile(join(dir, "enabled"), "", { mode: 0o600 });
  assert.equal((await offered())?.currentValue, false);
  await rm(join(dir, "enabled"));
  assert.equal(await offered(), undefined);
});

test("rollback clears the synthetic key while preserving another ACP option and native Fast", async () => {
  const { createSessionSpeedTransformer } = await import(
    "../server/session-speed.ts"
  );
  const t = createSessionSpeedTransformer();
  const session = { sessionId: "example" };
  const extra = {
    type: "select",
    id: "other",
    label: "Other",
    value: "one",
    options: [{ label: "One", value: "one" }],
  };
  const synthetic = {
    type: "toggle",
    id: "fast",
    label: "Fast",
    description: "Request priority processing for this session",
    value: true,
  };
  const state = { settings: [extra, synthetic] };
  const published = t.config(state, session);
  assert.deepEqual(published.controls, [
    { type: "select", key: "other", label: "Other", choices: extra.options },
    {
      type: "toggle",
      key: "fast",
      label: "Fast",
      description: synthetic.description,
      icon: "zap",
    },
  ]);
  assert.deepEqual(published.providerOptions, { other: "one", fast: true });
  const applied = [];
  const reset = { target: "setting", id: "fast", value: null };
  assert.equal(
    await t.configure(reset, {
      ...session,
      apply: async (c) => applied.push(c),
    }),
    "handled",
  );
  assert.deepEqual(applied, [{ target: "setting", id: "fast", value: false }]);
  assert.deepEqual(
    t.config({ settings: [extra, { ...synthetic, value: false }] }, session)
      .settings,
    [extra],
  );
  const native = { settings: [{ ...synthetic, description: "Native option" }] };
  assert.equal(t.config(native, session), native);
  assert.equal(await t.configure(reset, session), "pass");
});
