import assert from "node:assert/strict";
import test from "node:test";

import {
  attachRewindEvents,
  createRewindTransformer,
  interpretFileRewindPreview,
  isInformationalConflictPreviewError,
  liveGrokSession,
  liveGrokSessionByNative,
  nativeForkTitle,
  parseRevertToken,
  parseRewindPoints,
  parseRewindResult,
  promptPreview,
  resolveRewindTarget,
} from "../server/rewind.ts";

function fakeConnection() {
  const sent = [];
  let handler;
  return {
    connection: {
      version: 1,
      capabilities: ["session.metrics"],
      send: async (input) => {
        sent.push(input);
      },
      onEvent(listener) {
        handler = listener;
        return () => {
          handler = undefined;
        };
      },
      close: async () => {},
    },
    sent,
    emit(event) {
      handler?.(event);
    },
  };
}

async function settle() {
  for (let index = 0; index < 20; index += 1) await new Promise(setImmediate);
}

function openSession(fake, request, sessionId = "s1", nativeSessionId = "native-1") {
  createRewindTransformer().configure(
    { target: "model", value: null },
    { sessionId, request, config: {}, catalog: () => null, apply: async () => {} },
  );
  const connection = attachRewindEvents(fake.connection);
  const events = [];
  connection.onEvent((event) => events.push(event));
  fake.emit({
    type: "session.opened",
    sessionId,
    cwd: "/tmp/project",
    capabilities: [],
    restoration: "core",
    persistence: { version: 1, data: { sessionId: nativeSessionId } },
  });
  return { connection, events };
}

function prompt(connection, text, clientMessageId, sessionId = "s1") {
  return connection.send({
    type: "session.prompt",
    sessionId,
    prompt: { clientMessageId, delivery: "auto", input: { type: "message", content: [{ type: "text", text }] } },
  });
}

function userMessage(fake, text, clientMessageId, sessionId = "s1") {
  fake.emit({
    type: "timeline.item",
    sessionId,
    item: { type: "user_message", id: clientMessageId, clientMessageId, text },
  });
}

let rewindRequestSeq = 0;

function rewindRequest(connection, token, scope = "conversation", sessionId = "s1") {
  rewindRequestSeq += 1;
  return connection.send({
    type: "session.revert",
    requestId: `rewind-${scope}-${rewindRequestSeq}`,
    sessionId,
    token,
    scope,
  });
}

function permissionResponse(connection, permissionId, behavior, selectedActionId, sessionId = "s1") {
  return connection.send({
    type: "session.permission",
    sessionId,
    permissionId,
    response:
      selectedActionId !== undefined
        ? { behavior, selectedActionId }
        : { behavior },
  });
}

const POINTS = {
  rewind_points: [
    { prompt_index: 0, prompt_preview: "first prompt" },
    { prompt_index: 1, prompt_preview: "second prompt" },
  ],
};

test("interpretFileRewindPreview treats empty failure as preflight failure", () => {
  assert.deepEqual(interpretFileRewindPreview(parseRewindResult({ success: false, conflicts: [] })), {
    kind: "failed",
    message: "Grok did not complete the rewind preview. No files were changed. Try again.",
  });
  assert.deepEqual(
    interpretFileRewindPreview(
      parseRewindResult({ success: false, conflicts: [], error: "disk full" }),
    ),
    { kind: "failed", message: "disk full" },
  );
});

test("interpretFileRewindPreview treats Grok clean_files preview as ready", () => {
  assert.deepEqual(
    interpretFileRewindPreview(
      parseRewindResult({
        success: false,
        conflicts: [],
        clean_files: ["proof.txt"],
        error: null,
      }),
    ),
    { kind: "ready" },
  );
});

test("interpretFileRewindPreview treats clean_files with error as preflight failure", () => {
  assert.deepEqual(
    interpretFileRewindPreview(
      parseRewindResult({
        success: false,
        conflicts: [],
        clean_files: ["proof.txt"],
        error: "preview interrupted",
      }),
    ),
    { kind: "failed", message: "preview interrupted" },
  );
});

