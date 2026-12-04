import assert from "node:assert/strict";
import test from "node:test";

import { attachUsageEvents, GrokUsageTracker } from "../server/usage.ts";

const SESSION_INFO = {
  result: {
    context: {
      used: 1337,
      total: 64000,
      systemPromptTokens: 1326,
      toolDefinitionsCount: 26,
      toolDefinitionsTokens: 9203,
      compactionCount: 0,
      turnCount: 2,
      toolCallCount: 0,
      messageCount: 5,
      messageTokens: 698,
      freeTokens: 62663,
      usagePct: 2,
      autoCompactThresholdPercent: 85,
      usageCategories: [{ label: "Workflows", tokens: 139, detail: "2 workflows" }],
    },
  },
};

function fakeConnection() {
  let handler;
  return {
    connection: {
      version: 1,
      capabilities: ["session.metrics"],
      send: async () => {},
      onEvent(listener) {
        handler = listener;
        return () => {
          handler = undefined;
        };
      },
      close: async () => {},
    },
    emit(event) {
      handler?.(event);
    },
  };
}

function trackerWith(info) {
  const tracker = new GrokUsageTracker({ command: "grok", runUsage: async () => "" });
  tracker.rememberRequest("s1", async () => {
    if (info instanceof Error) throw info;
    return info;
  });
  return tracker;
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 10));
}

async function open(tracker) {
  const fake = fakeConnection();
  const connection = attachUsageEvents(fake.connection, tracker);
  const events = [];
  connection.onEvent((event) => events.push(event));
  fake.emit({ type: "session.opened", sessionId: "s1", cwd: "/tmp", capabilities: [], restoration: "core" });
  fake.emit({ type: "session.ready", sessionId: "s1" });
  tracker.rememberNativeSession("s1", "native-1");
  await settle();
  return { fake, connection, events };
}

function sendPrompt(connection, input, clientMessageId = "context-1") {
  return connection.send({
    type: "session.prompt",
    sessionId: "s1",
    prompt: { clientMessageId, delivery: "auto", input },
  });
}

function textContext() {
  return { type: "message", content: [{ type: "text", text: "/context" }] };
}

function assistantItems(events) {
  return events.filter((event) => event.type === "timeline.item" && event.item.type === "assistant_message");
}

function contextItems(events) {
  return assistantItems(events).filter((event) => event.item.id?.startsWith("grok-context-"));
}

async function complete(fake, state = "completed", clientMessageId = "context-1") {
  const turnId = `acp:${clientMessageId}`;
  fake.emit({
    type: "session.prompt_result",
    sessionId: "s1",
    clientMessageId,
    result: { type: "turn", turnId },
  });
  fake.emit({ type: "session.turn", sessionId: "s1", turnId, state: "started" });
  fake.emit({ type: "session.turn", sessionId: "s1", turnId, state });
  await settle();
}

test("a typed /context shows the native context reading in the timeline", async () => {
  const tracker = trackerWith(SESSION_INFO);
  const { fake, connection, events } = await open(tracker);
  await sendPrompt(connection, textContext());
  await complete(fake);

  const items = contextItems(events);
  assert.equal(items.length, 1);
  const text = items[0].item.text;
  assert.match(text, /Context usage/);
  assert.match(text, /Used: 1,337 \/ 64,000 tokens \(2%\)/);
  assert.match(text, /Free: 62,663 tokens/);
  assert.match(text, /Auto-compact at: 85% of window/);
  assert.match(text, /System prompt: 1,326 tokens/);
  assert.match(text, /Messages: 698 tokens \(5 messages\)/);
  assert.match(text, /Reasoning\/overhead: not reported/);
  assert.match(text, /Tool definitions: 9,203 tokens \(26 tools\)/);
  assert.match(text, /Workflows: 139 tokens \(2 workflows\)/);
  assert.match(text, /Already counted by Grok \(informational; not added again\)/);
  assert.match(text, /Session counts: 2 turns, 0 tool calls, 0 compactions/);
  assert.match(text, /Cost: not reported/);
});

test("a selected /context command shows the same reading", async () => {
  const tracker = trackerWith(SESSION_INFO);
  const { fake, connection, events } = await open(tracker);
  await sendPrompt(connection, { type: "command", name: "context", arguments: "" });
  await complete(fake);

  const items = contextItems(events);
  assert.equal(items.length, 1);
  assert.match(items[0].item.text, /Used: 1,337 \/ 64,000 tokens \(2%\)/);
});

test("ordinary prompts, attachments and other commands stay untouched", async () => {
  const tracker = trackerWith(SESSION_INFO);
  const { fake, connection, events } = await open(tracker);

  const prompts = [
    { type: "message", content: [{ type: "text", text: "hello" }] },
    { type: "message", content: [{ type: "text", text: "/context extra" }] },
    {
      type: "message",
      content: [
        { type: "text", text: "/context" },
        { type: "image", data: "AA==", mimeType: "image/png" },
      ],
    },
    { type: "command", name: "tasks", arguments: "" },
    { type: "command", name: "context", arguments: "extra" },
  ];
  for (const [index, input] of prompts.entries()) {
    await sendPrompt(connection, input, `other-${index}`);
    await complete(fake, "completed", `other-${index}`);
  }

  assert.equal(contextItems(events).length, 0);
});

test("native output for /context is kept and not duplicated", async () => {
  const tracker = trackerWith(SESSION_INFO);
  const { fake, connection, events } = await open(tracker);
  await sendPrompt(connection, textContext());
  fake.emit({
    type: "session.prompt_result",
    sessionId: "s1",
    clientMessageId: "context-1",
    result: { type: "turn", turnId: "acp:context-1" },
  });
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "acp:context-1", state: "started" });
  fake.emit({
    type: "timeline.item",
    sessionId: "s1",
    item: { type: "assistant_message", id: "native-context", text: "native context text" },
  });
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "acp:context-1", state: "completed" });
  await settle();

  assert.equal(contextItems(events).length, 0);
  const items = assistantItems(events);
  assert.equal(items.length, 1);
  assert.equal(items[0].item.text, "native context text");
});

