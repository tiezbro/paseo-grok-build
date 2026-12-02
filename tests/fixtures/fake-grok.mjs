#!/usr/bin/env node
// A stand-in for the official Grok CLI at the installation seam. Each behaviour is selected with
// FAKE_GROK_MODE so a test can play the real executable without mocking the plugin's own code.
import { appendFileSync } from "node:fs";

const mode = process.env.FAKE_GROK_MODE ?? "version-ok";
const args = process.argv.slice(2);

if (process.env.FAKE_GROK_ARGV_LOG) {
  appendFileSync(process.env.FAKE_GROK_ARGV_LOG, `${JSON.stringify(args)}\n`);
}

function finish(stdout, stderr, code) {
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
  process.exit(code);
}

if (args.length === 1 && args[0] === "--version") {
  if (mode === "version-ok") finish("grok 1.2.3 (deadbeef)\n", "", 0);
  if (mode === "version-plain") finish("1.2.3\n", "", 0);
  if (mode === "version-broken") finish("", "Segmentation fault\n", 139);
  finish(`unknown mode ${mode}\n`, "", 2);
}

const json = args.includes("--json");

if (args[0] === "update" && args[1] === "--check" && args.length === (json ? 3 : 2)) {
  if (mode === "check-available") {
    finish(
      `${JSON.stringify({
        currentVersion: "1.2.3",
        latestVersion: "1.2.4",
        updateAvailable: true,
        installer: "internal",
        channel: "stable",
        autoUpdate: false,
        error: null,
      })}\n`,
      "",
      0,
    );
  }
  if (mode === "check-current") {
    finish(
      `${JSON.stringify({
        currentVersion: "1.2.3",
        latestVersion: "1.2.3",
        updateAvailable: false,
        installer: "internal",
        channel: "stable",
        autoUpdate: false,
        error: null,
      })}\n`,
      "",
      0,
    );
  }
  if (mode === "check-cli-error") {
    finish(
      `${JSON.stringify({
        currentVersion: "1.2.3",
        latestVersion: null,
        updateAvailable: false,
        installer: "internal",
        channel: "stable",
        autoUpdate: false,
        error: "cannot reach the release server",
      })}\n`,
      "",
      0,
    );
  }
  if (mode === "check-garbage") finish("not json at all\n", "", 0);
  if (mode === "check-exit") finish("", "network unreachable\n", 1);
  finish(`unknown mode ${mode}\n`, "", 2);
}

if (args.length === 1 && args[0] === "update") {
  if (mode === "update-ok") finish("Downloading Grok 1.2.4...\n\nInstalled 1.2.4.\n", "", 0);
  if (mode === "update-fail") finish("Downloading Grok 1.2.4...\n", "error: permission denied\n", 3);
  // The official CLI prints the cause, then a remedy it tells the user to run.
  if (mode === "update-fail-with-remedy") {
    finish(
      "Error: Auto-update failed: permission denied (os error 13)\n\nPlease reinstall via:\n",
      "  curl -fsSL https://x.ai/cli/install.sh | bash\n",
      1,
    );
  }
  if (mode === "update-slow") {
    // A long download the daemon can abort.
    setTimeout(() => finish("Downloading Grok 1.2.4...\n", "", 0), 30_000);
  } else {
    finish(`unknown mode ${mode}\n`, "", 2);
  }
}

finish(`unexpected arguments ${JSON.stringify(args)}\n`, "", 64);