test("interpretFileRewindPreview keeps conflicts when error is informational", () => {
  assert.deepEqual(
    interpretFileRewindPreview(
      parseRewindResult({
        success: false,
        conflicts: [{ path: "proof.txt" }],
        error: "External modifications detected. Confirm to revert anyway.",
      }),
    ),
    { kind: "conflicts", files: ["proof.txt"] },
  );
  assert.equal(isInformationalConflictPreviewError("External modifications detected."), false);
});

test("interpretFileRewindPreview treats bare external-modifications text as hard error (not in 1.0.97 binary)", () => {
  assert.deepEqual(
    interpretFileRewindPreview(
      parseRewindResult({
        success: false,
        conflicts: [{ path: "proof.txt" }],
        error: "External modifications detected.",
      }),
    ),
    { kind: "failed", message: "External modifications detected." },
  );
});

test("interpretFileRewindPreview rejects Grok 1.0.97 hard conflict preview errors (no force)", () => {
  const payloads = [
    "Cannot overwrite: disk full",
    "External modifications detected. Permission denied while reading snapshot.",
  ];
  for (const error of payloads) {
    assert.deepEqual(
      interpretFileRewindPreview(
        parseRewindResult({
          success: false,
          conflicts: [{ path: "proof.txt" }],
          error,
        }),
      ),
      { kind: "failed", message: error },
    );
  }
});

test("files rewind preview with disk full error never requests permission or force", async () => {
  const calls = [];
  const request = async (method, params) => {
    calls.push({ method, params });
    if (method === "_x.ai/rewind/points") return POINTS;
    return {
      success: false,
      conflicts: [{ path: "proof.txt" }],
      error: "Cannot overwrite: disk full",
    };
  };
  const fake = fakeConnection();
  const { connection, events } = openSession(fake, request);
  await prompt(connection, "first prompt", "m1");
  userMessage(fake, "first prompt", "m1");
  await rewindRequest(connection, { promptIndex: 0, preview: "first prompt" }, "files");
  await settle();
  assert.equal(events.some((event) => event.type === "session.permission"), false);
  assert.equal(
    calls.filter((call) => call.method === "_x.ai/rewind/execute" && call.params.force).length,
    0,
  );
  assert.equal(
    events.some(
      (event) =>
        event.type === "request.failed" &&
        event.error?.message === "Cannot overwrite: disk full",
    ),
    true,
  );
});

test("confirm path rejects stale conflicts with a new error on re-preview", async () => {
  let pass = 0;
  let forced = 0;
  const request = async (method, params) => {
    if (method === "_x.ai/rewind/points") return POINTS;
    if (params.force) {
      forced += 1;
      return { success: true, conflicts: [] };
    }
    pass += 1;
    if (pass === 1) {
      return {
        success: false,
        conflicts: [{ path: "proof.txt", conflict_type: "modified_externally" }],
        error: "External modifications detected. Confirm to revert anyway.",
      };
    }
    return {
      success: false,
      conflicts: [{ path: "proof.txt", conflict_type: "modified_externally" }],
      clean_files: [],
      error: "disk full",
    };
  };
  const sessionId = "confirm-repreview-error";
  const fake = fakeConnection();
  const { connection, events } = openSession(fake, request, sessionId);
  await prompt(connection, "first prompt", "m1", sessionId);
  userMessage(fake, "first prompt", "m1", sessionId);
  await rewindRequest(connection, { promptIndex: 0, preview: "first prompt" }, "files", sessionId);
  await settle();
  const permission = events.find((event) => event.type === "session.permission");
  await permissionResponse(connection, permission.request.id, "allow", "rewind-overwrite", sessionId);
  await settle();
  assert.equal(
    events.some(
      (event) => event.type === "request.failed" && /disk full/i.test(event.error?.message ?? ""),
    ),
    true,
  );
  assert.equal(forced, 0);
});

