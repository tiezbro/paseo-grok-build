import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createGrokBuildProvider, describeStartupFailure } from "../server/provider.ts";

test("registers the Grok Build provider through the public plugin API", () => {
  const provider = createGrokBuildProvider();

  assert.equal(provider.id, "grok-build");
  assert.equal(provider.label, "Grok Build");
  assert.deepEqual(provider.command, ["grok", "agent", "stdio"]);
  assert.equal(typeof provider.connect, "function");
});

test("plugin manifest declares the supported Paseo version", () => {
  const manifest = JSON.parse(readFileSync(new URL("../paseo-plugin.json", import.meta.url), "utf8"));

  assert.equal(manifest.id, "paseo-grok-build-cli");
  assert.equal(manifest.requirements.paseo, ">=0.18.1");
});

test("startup failure keeps the probe reason and exit code", () => {
  assert.equal(
    describeStartupFailure("ACP connection closed", { code: 9, stderr: "probe: grok startup failure\n" }),
    "ACP connection closed: probe: grok startup failure; exit 9",
  );
  assert.equal(
    describeStartupFailure("ACP connection closed", { code: 9, stderr: "" }),
    "ACP connection closed: exit 9",
  );
  assert.equal(describeStartupFailure("ACP connection closed", null), "ACP connection closed");
});
