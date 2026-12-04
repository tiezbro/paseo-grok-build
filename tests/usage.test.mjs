import assert from "node:assert/strict";
import test from "node:test";

import {
  agentNameFromSessionInfo,
  agentProfileNotice,
  attachUsageEvents,
  contextFromSessionInfo,
  formatTokenCount,
  GrokUsageTracker,
  parseSessionUsage,
  sessionMetrics,
  turnMetrics,
  turnUsageFromNotification,
} from "../server/usage.ts";

test("turn metrics report the turn's own input, output and cache", () => {
  assert.deepEqual(
    turnMetrics({ inputTokens: 31, outputTokens: 5, cachedReadTokens: 3, totalTokens: 36 }),
    [
      { label: "Tokens", value: "31 ↑ · 5 ↓" },
      { label: "Cache", value: "10%" },
    ],
  );
});

test("turn metrics keep a reported zero and omit missing cache data", () => {
  assert.deepEqual(turnMetrics({ inputTokens: 11, outputTokens: 7, cachedReadTokens: 0 }), [
    { label: "Tokens", value: "11 ↑ · 7 ↓" },
    { label: "Cache", value: "0%" },
  ]);
  assert.deepEqual(turnMetrics({ inputTokens: 11, outputTokens: 7 }), [
    { label: "Tokens", value: "11 ↑ · 7 ↓" },
  ]);
  assert.deepEqual(turnMetrics({ inputTokens: 0, outputTokens: 0 }), []);
});

test("session metrics come from the official cumulative session totals", () => {
  assert.deepEqual(
    sessionMetrics({
      inputTokens: 82,
      outputTokens: 22,
      cachedReadTokens: 6,
      totalTokens: 104,
      turnCount: 2,
    }),
    [
      { label: "Session tokens", value: "82 ↑ · 22 ↓" },
      { label: "Session cache", value: "7%" },
    ],
  );
  assert.deepEqual(sessionMetrics({ inputTokens: 0, outputTokens: 0, turnCount: 0 }), []);
});

test("session metrics include a reported cost but not an unreported one", () => {
  assert.deepEqual(
    sessionMetrics({ inputTokens: 1, outputTokens: 1, costUsd: 0.1234 }).filter((m) => m.label === "Cost"),
    [{ label: "Cost", value: "$0.123" }],
  );
  assert.equal(sessionMetrics({ inputTokens: 1, outputTokens: 1 }).some((m) => m.label === "Cost"), false);
});

test("session cost uses native USD ticks and distinguishes zero from absent", () => {
  const cases = [
    [{ costUsdTicks: 1_250_000_000 }, "$0.125"],
    [{ costUsdTicks: 0 }, "$0.00"],
    [{ costUsd: 0, costUsdTicks: 1_250_000_000 }, "$0.00"],
    [{ totalCostUsd: 2, costUsdTicks: 1_250_000_000 }, "$2.00"],
    [{ costUsdTicks: 1 }, "<$0.001"],
    [{ costUsdTicks: -1 }, undefined],
    [{}, undefined],
  ];
  for (const [fields, expected] of cases) {
    const usage = parseSessionUsage(JSON.stringify({ session: { inputTokens: 26, ...fields } }));
    const cost = sessionMetrics(usage).find((metric) => metric.label === "Cost");
    assert.equal(cost?.value, expected, JSON.stringify(fields));
  }
});

test("session usage parsing reads the official grok usage shape", () => {
  const parsed = parseSessionUsage(
    JSON.stringify({
      sessionId: "s1",
      session: { inputTokens: 82, outputTokens: 22, cachedReadTokens: 6, turnCount: 2 },
      turns: [{ turnNumber: 1, inputTokens: 31, outputTokens: 5 }],
    }),
  );
  assert.deepEqual(parsed, { inputTokens: 82, outputTokens: 22, cachedReadTokens: 6, turnCount: 2 });
  assert.equal(parseSessionUsage("not json"), null);
});

