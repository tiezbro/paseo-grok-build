import assert from "node:assert/strict";
import test from "node:test";

import { createGrokRetryTransformer } from "../server/provider.ts";
import { GrokRetryProjector } from "../server/retry.ts";

const SESSION = "session-a";

function notification(update) {
  return {
    method: "_x.ai/session_notification",
    params: { sessionId: "native-a", update },
  };
}

function retrying(attempt, opts = {}) {
  return notification({
    sessionUpdate: "retry_state",
    type: "retrying",
    attempt,
    max_retries: 50,
    reason: `temporary ${attempt}`,
    error_type: "api",
    ...opts,
  });
}

function emit(projector, event, sessionId = SESSION) {
  const result = projector.handle(sessionId, event.method, event.params);
  return result?.type === "timeline" ? result.item : result;
}

test("consecutive retries update one row and recovery closes it", () => {
  const projector = new GrokRetryProjector();

  const first = emit(projector, retrying(1));
  assert.equal(first.type, "tool_call");
  assert.equal(first.id, first.callId);
  assert.equal(first.name, "grok_retry");
  assert.equal(first.status, "running");
  assert.equal(first.detail.type, "plain_text");
  assert.equal(first.detail.label, "Retrying 1/50");
  assert.match(first.detail.text, /Attempt 1: temporary 1/);
  assert.deepEqual(first.metadata, {
    synthetic: true,
    source: "grok_retry_state",
    attempt: 1,
    maxRetries: 50,
    errorType: "api",
  });

  const second = emit(projector, retrying(2));
  assert.equal(second.id, first.id);
  assert.equal(second.callId, first.callId);
  assert.equal(second.detail.label, "Retrying 2/50");
  assert.match(second.detail.text, /Attempt 1: temporary 1/);
  assert.match(second.detail.text, /Attempt 2: temporary 2/);
  assert.equal(second.metadata.attempt, 2);

  const third = emit(projector, retrying(3));
  assert.equal(third.id, first.id);
  assert.match(third.detail.text, /Attempt 3: temporary 3/);

  const recovered = emit(projector, notification({ sessionUpdate: "response_completed" }));
  assert.equal(recovered.id, first.id);
  assert.equal(recovered.status, "completed");
  assert.equal(recovered.detail.label, "Retrying 3/50 recovered");
  assert.match(recovered.detail.text, /Recovered after attempt 3\/50/);
  assert.match(recovered.detail.text, /Attempt 1: temporary 1/);
  assert.equal(recovered.metadata.terminal, "recovered");
});

test("a normal path without retry emits no timeline row", () => {
  const projector = new GrokRetryProjector();

  assert.equal(
    emit(projector, notification({ sessionUpdate: "response_completed" })),
    null,
  );
  assert.equal(
    emit(projector, notification({ sessionUpdate: "turn_completed", stop_reason: "end_turn" })),
    null,
  );
  assert.equal(
    emit(projector, {
      method: "session/update",
      params: { update: { sessionUpdate: "agent_message_chunk" } },
    }),
    null,
  );
  assert.equal(
    emit(projector, {
      method: "_x.ai/session_notification",
      params: { update: { sessionUpdate: "hook_execution" } },
    }),
    null,
  );
});

test("retry exhaustion closes the same row as failed and reports the limit", () => {
  const projector = new GrokRetryProjector();
  const first = emit(projector, retrying(1, { max_retries: 2 }));
  emit(projector, retrying(2, { max_retries: 2 }));
  const exhausted = emit(
    projector,
    notification({
      sessionUpdate: "retry_state",
      type: "exhausted",
      attempts: 2,
      reason: "API error (status 503 Service Unavailable)",
      is_rate_limited: false,
    }),
  );

  assert.equal(exhausted.id, first.id);
  assert.equal(exhausted.status, "failed");
  assert.equal(exhausted.detail.label, "Retry exhausted");
  assert.match(exhausted.detail.text, /Gave up after 2 attempt\(s\)/);
  assert.match(exhausted.detail.text, /Attempt 2: temporary 2/);
  assert.equal(exhausted.metadata.terminal, "exhausted");
  assert.equal(exhausted.error.message, "API error (status 503 Service Unavailable)");
});