test("a failed preview with no conflicts never calls force execute", async () => {
  const calls = [];
  const request = async (method, params) => {
    calls.push({ method, params });
    if (method === "_x.ai/rewind/points") return POINTS;
    return { success: false, conflicts: [] };
  };
  const fake = fakeConnection();
  const { connection, events } = openSession(fake, request);
  await prompt(connection, "first prompt", "m1");
  userMessage(fake, "first prompt", "m1");
  await rewindRequest(connection, { promptIndex: 0, preview: "first prompt" }, "files");
  await settle();
  assert.equal(
    calls.filter((call) => call.method === "_x.ai/rewind/execute" && call.params.force).length,
    0,
  );
  assert.equal(events.some((event) => event.type === "request.failed"), true);
});

test("confirm path rejects an empty failure preview before force execute", async () => {
  let forced = 0;
  let pass = 0;
  const request = async (method, params) => {
    if (method === "_x.ai/rewind/points") return POINTS;
    if (params.force) {
      forced += 1;
      return { success: true, conflicts: [] };
    }
    pass += 1;
    if (pass === 1) {
      return {
        success: false,
        conflicts: [{ path: "proof.txt", conflict_type: "modified_externally" }],
      };
    }
    return { success: false, conflicts: [] };
  };
  const fake = fakeConnection();
  const { connection, events } = openSession(fake, request);
  await prompt(connection, "first prompt", "m1");
  userMessage(fake, "first prompt", "m1");
  await rewindRequest(connection, { promptIndex: 0, preview: "first prompt" }, "files");
  await settle();
  const permission = events.find((event) => event.type === "session.permission");
  await permissionResponse(connection, permission.request.id, "allow", "rewind-overwrite");
  await settle();
  assert.equal(forced, 0);
  assert.equal(
    events.some(
      (event) => event.type === "request.failed" && /preview|changed/i.test(event.error?.message ?? ""),
    ),
    true,
  );
});

test("prompt previews match Grok's first line and truncation", () => {
  assert.equal(promptPreview("  first line\nsecond"), "first line");
  assert.equal(promptPreview("\n\n"), "");
  assert.equal(promptPreview("a".repeat(60)), "a".repeat(60));
  assert.equal(promptPreview("b".repeat(61)), `${"b".repeat(57)}...`);
});

test("revert tokens require a non-negative prompt index", () => {
  assert.deepEqual(parseRevertToken({ promptIndex: 2, preview: "hello" }), {
    promptIndex: 2,
    preview: "hello",
  });
  assert.deepEqual(parseRevertToken({ promptIndex: 0 }), { promptIndex: 0 });
  assert.equal(parseRevertToken({ promptIndex: -1 }), null);
  assert.equal(parseRevertToken({ promptIndex: 1.5 }), null);
  assert.equal(parseRevertToken({}), null);
  assert.equal(parseRevertToken(null), null);
});

test("rewind points and targets come from the native session", () => {
  assert.deepEqual(parseRewindPoints(POINTS), [
    { promptIndex: 0, preview: "first prompt" },
    { promptIndex: 1, preview: "second prompt" },
  ]);
  assert.deepEqual(parseRewindPoints({ result: POINTS }), [
    { promptIndex: 0, preview: "first prompt" },
    { promptIndex: 1, preview: "second prompt" },
  ]);
  assert.deepEqual(parseRewindPoints({ rewind_points: [] }), []);
  assert.equal(parseRewindPoints({}), null);
  assert.equal(resolveRewindTarget({ promptIndex: 1 }, parseRewindPoints(POINTS)), 1);
  assert.equal(
    resolveRewindTarget({ promptIndex: 9, preview: "first prompt" }, parseRewindPoints(POINTS)),
    0,
  );
  assert.throws(() =>
    resolveRewindTarget({ promptIndex: 9, preview: "missing" }, parseRewindPoints(POINTS)),
  );
});