test("context reading uses the official session info and unwraps its result", () => {
  assert.deepEqual(contextFromSessionInfo({ result: { context: { used: 1332, total: 8192 } } }), {
    usedTokens: 1332,
    maxTokens: 8192,
  });
  assert.deepEqual(contextFromSessionInfo({ context: { used: 0, total: 8192 } }), {
    usedTokens: 0,
    maxTokens: 8192,
  });
  assert.equal(contextFromSessionInfo({ result: { context: { used: -1, total: 8192 } } }), null);
  assert.equal(contextFromSessionInfo({ result: { context: { used: 1, total: 0 } } }), null);
  assert.equal(contextFromSessionInfo({}), null);
});

test("turn usage is read from the native turn completion notification", () => {
  const params = {
    sessionId: "s1",
    update: {
      sessionUpdate: "turn_completed",
      usage: {
        inputTokens: 11,
        outputTokens: 7,
        cachedReadTokens: 3,
        cacheCreationTokens: 0,
        totalTokens: 18,
      },
    },
  };
  assert.deepEqual(turnUsageFromNotification(params), {
    inputTokens: 11,
    outputTokens: 7,
    cachedReadTokens: 3,
    cacheCreationTokens: 0,
    totalTokens: 18,
  });
  assert.equal(turnUsageFromNotification({ sessionId: "s1", update: { sessionUpdate: "turn_completed" } }), null);
});

test("token counts use the same compact display as the rest of Paseo", () => {
  assert.equal(formatTokenCount(0), "0");
  assert.equal(formatTokenCount(999), "999");
  assert.equal(formatTokenCount(1332), "1.3K");
  assert.equal(formatTokenCount(123456), "123.5K");
  assert.equal(formatTokenCount(1234567), "1.2M");
});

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

function trackerWith(request, runUsage = async () => "") {
  const tracker = new GrokUsageTracker({ command: "grok", runUsage });
  tracker.rememberRequest("s1", request);
  return tracker;
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

test("the context panel receives the session cost without losing the window or inventing a price", async () => {
  let fields = { costUsdTicks: 1_250_000_000 };
  let context = { used: 53, total: 500000 };
  const tracker = trackerWith(async () => ({ context }), async () => JSON.stringify({ session: { inputTokens: 12, ...fields } }));
  const readings = [];
  tracker.subscribe((update) => { if (update.type === "usage") readings.push(update.usage); });
  tracker.rememberNativeSession("s1", "native-1");
  await settle();
  tracker.refreshSessionSummary("s1");
  await settle();
  assert.deepEqual(readings.at(-1), { contextWindowUsedTokens: 53, contextWindowMaxTokens: 500000, totalCostUsd: 0.125 });
  context = {};
  tracker.refreshContext("s1");
  await settle();
  assert.deepEqual(readings.at(-1), { totalCostUsd: 0.125 });
  fields = { costUsdTicks: 0 };
  tracker.refreshSessionSummary("s1");
  await settle();
  assert.deepEqual(readings.at(-1), { totalCostUsd: 0 });
  fields = {};
  tracker.refreshSessionSummary("s1");
  await settle();
  assert.deepEqual(readings.at(-1), {});
});

test("context waits for the session to open and reports the official reading", async () => {
  const tracker = trackerWith(async () => ({ result: { context: { used: 1332, total: 8192 } } }));
  const fake = fakeConnection();
  const connection = attachUsageEvents(fake.connection, tracker);
  const events = [];
  connection.onEvent((event) => events.push(event));

  tracker.rememberNativeSession("s1", "native-1");
  await settle();
  assert.equal(events.length, 0);

  fake.emit({ type: "session.opened", sessionId: "s1", cwd: "/tmp", capabilities: [], restoration: "core" });
  fake.emit({ type: "session.ready", sessionId: "s1" });
  await settle();
  assert.equal(events.some((event) => event.type === "session.usage"), false);

  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "t1", state: "started" });
  assert.deepEqual(
    events.filter((event) => event.type === "session.usage").map((event) => event.usage),
    [{ contextWindowUsedTokens: 1332, contextWindowMaxTokens: 8192 }],
  );
});

