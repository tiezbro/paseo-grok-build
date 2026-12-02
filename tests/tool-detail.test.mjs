import assert from "node:assert/strict";
import test from "node:test";

import { createToolDetailTransformer } from "../server/tool-detail.ts";

function bashCall(overrides = {}) {
  return {
    id: "call_1",
    title: "Execute `false`",
    kind: "execute",
    status: "completed",
    input: { variant: "Bash", command: "false", description: "run a failing command" },
    output: {
      type: "Bash",
      output: [],
      output_for_prompt: "exit: 7\n",
      exit_code: 7,
      command: "false",
      truncated: false,
      signal: null,
      timed_out: false,
      current_dir: "/tmp/repo",
      output_file: "",
      total_bytes: 0,
    },
    content: [{ type: "content", content: { type: "text", text: "" } }],
    locations: [],
    ...overrides,
  };
}

function detailOf(call) {
  const transformed = createToolDetailTransformer().toolCall(call, { sessionId: "session" });
  return transformed.detail;
}

test("a successful shell command keeps its output and records exit code 0", () => {
  const detail = detailOf(
    bashCall({
      output: {
        type: "Bash",
        output: [],
        output_for_prompt: "exit: 0\nPGB09-STDOUT\n",
        exit_code: 0,
        command: "printf PGB09-STDOUT",
        truncated: false,
        signal: null,
        timed_out: false,
        current_dir: "/tmp/repo",
        output_file: "",
        total_bytes: 13,
      },
      content: [{ type: "content", content: { type: "text", text: "PGB09-STDOUT\n" } }],
    }),
  );

  assert.equal(detail.type, "shell");
  assert.equal(detail.command, "false");
  assert.equal(detail.cwd, "/tmp/repo");
  assert.equal(detail.output, "PGB09-STDOUT\n");
  assert.equal(detail.exitCode, 0);
});

test("a nonzero exit is visible in the expanded shell output", () => {
  const detail = detailOf(
    bashCall({
      content: [{ type: "content", content: { type: "text", text: "PGB09-FAIL-ERR\n" } }],
    }),
  );

  assert.equal(detail.type, "shell");
  assert.equal(detail.exitCode, 7);
  assert.match(detail.output, /PGB09-FAIL-ERR/);
  assert.match(detail.output, /exit code: 7/);
});

test("a command with no output still shows its nonzero exit", () => {
  const detail = detailOf(bashCall());

  assert.equal(detail.output, "[exit code: 7]");
});

test("truncated output names the cut and the full output file", () => {
  const detail = detailOf(
    bashCall({
      output: {
        type: "Bash",
        output: [],
        output_for_prompt: "",
        exit_code: 0,
        command: "seq 1 4000",
        truncated: true,
        signal: null,
        timed_out: false,
        current_dir: "/tmp/repo",
        output_file: "/tmp/repo/.grok/terminal/call_1.log",
        total_bytes: 59311,
      },
      content: [{ type: "content", content: { type: "text", text: "PGB09-BIG-1\n" } }],
    }),
  );

  assert.match(detail.output, /PGB09-BIG-1/);
  assert.match(detail.output, /output truncated/);
  assert.match(detail.output, /59311 bytes/);
  assert.match(detail.output, /\/tmp\/repo\/\.grok\/terminal\/call_1\.log/);
});

test("a timed out or signalled command reports the reason", () => {
  const detail = detailOf(
    bashCall({
      output: {
        type: "Bash",
        output: [],
        output_for_prompt: "",
        exit_code: null,
        command: "sleep 30",
        truncated: false,
        signal: "SIGKILL",
        timed_out: true,
        current_dir: "/tmp/repo",
        output_file: "",
        total_bytes: 0,
      },
    }),
  );

  assert.match(detail.output, /timed out/);
  assert.match(detail.output, /SIGKILL/);
});

test("a running command does not claim a final exit code", () => {
  const detail = detailOf(
    bashCall({
      status: "in_progress",
      output: {
        type: "Bash",
        output: [],
        output_for_prompt: "",
        exit_code: 0,
        command: "false",
        truncated: false,
        signal: null,
        timed_out: false,
        current_dir: "/tmp/repo",
        output_file: "",
        total_bytes: 0,
      },
    }),
  );

  assert.equal(detail.exitCode, undefined);
  assert.equal(detail.output, undefined);
});

test("non-shell tool calls are left to the standard ACP detail", () => {
  const call = {
    id: "call_2",
    title: "Read notes.txt",
    kind: "read",
    status: "completed",
    input: { target_file: "notes.txt" },
    output: { content: "PGB09-ORIGINAL" },
    content: [],
    locations: [],
  };
  const transformed = createToolDetailTransformer().toolCall(call, { sessionId: "session" });

  assert.deepEqual(transformed, call);
});