test("a live prompt gets a revert token in prompt order", async () => {
  const sessionId = "live-prompt-order";
  const fake = fakeConnection();
  const { connection, events } = openSession(fake, async () => POINTS, sessionId);
  await prompt(connection, "first prompt", "m1", sessionId);
  userMessage(fake, "first prompt", "m1", sessionId);
  await prompt(connection, "second prompt", "m2", sessionId);
  userMessage(fake, "second prompt", "m2", sessionId);

  assert.deepEqual(connection.capabilities, [
    "session.metrics",
    "session.revert.both",
    "session.revert.conversation",
    "session.revert.files",
  ]);
  assert.deepEqual(
    events
      .filter((event) => event.type === "timeline.item")
      .map((event) => event.item.revertToken),
    [
      { promptIndex: 0, preview: "first prompt" },
      { promptIndex: 1, preview: "second prompt" },
    ],
  );
});

test("replayed user messages get tokens before the session opens", () => {
  const fake = fakeConnection();
  const events = [];
  const connection = attachRewindEvents(fake.connection);
  connection.onEvent((event) => events.push(event));
  fake.emit({
    type: "timeline.item",
    sessionId: "replay-session",
    item: {
      type: "user_message",
      id: "replayed-1",
      messageId: "replayed-1",
      text: "replayed first",
    },
  });
  fake.emit({
    type: "session.opened",
    sessionId: "replay-session",
    cwd: "/tmp/project",
    capabilities: [],
    restoration: "core",
    persistence: { version: 1, data: { sessionId: "native-replay" } },
  });
  assert.deepEqual(events[0].item.revertToken, {
    promptIndex: 0,
    preview: "replayed first",
  });
  assert.equal(liveGrokSession("replay-session").nativeSessionId, "native-replay");
});

test("session opened exposes the three rewind capabilities", () => {
  const fake = fakeConnection();
  const events = [];
  const connection = attachRewindEvents(fake.connection);
  connection.onEvent((event) => events.push(event));
  fake.emit({
    type: "session.opened",
    sessionId: "s1",
    cwd: "/tmp/project",
    capabilities: ["session.persistence"],
    restoration: "core",
  });
  assert.deepEqual(events[0].capabilities, [
    "session.persistence",
    "session.revert.both",
    "session.revert.conversation",
    "session.revert.files",
  ]);
});

test("conversation rewind executes the native conversation mode", async () => {
  const calls = [];
  const request = async (method, params) => {
    calls.push({ method, params });
    if (method === "_x.ai/rewind/points") return POINTS;
    return { success: true, reverted_files: [], clean_files: [], conflicts: [] };
  };
  const fake = fakeConnection();
  const { connection } = openSession(fake, request);
  await prompt(connection, "first prompt", "m1");
  userMessage(fake, "first prompt", "m1");
  await rewindRequest(connection, { promptIndex: 0, preview: "first prompt" }, "conversation");
  await settle();

  const execute = calls.find((call) => call.method === "_x.ai/rewind/execute");
  assert.deepEqual(execute.params, {
    sessionId: "native-1",
    targetPromptIndex: 0,
    mode: "conversation_only",
    force: true,
  });
});

test("a clean file preview executes immediately", async () => {
  const calls = [];
  const request = async (method, params) => {
    calls.push({ method, params });
    if (method === "_x.ai/rewind/points") return POINTS;
    return params.force
      ? { success: true, reverted_files: ["proof.txt"], clean_files: [], conflicts: [] }
      : { success: false, reverted_files: [], clean_files: ["proof.txt"], conflicts: [], error: null };
  };
  const fake = fakeConnection();
  const { connection, events } = openSession(fake, request);
  await prompt(connection, "first prompt", "m1");
  userMessage(fake, "first prompt", "m1");
  await rewindRequest(connection, { promptIndex: 0, preview: "first prompt" }, "files");
  await settle();

  const executions = calls.filter((call) => call.method === "_x.ai/rewind/execute");
  assert.deepEqual(
    executions.map((call) => call.params.force),
    [false, true],
  );
  assert.equal(executions[0].params.mode, "files_only");
  assert.equal(events.some((event) => event.type === "request.completed"), true);
});