test("a completed turn gets its own metrics while canceled and failed turns do not", () => {
  const tracker = trackerWith(async () => null);
  const fake = fakeConnection();
  const connection = attachUsageEvents(fake.connection, tracker);
  const events = [];
  connection.onEvent((event) => events.push(event));
  fake.emit({ type: "session.opened", sessionId: "s1", cwd: "/tmp", capabilities: [], restoration: "core" });

  tracker.observeNotification("s1", "_x.ai/session_notification", {
    sessionId: "s1",
    update: {
      sessionUpdate: "turn_completed",
      usage: { inputTokens: 11, outputTokens: 7, cachedReadTokens: 3, totalTokens: 18 },
    },
  });
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "t1", state: "completed" });
  const completed = events.find((event) => event.type === "session.turn" && event.turnId === "t1");
  assert.deepEqual(completed.metrics, [
    { label: "Tokens", value: "11 ↑ · 7 ↓" },
    { label: "Cache", value: "27%" },
  ]);

  tracker.observeNotification("s1", "_x.ai/session_notification", {
    sessionId: "s1",
    update: { sessionUpdate: "turn_completed", usage: { inputTokens: 5, outputTokens: 2 } },
  });
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "t2", state: "canceled" });
  const canceled = events.find((event) => event.type === "session.turn" && event.turnId === "t2");
  assert.equal(canceled.metrics, undefined);

  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "t3", state: "completed" });
  const empty = events.find((event) => event.type === "session.turn" && event.turnId === "t3");
  assert.equal(empty.metrics, undefined);
});

test("a duplicate turn notification is not counted twice", () => {
  const tracker = trackerWith(async () => null);
  const fake = fakeConnection();
  const connection = attachUsageEvents(fake.connection, tracker);
  const events = [];
  connection.onEvent((event) => events.push(event));
  fake.emit({ type: "session.opened", sessionId: "s1", cwd: "/tmp", capabilities: [], restoration: "core" });
  fake.emit({ type: "session.ready", sessionId: "s1" });

  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "t1", state: "started" });
  for (let index = 0; index < 2; index += 1) {
    tracker.observeNotification("s1", "_x.ai/session_notification", {
      sessionId: "s1",
      update: {
        sessionUpdate: "turn_completed",
        usage: { inputTokens: 11, outputTokens: 7, cachedReadTokens: 3, totalTokens: 18 },
      },
    });
  }
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "t1", state: "completed" });
  const completed = events.find((event) => event.type === "session.turn" && event.turnId === "t1" && event.state === "completed");
  assert.deepEqual(completed.metrics, [
    { label: "Tokens", value: "11 ↑ · 7 ↓" },
    { label: "Cache", value: "27%" },
  ]);
  assert.equal(
    events.filter((event) => event.type === "session.turn" && event.turnId === "t1" && event.metrics).length,
    1,
  );
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function openSession(tracker, fake) {
  const events = [];
  const connection = attachUsageEvents(fake.connection, tracker);
  connection.onEvent((event) => events.push(event));
  fake.emit({ type: "session.opened", sessionId: "s1", cwd: "/tmp", capabilities: [], restoration: "core" });
  fake.emit({ type: "session.ready", sessionId: "s1" });
  return events;
}

test("turn usage never becomes the current context before the official info arrives", async () => {
  const pending = deferred();
  const tracker = trackerWith(() => pending.promise);
  const fake = fakeConnection();
  const events = openSession(tracker, fake);

  tracker.rememberNativeSession("s1", "native-1");
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "t1", state: "started" });
  tracker.observeNotification("s1", "_x.ai/session_notification", {
    sessionId: "s1",
    update: {
      sessionUpdate: "turn_completed",
      usage: { inputTokens: 11, outputTokens: 7, cachedReadTokens: 3, totalTokens: 18 },
    },
  });
  await settle();
  assert.equal(events.some((event) => event.type === "session.usage"), false);

  pending.resolve({ result: { context: { used: 500, total: 4096 } } });
  await settle();
  assert.deepEqual(
    events.filter((event) => event.type === "session.usage").map((event) => event.usage),
    [
      {
        inputTokens: 11,
        outputTokens: 7,
        cachedInputTokens: 3,
        contextWindowUsedTokens: 500,
        contextWindowMaxTokens: 4096,
      },
    ],
  );
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "t1", state: "completed" });
  assert.deepEqual(
    events.find((event) => event.type === "session.turn" && event.state === "completed").metrics,
    [
      { label: "Tokens", value: "11 ↑ · 7 ↓" },
      { label: "Cache", value: "27%" },
    ],
  );
});

