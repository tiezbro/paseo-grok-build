import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createGrokBuildProvider } from "../server/provider.ts";

const FAKE_GROK = fileURLToPath(new URL("./fixtures/fake-grok-cli.mjs", import.meta.url));

/** An executable path the plugin resolves as a session would, with the mode the fake should play. */
function fakeLaunch(mode, extraEnv = {}) {
  chmodSync(FAKE_GROK, 0o755);
  return {
    command: FAKE_GROK,
    args: ["agent", "stdio"],
    env: { FAKE_GROK_MODE: mode, ...extraEnv },
    resolved: true,
  };
}

function signal() {
  return new AbortController().signal;
}

test("the provider reports its installation through the standard Provider settings contract", () => {
  const provider = createGrokBuildProvider();
  const installation = provider.installation;

  assert.ok(installation, "the provider declares an installation");
  assert.equal(installation.installUrl, "https://docs.x.ai/build/overview");
  assert.equal(installation.updateUrl, "https://docs.x.ai/build/overview");
  assert.equal(typeof installation.inspect, "function");
  assert.equal(typeof installation.checkForUpdates, "function");
  assert.equal(typeof installation.update, "function");
});

test("inspect reports the version the official CLI answers for itself", async () => {
  const argvLog = join(mkdtempSync(join(tmpdir(), "grok-install-")), "argv.jsonl");
  const provider = createGrokBuildProvider();

  const inspection = await provider.installation.inspect({
    launch: fakeLaunch("version-ok", { FAKE_GROK_ARGV_LOG: argvLog }),
    signal: signal(),
  });

  assert.deepEqual(inspection, { status: "installed", version: "1.2.3 (deadbeef)" });
  // The session arguments (`agent stdio`) are not a place to hang `--version` on.
  assert.deepEqual(JSON.parse(readFileSync(argvLog, "utf8").trim()), ["--version"]);
});

test("inspect reports a missing executable as not installed", async () => {
  const provider = createGrokBuildProvider();

  const inspection = await provider.installation.inspect({
    launch: { command: "/nonexistent/grok", args: ["agent", "stdio"], env: {}, resolved: false },
    signal: signal(),
  });

  assert.deepEqual(inspection, { status: "not_installed" });
});

test("inspect reports a binary that cannot answer as an error with the CLI's own reason", async () => {
  const provider = createGrokBuildProvider();

  await assert.rejects(
    provider.installation.inspect({ launch: fakeLaunch("version-broken"), signal: signal() }),
    (error) => {
      assert.match(error.message, /fake-grok-cli\.mjs --version/);
      // Paseo's own updater wording: "<command line> exited with code <code>".
      assert.match(error.message, /exited with code 139/);
      assert.match(error.message, /Segmentation fault/);
      return true;
    },
  );
});

test("checkForUpdates reads the official updater's answer", async () => {
  const provider = createGrokBuildProvider();

  const check = await provider.installation.checkForUpdates({
    launch: fakeLaunch("check-available"),
    installedVersion: "1.2.3 (deadbeef)",
    signal: signal(),
  });

  assert.deepEqual(check, { status: "available", versions: ["1.2.4"] });
});

test("checkForUpdates reports an installed CLI that is already current", async () => {
  const provider = createGrokBuildProvider();

  const check = await provider.installation.checkForUpdates({
    launch: fakeLaunch("check-current"),
    installedVersion: "1.2.3 (deadbeef)",
    signal: signal(),
  });

  assert.deepEqual(check, { status: "current" });
});

test("checkForUpdates reports that it cannot tell, with the official reason", async () => {
  const provider = createGrokBuildProvider();

  // The CLI answers with its own failure rather than a verdict.
  const cliError = await provider.installation.checkForUpdates({
    launch: fakeLaunch("check-cli-error"),
    installedVersion: "1.2.3 (deadbeef)",
    signal: signal(),
  });
  assert.deepEqual(cliError, { status: "unknown", message: "cannot reach the release server" });

  // The CLI printed no update answer at all.
  const garbage = await provider.installation.checkForUpdates({
    launch: fakeLaunch("check-garbage"),
    installedVersion: "1.2.3 (deadbeef)",
    signal: signal(),
  });
  assert.equal(garbage.status, "unknown");
  assert.match(garbage.message, /printed no update answer/);

  // The check itself failed.
  const failed = await provider.installation.checkForUpdates({
    launch: fakeLaunch("check-exit"),
    installedVersion: "1.2.3 (deadbeef)",
    signal: signal(),
  });
  assert.equal(failed.status, "unknown");
  assert.match(failed.message, /exited with code 1: network unreachable/);
});

/** Collects the update progress Paseo would stream in the Provider settings. */
function recorder() {
  const events = [];
  return { events, report: (event) => events.push(event) };
}

test("update runs the official updater and shows its output as it happens", async () => {
  const provider = createGrokBuildProvider();
  const { events, report } = recorder();
  const launch = fakeLaunch("update-ok");

  const result = await provider.installation.update({ launch, signal: signal(), report });

  assert.deepEqual(result, {
    status: "succeeded",
    // Paseo's wording for every CLI provider: the update reaches new agents only.
    message:
      "Grok Build is updated. New agents use the new version; running agents keep theirs until restarted.",
  });
  assert.deepEqual(events[0], { type: "message", text: `Running ${launch.command} update\n` });
  const stdout = events.filter((event) => event.type === "stdout").map((event) => event.text).join("");
  assert.match(stdout, /Downloading Grok 1\.2\.4\.\.\./);
  assert.match(stdout, /Installed 1\.2\.4\./);
  assert.ok(
    events.every((event) => event.type !== "stdout" || typeof event.text === "string"),
    "every progress entry carries the updater's own text",
  );
});

test("update reports how the official updater ended when it fails", async () => {
  const provider = createGrokBuildProvider();
  const launch = fakeLaunch("update-fail");

  const result = await provider.installation.update({
    launch,
    signal: signal(),
    report: () => {},
  });

  assert.equal(result.status, "failed");
  assert.equal(
    result.message,
    `${launch.command} update exited with code 3: error: permission denied`,
  );
});

test("update refuses to run when the executable is missing", async () => {
  const provider = createGrokBuildProvider();
  const reported = [];

  const result = await provider.installation.update({
    launch: { command: "/nonexistent/grok", args: ["agent", "stdio"], env: {}, resolved: false },
    signal: signal(),
    report: (event) => reported.push(event),
  });

  assert.deepEqual(result, { status: "failed", message: "Grok Build is not installed" });
  assert.deepEqual(reported, [], "nothing is started, so there is no output to show");
});

test("update settles as failed when the daemon stops waiting for it", async () => {
  const provider = createGrokBuildProvider();
  const controller = new AbortController();

  const started = Date.now();
  const promise = provider.installation.update({
    launch: fakeLaunch("update-slow"),
    signal: controller.signal,
    report: () => {},
  });
  controller.abort(new Error("The daemon is stopping"));
  const result = await promise;

  assert.equal(result.status, "failed");
  assert.ok(Date.now() - started < 5_000, "the update does not outlive the daemon");
});

test("update reports the cause, not the remedy the CLI prints last", async () => {
  const provider = createGrokBuildProvider();

  const result = await provider.installation.update({
    launch: fakeLaunch("update-fail-with-remedy"),
    signal: signal(),
    report: () => {},
  });

  assert.equal(result.status, "failed");
  assert.match(result.message, /exited with code 1: Error: Auto-update failed: permission denied/);
  assert.doesNotMatch(result.message, /curl -fsSL/);
});
