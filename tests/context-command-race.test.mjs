import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { PROVIDER_CAPABILITIES } from "@getpaseo/plugin/server/provider";

import { createGrokBuildProvider } from "../server/provider.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/fake-grok-context.mjs", import.meta.url));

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

test("a late chunk from the previous turn does not suppress the new /context reading", async () => {
  const provider = createGrokBuildProvider();
  const connection = await provider.connect({
    versions: [1],
    capabilities: [...PROVIDER_CAPABILITIES],
    launch: {
      command: process.execPath,
      args: [FIXTURE],
      env: Object.fromEntries(
        Object.entries(process.env).filter(([, value]) => typeof value === "string"),
      ),
    },
  });
  const events = [];
  connection.onEvent((event) => events.push(event));
  try {
    await connection.send({
      type: "session.open",
      requestId: "open",
      sessionId: "s1",
      config: {
        cwd: process.cwd(),
        env: {},
        mcpServers: {},
        settings: {},
        model: "fake",
        persist: false,
      },
      history: "skip",
    });
    await waitFor(events, (event) => event.type === "session.ready");

    await connection.send({
      type: "session.prompt",
      sessionId: "s1",
      prompt: {
        clientMessageId: "slow",
        delivery: "auto",
        input: { type: "message", content: [{ type: "text", text: "/slow" }] },
      },
    });
    await waitFor(
      events,
      (event) => event.type === "session.turn" && event.turnId === "acp:slow" && event.state === "started",
    );

    await connection.send({
      type: "session.prompt",
      sessionId: "s1",
      prompt: {
        clientMessageId: "context",
        delivery: "auto",
        input: { type: "command", name: "context", arguments: "" },
      },
    });
    await waitFor(
      events,
      (event) =>
        event.type === "session.turn" &&
        event.turnId === "acp:context" &&
        event.state === "completed",
    );
    const result = await waitFor(
      events,
      (event) =>
        event.type === "timeline.item" &&
        event.item.type === "assistant_message" &&
        event.item.id === "grok-context-context",
    );
    assert.match(result.item.text, /Context usage/);
  } finally {
    await connection.close();
  }
});