test("a replayed turn feeds the next snapshot but never becomes the current context", async () => {
  const pending = deferred();
  const tracker = trackerWith(() => pending.promise);
  const fake = fakeConnection();
  const events = openSession(tracker, fake);

  tracker.rememberNativeSession("s1", "native-1");
  tracker.observeNotification("s1", "_x.ai/session/update", {
    sessionId: "s1",
    update: {
      sessionUpdate: "turn_completed",
      usage: { inputTokens: 31, outputTokens: 5, cachedReadTokens: 3, totalTokens: 36 },
    },
    _meta: { isReplay: true },
  });
  await settle();
  assert.equal(events.some((event) => event.type === "session.usage"), false);

  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "t1", state: "started" });
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "t1", state: "completed" });
  assert.equal(events.find((event) => event.type === "session.turn" && event.state === "completed").metrics, undefined);

  pending.resolve({ result: { context: { used: 700, total: 4096 } } });
  await settle();
  assert.deepEqual(
    events.filter((event) => event.type === "session.usage").map((event) => event.usage),
    [
      {
        inputTokens: 31,
        outputTokens: 5,
        cachedInputTokens: 3,
        contextWindowUsedTokens: 700,
        contextWindowMaxTokens: 4096,
      },
    ],
  );
});

test("compaction waits for the official context instead of using tokens_after", async () => {
  const pending = deferred();
  const tracker = trackerWith(() => pending.promise);
  const fake = fakeConnection();
  const events = openSession(tracker, fake);

  tracker.rememberNativeSession("s1", "native-1");
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "t1", state: "started" });
  tracker.observeNotification("s1", "_x.ai/session_notification", {
    sessionId: "s1",
    update: { sessionUpdate: "auto_compact_completed", tokens_before: 1500, tokens_after: 420 },
  });
  await settle();
  assert.equal(events.some((event) => event.type === "session.usage"), false);

  pending.resolve({ result: { context: { used: 500, total: 4096 } } });
  await settle();
  assert.deepEqual(
    events.filter((event) => event.type === "session.usage").map((event) => event.usage),
    [{ contextWindowUsedTokens: 500, contextWindowMaxTokens: 4096 }],
  );
});

test("a failed context read keeps turn metrics but publishes no context or zero", async () => {
  const tracker = trackerWith(async () => {
    throw new Error("Method not found");
  });
  const fake = fakeConnection();
  const events = openSession(tracker, fake);

  tracker.rememberNativeSession("s1", "native-1");
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "t1", state: "started" });
  tracker.observeNotification("s1", "_x.ai/session_notification", {
    sessionId: "s1",
    update: {
      sessionUpdate: "turn_completed",
      usage: { inputTokens: 11, outputTokens: 7, cachedReadTokens: 3, totalTokens: 18 },
    },
  });
  await settle();
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "t1", state: "completed" });
  assert.equal(events.some((event) => event.type === "session.usage"), false);
  assert.deepEqual(
    events.find((event) => event.type === "session.turn" && event.state === "completed").metrics,
    [
      { label: "Tokens", value: "11 ↑ · 7 ↓" },
      { label: "Cache", value: "27%" },
    ],
  );

  const zeroTracker = trackerWith(async () => ({ result: { context: { used: 0, total: 8192 } } }));
  const zeroFake = fakeConnection();
  const zeroEvents = openSession(zeroTracker, zeroFake);
  zeroTracker.rememberNativeSession("s1", "native-1");
  await settle();
  zeroFake.emit({ type: "session.turn", sessionId: "s1", turnId: "t1", state: "started" });
  assert.deepEqual(
    zeroEvents.filter((event) => event.type === "session.usage").map((event) => event.usage),
    [{ contextWindowUsedTokens: 0, contextWindowMaxTokens: 8192 }],
  );
});