test("canceled or failed /context turns do not produce a result", async () => {
  for (const state of ["canceled", "failed"]) {
    const tracker = trackerWith(SESSION_INFO);
    const { fake, connection, events } = await open(tracker);
    await sendPrompt(connection, textContext());
    await complete(fake, state);
    assert.equal(contextItems(events).length, 0, state);
  }
});

test("a stale assistant chunk before this turn starts cannot suppress the reading", async () => {
  const tracker = trackerWith(SESSION_INFO);
  const { fake, connection, events } = await open(tracker);
  await sendPrompt(connection, textContext());
  fake.emit({
    type: "timeline.item",
    sessionId: "s1",
    item: { type: "assistant_message", id: "old-turn", text: "older turn text" },
  });
  await complete(fake);

  assert.equal(contextItems(events).length, 1);
});

test("the context reading is published before its turn completes", async () => {
  const tracker = trackerWith(SESSION_INFO);
  const { fake, connection, events } = await open(tracker);
  const start = events.length;
  await sendPrompt(connection, textContext());
  await complete(fake);

  const slice = events.slice(start);
  const output = slice.findIndex(
    (event) =>
      event.type === "timeline.item" &&
      event.item.type === "assistant_message" &&
      event.item.id === "grok-context-context-1",
  );
  const completed = slice.findIndex(
    (event) => event.type === "session.turn" && event.state === "completed",
  );
  assert.ok(output >= 0);
  assert.ok(completed >= 0);
  assert.ok(output < completed);
});

test("an ordinary prompt does not discard a still-running context entry", async () => {
  const tracker = trackerWith(SESSION_INFO);
  const { fake, connection, events } = await open(tracker);
  await sendPrompt(connection, textContext());
  await sendPrompt(
    connection,
    { type: "message", content: [{ type: "text", text: "hello" }] },
    "ordinary",
  );
  await complete(fake);

  assert.equal(contextItems(events).length, 1);
});

test("a rejected context send leaves no result behind", async () => {
  const tracker = trackerWith(SESSION_INFO);
  const fake = fakeConnection();
  fake.connection.send = async () => {
    throw new Error("session is closed");
  };
  const connection = attachUsageEvents(fake.connection, tracker);
  const events = [];
  connection.onEvent((event) => events.push(event));
  fake.emit({ type: "session.opened", sessionId: "s1", cwd: "/tmp", capabilities: [], restoration: "core" });
  fake.emit({ type: "session.ready", sessionId: "s1" });
  tracker.rememberNativeSession("s1", "native-1");
  await settle();

  await assert.rejects(connection.send({
    type: "session.prompt",
    sessionId: "s1",
    prompt: { clientMessageId: "context-1", delivery: "auto", input: textContext() },
  }));
  fake.emit({
    type: "session.prompt_result",
    sessionId: "s1",
    clientMessageId: "context-1",
    result: { type: "turn", turnId: "acp:context-1" },
  });
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "acp:context-1", state: "started" });
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "acp:context-1", state: "completed" });
  await settle();

  assert.equal(contextItems(events).length, 0);
});

test("a superseded turn cannot consume the next /context result", async () => {
  const tracker = trackerWith(SESSION_INFO);
  const { fake, connection, events } = await open(tracker);
  await sendPrompt(connection, textContext(), "first");
  fake.emit({
    type: "session.prompt_result",
    sessionId: "s1",
    clientMessageId: "first",
    result: { type: "turn", turnId: "acp:first" },
  });
  await sendPrompt(connection, textContext(), "second");
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "acp:first", state: "canceled" });
  fake.emit({
    type: "session.prompt_result",
    sessionId: "s1",
    clientMessageId: "second",
    result: { type: "turn", turnId: "acp:second" },
  });
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "acp:second", state: "started" });
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "acp:second", state: "completed" });
  await settle();

  const items = contextItems(events);
  assert.equal(items.length, 1);
  assert.equal(items[0].item.id, "grok-context-second");
});

test("history without a live /context prompt never invents a result", async () => {
  const tracker = trackerWith(SESSION_INFO);
  const { fake, events } = await open(tracker);
  fake.emit({
    type: "timeline.item",
    sessionId: "s1",
    item: { type: "assistant_message", id: "history", text: "older context" },
  });
  await complete(fake);
  assert.equal(contextItems(events).length, 0);
});

test("a failed native context read stays empty instead of inventing numbers", async () => {
  const tracker = trackerWith(new Error("Method not found"));
  const { fake, connection, events } = await open(tracker);
  await sendPrompt(connection, textContext());
  await complete(fake);
  assert.equal(contextItems(events).length, 0);
});

test("missing native fields are stated as missing, not filled with zero", async () => {
  const tracker = trackerWith({ result: { context: { used: 10, total: 100 } } });
  const { fake, connection, events } = await open(tracker);
  await sendPrompt(connection, textContext());
  await complete(fake);

  const items = contextItems(events);
  assert.equal(items.length, 1);
  const text = items[0].item.text;
  assert.match(text, /Free: not reported/);
  assert.match(text, /Auto-compact at: not reported/);
  assert.match(text, /System prompt: not reported/);
  assert.match(text, /Messages: not reported/);
  assert.match(text, /Reasoning\/overhead: not reported/);
  assert.match(text, /Tool definitions: not reported/);
  assert.match(text, /Cost: not reported/);
  assert.equal(text.includes("Free: 0"), false);
});