test("a conflict preview lists files and needs an explicit overwrite confirmation", async () => {
  let executedWithForce = false;
  let previewPass = 0;
  const calls = [];
  const request = async (method, params) => {
    calls.push({ method, params });
    if (method === "_x.ai/rewind/points") return POINTS;
    if (params.force) {
      executedWithForce = true;
      return { success: true, reverted_files: ["proof.txt"], clean_files: [], conflicts: [] };
    }
    previewPass += 1;
    if (previewPass === 1) {
      return {
        success: false,
        reverted_files: [],
        clean_files: [],
        conflicts: [{ path: "proof.txt", conflict_type: "modified_externally" }],
        error: "External modifications detected. Confirm to revert anyway.",
      };
    }
    return {
      success: false,
      reverted_files: [],
      clean_files: ["proof.txt"],
      conflicts: [],
      error: null,
    };
  };
  const fake = fakeConnection();
  const { connection, events } = openSession(fake, request);
  await prompt(connection, "first prompt", "m1");
  userMessage(fake, "first prompt", "m1");
  await rewindRequest(connection, { promptIndex: 0, preview: "first prompt" }, "both");
  await settle();

  const permission = events.find((event) => event.type === "session.permission");
  assert.ok(permission);
  assert.match(permission.request.description, /proof\.txt/);
  assert.equal(executedWithForce, false);
  assert.equal(events.some((event) => event.type === "request.failed"), false);
  assert.equal(events.filter((event) => event.type === "request.completed").length, 1);

  await permissionResponse(
    connection,
    permission.request.id,
    "allow",
    "rewind-overwrite",
  );
  await settle();
  assert.equal(executedWithForce, true);
  assert.equal(events.filter((event) => event.type === "request.completed").length, 2);
  assert.equal(calls.filter((call) => call.method === "_x.ai/rewind/execute").length, 3);
});

test("a pending conflict blocks another rewind until it is resolved", async () => {
  let forced = 0;
  const request = async (method, params) => {
    if (method === "_x.ai/rewind/points") return POINTS;
    if (params.force) {
      forced += 1;
      return { success: true, reverted_files: [], clean_files: [], conflicts: [] };
    }
    return {
      success: false,
      reverted_files: [],
      clean_files: [],
      conflicts: [{ path: "other.txt", conflict_type: "modified_externally" }],
    };
  };
  const fake = fakeConnection();
  const { connection, events } = openSession(fake, request);
  await prompt(connection, "first prompt", "m1");
  userMessage(fake, "first prompt", "m1");
  await rewindRequest(connection, { promptIndex: 0, preview: "first prompt" }, "files");
  await settle();
  await rewindRequest(connection, { promptIndex: 0, preview: "first prompt" }, "both");
  await settle();
  assert.equal(forced, 0);
  const blocked = events.find(
    (event) => event.type === "request.failed" && /confirmation is already waiting/.test(event.error.message),
  );
  assert.ok(blocked);
});

test("an invalid token fails without calling Grok", async () => {
  const calls = [];
  const request = async (method, params) => {
    calls.push({ method, params });
    return POINTS;
  };
  const fake = fakeConnection();
  const { connection, events } = openSession(fake, request);
  await rewindRequest(connection, { promptIndex: "nope" }, "files");
  await settle();
  assert.equal(calls.length, 0);
  assert.equal(events.some((event) => event.type === "request.failed"), true);
});

test("the live session is available for a native fork and closes cleanly", async () => {
  const fake = fakeConnection();
  const request = async () => ({ newSessionId: "native-2", parentSessionId: "native-1" });
  openSession(fake, request);
  assert.equal(liveGrokSession("s1").nativeSessionId, "native-1");
  assert.equal(liveGrokSessionByNative("native-1"), liveGrokSession("s1"));
  const forked = await liveGrokSession("s1").nativeFork();
  assert.deepEqual(forked, { newSessionId: "native-2", parentSessionId: "native-1" });
  assert.match(nativeForkTitle("agent-1"), /^Grok native fork agent-1$/);
  fake.emit({ type: "session.closed", sessionId: "s1" });
  assert.equal(liveGrokSession("s1"), undefined);
  assert.equal(liveGrokSessionByNative("native-1"), undefined);
});