test("the session summary is cumulative and not repeated for the same totals", async () => {
  const call = () =>
    JSON.stringify({
      session: { inputTokens: 82, outputTokens: 22, cachedReadTokens: 6, turnCount: 2 },
    });
  const tracker = trackerWith(async () => null, async () => call());
  const fake = fakeConnection();
  const connection = attachUsageEvents(fake.connection, tracker);
  const events = [];
  connection.onEvent((event) => events.push(event));
  fake.emit({ type: "session.opened", sessionId: "s1", cwd: "/tmp", capabilities: [], restoration: "core" });
  fake.emit({ type: "session.ready", sessionId: "s1" });
  tracker.rememberNativeSession("s1", "native-1");
  tracker.refreshSessionSummary("s1");
  await settle();
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "t1", state: "started" });
  const summaries = events.filter((event) => event.type === "session.metrics");
  assert.equal(summaries.length, 1);
  assert.deepEqual(summaries[0].metrics, [
    { label: "Session tokens", value: "82 ↑ · 22 ↓" },
    { label: "Session cache", value: "7%" },
  ]);
});


test("a failed refresh clears a previous context without inventing a zero", async () => {
  let fail = false;
  const tracker = new GrokUsageTracker({ command: "grok", runUsage: async () => "" });
  tracker.rememberRequest("s1", async () => {
    if (fail) throw new Error("Method not found");
    return { result: { context: { used: 500, total: 4096 } } };
  });
  const fake = fakeConnection();
  const events = openSession(tracker, fake);
  tracker.rememberNativeSession("s1", "native-1");
  await settle();
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "t1", state: "started" });
  tracker.observeNotification("s1", "_x.ai/session_notification", {
    sessionId: "s1",
    update: {
      sessionUpdate: "turn_completed",
      usage: { inputTokens: 11, outputTokens: 7, cachedReadTokens: 3, totalTokens: 18 },
    },
  });
  await settle();
  const withContext = events.filter((event) => event.type === "session.usage").at(-1);
  assert.deepEqual(withContext.usage, {
    inputTokens: 11,
    outputTokens: 7,
    cachedInputTokens: 3,
    contextWindowUsedTokens: 500,
    contextWindowMaxTokens: 4096,
  });

  fail = true;
  tracker.refreshContext("s1");
  await settle();
  const cleared = events.filter((event) => event.type === "session.usage").at(-1);
  assert.deepEqual(cleared.usage, { inputTokens: 11, outputTokens: 7, cachedInputTokens: 3 });
  assert.equal("contextWindowUsedTokens" in cleared.usage, false);
});

test("an incomplete success response clears the previous context and later values restore", async () => {
  const responses = [
    { result: { context: { used: 37, total: 100 } } },
    { result: { context: { total: 100 } } },
    { result: { context: { used: 0, total: 100 } } },
    { result: { context: { used: 37, total: 100 } } },
  ];
  let index = 0;
  const tracker = new GrokUsageTracker({ command: "grok", runUsage: async () => "" });
  tracker.rememberRequest("s1", async () => responses[Math.min(index++, responses.length - 1)]);
  const fake = fakeConnection();
  const events = openSession(tracker, fake);
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "t1", state: "started" });
  tracker.rememberNativeSession("s1", "native-1");
  await new Promise(setImmediate);
  tracker.refreshContext("s1");
  await settle();
  const cleared = events.filter((event) => event.type === "session.usage").at(-1);
  assert.deepEqual(cleared.usage, {});
  assert.equal("contextWindowUsedTokens" in cleared.usage, false);

  tracker.refreshContext("s1");
  await settle();
  const zero = events.filter((event) => event.type === "session.usage").at(-1);
  assert.deepEqual(zero.usage, { contextWindowUsedTokens: 0, contextWindowMaxTokens: 100 });

  tracker.refreshContext("s1");
  await settle();
  const restored = events.filter((event) => event.type === "session.usage").at(-1);
  assert.deepEqual(restored.usage, { contextWindowUsedTokens: 37, contextWindowMaxTokens: 100 });
});