test("rate-limited exhaustion stays distinguishable", () => {
  const projector = new GrokRetryProjector();
  emit(projector, retrying(1, { max_retries: 5 }));
  const exhausted = emit(
    projector,
    notification({
      sessionUpdate: "retry_state",
      type: "exhausted",
      attempts: 5,
      reason: "rate limit",
      is_rate_limited: true,
    }),
  );

  assert.equal(exhausted.detail.label, "Retry exhausted (rate limited)");
  assert.equal(exhausted.metadata.rateLimited, true);
});

test("an immediate failure keeps the native reason without a fake retry row", () => {
  const projector = new GrokRetryProjector();
  const item = emit(
    projector,
    notification({
      sessionUpdate: "retry_state",
      type: "failed",
      error_type: "api",
      message: "API error (status 400 Bad Request)",
    }),
  );

  assert.equal(item.type, "error");
  assert.match(item.message, /API error \(status 400 Bad Request\)/);
  assert.match(item.message, /\(api\)/);
});

test("a failure after retries closes the retry row with the native reason", () => {
  const projector = new GrokRetryProjector();
  const first = emit(projector, retrying(1));
  const failed = emit(
    projector,
    notification({
      sessionUpdate: "retry_state",
      type: "failed",
      error_type: "api",
      message: "API error (status 400 Bad Request): rejected",
    }),
  );

  assert.equal(failed.id, first.id);
  assert.equal(failed.status, "failed");
  assert.equal(failed.detail.label, "Retry failed: api");
  assert.match(failed.detail.text, /status 400 Bad Request/);
  assert.match(failed.detail.text, /Attempt 1: temporary 1/);
});

test("a cancelled turn closes the episode without recovery", () => {
  const projector = new GrokRetryProjector();
  const first = emit(projector, retrying(1));

  assert.equal(
    emit(
      projector,
      notification({
        sessionUpdate: "turn_completed",
        stop_reason: "cancelled",
        cancellationCategory: "MidTurnAbort",
      }),
    ),
    null,
  );
  assert.equal(emit(projector, notification({ sessionUpdate: "response_completed" })), null);

  const nextTurn = emit(projector, retrying(1));
  assert.notEqual(nextTurn.id, first.id);
});

test("sessions and retry episodes keep separate rows", () => {
  const projector = new GrokRetryProjector();
  const a1 = emit(projector, retrying(1), "session-a");
  const b1 = emit(projector, retrying(1), "session-b");

  assert.notEqual(a1.id, b1.id);

  const a2 = emit(projector, retrying(2), "session-a");
  assert.equal(a2.id, a1.id);

  const bRecovered = emit(
    projector,
    notification({ sessionUpdate: "response_completed" }),
    "session-b",
  );
  assert.equal(bRecovered.id, b1.id);
  assert.equal(bRecovered.status, "completed");

  const aRecovered = emit(
    projector,
    notification({ sessionUpdate: "response_completed" }),
    "session-a",
  );
  assert.equal(aRecovered.status, "completed");
  assert.equal(aRecovered.metadata.attempt, 2);
});

test("a fresh retry after recovery starts a new row", () => {
  const projector = new GrokRetryProjector();
  const first = emit(projector, retrying(1));
  emit(projector, notification({ sessionUpdate: "response_completed" }));
  const next = emit(projector, retrying(1));

  assert.notEqual(next.id, first.id);
});

test("camelCase native fields are accepted", () => {
  const projector = new GrokRetryProjector();
  const item = emit(
    projector,
    notification({
      sessionUpdate: "retry_state",
      type: "retrying",
      attempt: 2,
      maxRetries: 7,
      reason: "stream reset",
      errorType: "network",
    }),
  );

  assert.equal(item.detail.label, "Retrying 2/7");
  assert.equal(item.metadata.maxRetries, 7);
  assert.equal(item.metadata.errorType, "network");
});

test("the provider wires the retry transformer through the public ACP surface", () => {
  const projector = new GrokRetryProjector();
  const transformer = createGrokRetryTransformer(projector);
  const update = transformer.notification?.(notification({
    sessionUpdate: "retry_state",
    type: "retrying",
    attempt: 1,
    max_retries: 50,
    reason: "temporary",
  }), { sessionId: SESSION });

  assert.equal(update.type, "timeline");
  assert.match(update.item.callId, /^grok-retry:session-a:\d+$/);
});
