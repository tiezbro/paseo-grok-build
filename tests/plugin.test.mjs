import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  createGrokBuildProvider,
  createRulesTransformer,
  startupFailureMessage,
} from "../server/provider.ts";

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

test("startup failure keeps the original ACP error", () => {
  const error = Object.assign(new Error("ACP connection closed"), {
    code: 7,
    stderr: "VERSION-ONLY-STDERR",
  });

  assert.equal(startupFailureMessage(error), "ACP connection closed");
  assert.equal(startupFailureMessage("boom"), "boom");
});

test("Paseo's per-agent system prompt becomes native session rules", () => {
  const transformer = createRulesTransformer();

  assert.deepEqual(transformer.sessionOpen({ systemPrompt: "  Prefer small diffs.  " }), {
    metadata: { rules: "Prefer small diffs." },
  });
  assert.deepEqual(transformer.sessionOpen({ systemPrompt: "   " }), {});
  assert.deepEqual(transformer.sessionOpen({}), {});
});

test("resumed sessions do not resend the stored rules", () => {
  const transformer = createRulesTransformer();

  assert.deepEqual(
    transformer.sessionOpen({
      persistence: { version: 1, data: { sessionId: "native-1" } },
      systemPrompt: "Prefer small diffs.",
    }),
    {},
  );
});