test("an incomplete first response stays unavailable without publishing a zero", async () => {
  const tracker = trackerWith(async () => ({ result: { context: { total: 100 } } }));
  const fake = fakeConnection();
  const events = openSession(tracker, fake);
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "t1", state: "started" });
  tracker.rememberNativeSession("s1", "native-1");
  await settle();
  assert.equal(events.some((event) => event.type === "session.usage"), false);
});

test("session info exposes the effective agent name without guessing", () => {
  assert.equal(agentNameFromSessionInfo({ result: { agentName: "named-agent" } }), "named-agent");
  assert.equal(agentNameFromSessionInfo({ agentName: "grok-build-plan" }), "grok-build-plan");
  assert.equal(agentNameFromSessionInfo({ result: { context: { used: 1, total: 10 } } }), undefined);
  assert.equal(agentNameFromSessionInfo(null), undefined);
});

test("profile notices use only the effective session agent name", () => {
  assert.deepEqual(agentProfileNotice("grok-build-plan"), {
    severity: "info",
    title: "Grok agent profile",
    description: 'This session runs the "grok-build-plan" agent profile.',
  });
  assert.deepEqual(agentProfileNotice("named-agent"), {
    severity: "info",
    title: "Grok agent profile",
    description: 'This session runs the "named-agent" agent profile.',
  });
  assert.equal(agentProfileNotice("   "), null);
  assert.equal(agentProfileNotice(""), null);
});

test("a profile notice is published once per effective name and leaves usage intact", async () => {
  const tracker = new GrokUsageTracker({
    command: "grok",
    runUsage: async () => "",
  });
  tracker.rememberRequest("s1", async () => ({
    result: { agentName: "grok-build-plan", context: { used: 3, total: 10 } },
  }));
  const fake = fakeConnection();
  const events = openSession(tracker, fake);
  tracker.rememberNativeSession("s1", "native-1");
  await settle();
  fake.emit({ type: "session.turn", sessionId: "s1", turnId: "t1", state: "started" });

  const notices = events.filter((event) => event.type === "session.notice");
  assert.equal(notices.length, 1);
  assert.equal(notices[0].notice.severity, "info");
  assert.match(notices[0].notice.description, /grok-build-plan/);
  assert.doesNotMatch(notices[0].notice.description, /GROK_AGENT|requested|definition file/i);
  assert.deepEqual(
    events.filter((event) => event.type === "session.usage").map((event) => event.usage),
    [{ contextWindowUsedTokens: 3, contextWindowMaxTokens: 10 }],
  );

  tracker.refreshContext("s1");
  await settle();
  assert.equal(events.filter((event) => event.type === "session.notice").length, 1);
});

test("a new effective name publishes one more notice", async () => {
  const tracker = new GrokUsageTracker({
    command: "grok",
    runUsage: async () => "",
  });
  let pass = 0;
  tracker.rememberRequest("s1", async () => {
    pass += 1;
    if (pass === 1) {
      return { result: { agentName: "named-agent", context: { used: 3, total: 10 } } };
    }
    return { result: { agentName: "user-agent", context: { used: 4, total: 10 } } };
  });
  const fake = fakeConnection();
  const events = openSession(tracker, fake);
  tracker.rememberNativeSession("s1", "native-1");
  await settle();
  assert.equal(events.filter((event) => event.type === "session.notice").length, 1);
  tracker.refreshContext("s1");
  await settle();
  assert.equal(events.filter((event) => event.type === "session.notice").length, 2);
  assert.match(events.at(-1).notice.description, /user-agent/);
});

test("session info without agentName publishes no profile notice", async () => {
  const tracker = new GrokUsageTracker({
    command: "grok",
    runUsage: async () => "",
  });
  tracker.rememberRequest("s1", async () => ({
    result: { context: { used: 1, total: 10 } },
  }));
  const fake = fakeConnection();
  const events = openSession(tracker, fake);
  tracker.rememberNativeSession("s1", "native-1");
  await settle();
  assert.equal(events.filter((event) => event.type === "session.notice").length, 0);
});
