import type { AcpVendorUpdate } from "@getpaseo/plugin/server/acp";
import type { ProviderTimelineItem } from "@getpaseo/plugin/server/provider";

const RETRY_METHODS = new Set(["_x.ai/session_notification", "_x.ai/session/update"]);

interface RetryAttempt {
  attempt: number;
  maxRetries?: number;
  reason: string;
  errorType?: string;
}

interface RetryEpisode {
  callId: string;
  attempts: RetryAttempt[];
}

interface SessionRetryState {
  nextCallId: number;
  active: RetryEpisode | null;
}

type RetryState =
  | {
      kind: "retrying";
      attempt: number;
      maxRetries?: number;
      reason?: string;
      errorType?: string;
    }
  | {
      kind: "exhausted";
      attempts?: number;
      reason?: string;
      rateLimited: boolean;
    }
  | {
      kind: "failed";
      errorType?: string;
      message?: string;
    };

type ToolCallItem = Extract<ProviderTimelineItem, { type: "tool_call" }>;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function nonEmptyText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function retryUpdate(params: unknown): Record<string, unknown> | undefined {
  const record = asRecord(params);
  if (!record) {
    return undefined;
  }
  const update = asRecord(record.update) ?? record;
  return update.sessionUpdate === "retry_state" ? update : undefined;
}

function parseRetryState(params: unknown): RetryState | null {
  const update = retryUpdate(params);
  if (!update) {
    return null;
  }
  const type = nonEmptyText(update.type)?.toLowerCase();
  if (type === "retrying") {
    const attempt = count(update.attempt);
    if (attempt === undefined || attempt < 1) {
      return null;
    }
    return {
      kind: "retrying",
      attempt,
      maxRetries: count(update.max_retries) ?? count(update.maxRetries),
      reason: nonEmptyText(update.reason),
      errorType: nonEmptyText(update.error_type) ?? nonEmptyText(update.errorType),
    };
  }
  if (type === "exhausted") {
    return {
      kind: "exhausted",
      attempts: count(update.attempts),
      reason: nonEmptyText(update.reason),
      rateLimited: update.is_rate_limited === true || update.isRateLimited === true,
    };
  }
  if (type === "failed") {
    return {
      kind: "failed",
      errorType: nonEmptyText(update.error_type) ?? nonEmptyText(update.errorType),
      message: nonEmptyText(update.message),
    };
  }
  return null;
}

function completionKind(params: unknown): "recovered" | "ended" | null {
  const record = asRecord(params);
  if (!record) {
    return null;
  }
  const update = asRecord(record.update) ?? record;
  if (update.sessionUpdate === "response_completed") {
    return "recovered";
  }
  return update.sessionUpdate === "turn_completed" ? "ended" : null;
}

function attemptLine(attempt: RetryAttempt): string {
  const detail = attempt.reason || attempt.errorType || "retrying";
  return `Attempt ${attempt.attempt}: ${detail}`;
}

function retryToolCall(
  episode: RetryEpisode,
  input: {
    label: string;
    text?: string;
    status: ToolCallItem["status"];
    error?: unknown;
    metadata: Record<string, unknown>;
  },
): ToolCallItem {
  return {
    type: "tool_call",
    id: episode.callId,
    callId: episode.callId,
    name: "grok_retry",
    detail: {
      type: "plain_text",
      label: input.label,
      ...(input.text ? { text: input.text } : {}),
      icon: "sparkles",
    },
    status: input.status,
    ...(input.status === "failed"
      ? { error: input.error ?? { message: input.text ?? input.label } }
      : { error: null }),
    metadata: { synthetic: true, source: "grok_retry_state", ...input.metadata },
  } as ToolCallItem;
}

export class GrokRetryProjector {
  private readonly sessions = new Map<string, SessionRetryState>();

  handle(sessionId: string, method: string, params: unknown): AcpVendorUpdate | null {
    if (!RETRY_METHODS.has(method)) {
      return null;
    }
    const state = this.stateFor(sessionId);
    const retry = parseRetryState(params);
    if (retry) {
      return this.reduceRetry(sessionId, state, retry);
    }
    const completion = completionKind(params);
    if (completion === "recovered") {
      return this.recovered(state);
    }
    if (completion === "ended") {
      // A turn boundary always closes the retry episode. A cancelled or failed
      // turn keeps its running row for the host to terminalize; the next turn
      // must start a fresh row instead of updating the finished one.
      state.active = null;
    }
    return null;
  }

  private stateFor(sessionId: string): SessionRetryState {
    const existing = this.sessions.get(sessionId);
    if (existing) {
      return existing;
    }
    const state: SessionRetryState = { nextCallId: 0, active: null };
    this.sessions.set(sessionId, state);
    return state;
  }

  private reduceRetry(
    sessionId: string,
    state: SessionRetryState,
    retry: RetryState,
  ): AcpVendorUpdate | null {
    if (retry.kind === "retrying") {
      return this.retrying(sessionId, state, retry);
    }
    // A terminal state with no retry row means the request never retried. The
    // ACP prompt error Paseo receives then carries a generic message, so keep
    // the native reason in the timeline instead.
    const episode = state.active;
    if (!episode) {
      const message =
        retry.kind === "exhausted"
          ? retry.reason ?? "Grok retries exhausted"
          : retry.message ?? retry.errorType ?? "Grok request failed";
      return {
        type: "timeline",
        item: {
          type: "error",
          id: "grok-request-error",
          message:
            retry.kind === "exhausted"
              ? `Grok retries exhausted: ${message}`
              : retry.errorType
                ? `Grok request failed (${retry.errorType}): ${message}`
                : message,
        },
      };
    }
    state.active = null;
    if (retry.kind === "exhausted") {
      const observed = episode.attempts.at(-1)?.attempt ?? episode.attempts.length;
      const attempts = retry.attempts && retry.attempts > 0 ? retry.attempts : observed;
      const reason = retry.reason ?? "Grok retries exhausted";
      const reasons = episode.attempts.map(attemptLine).join("\n");
      const rateLimited = retry.rateLimited ? " (rate limited)" : "";
      return {
        type: "timeline",
        item: retryToolCall(episode, {
          label: `Retry exhausted${rateLimited}`,
          text: `Gave up after ${attempts} attempt(s): ${reason}${reasons ? `\n${reasons}` : ""}`,
          status: "failed",
          error: { message: reason },
          metadata: {
            terminal: "exhausted",
            attempts,
            ...(retry.attempts !== undefined && retry.attempts !== attempts
              ? { reportedAttempts: retry.attempts }
              : {}),
            rateLimited: retry.rateLimited,
          },
        }),
      };
    }
    const message = retry.message ?? retry.errorType ?? "Grok request failed";
    const reasons = episode.attempts.map(attemptLine).join("\n");
    return {
      type: "timeline",
      item: retryToolCall(episode, {
        label: retry.errorType ? `Retry failed: ${retry.errorType}` : "Retry failed",
        text: `${message}${reasons ? `\n${reasons}` : ""}`,
        status: "failed",
        error: { message },
        metadata: { terminal: "failed", ...(retry.errorType ? { errorType: retry.errorType } : {}) },
      }),
    };
  }

  private retrying(
    sessionId: string,
    state: SessionRetryState,
    retry: Extract<RetryState, { kind: "retrying" }>,
  ): AcpVendorUpdate {
    const lastAttempt = state.active?.attempts.at(-1)?.attempt ?? 0;
    const startsNewEpisode =
      !state.active ||
      retry.attempt < lastAttempt ||
      (retry.attempt === 1 && lastAttempt !== 1);
    if (startsNewEpisode) {
      state.nextCallId += 1;
      state.active = { callId: `grok-retry:${sessionId}:${state.nextCallId}`, attempts: [] };
    }
    const episode = state.active as RetryEpisode;
    const entry: RetryAttempt = {
      attempt: retry.attempt,
      maxRetries: retry.maxRetries,
      reason: retry.reason ?? retry.errorType ?? "retrying",
      errorType: retry.errorType,
    };
    const last = episode.attempts.at(-1);
    if (last && last.attempt === retry.attempt) {
      episode.attempts[episode.attempts.length - 1] = entry;
    } else {
      episode.attempts.push(entry);
    }
    const limit = retry.maxRetries !== undefined ? `/${retry.maxRetries}` : "";
    return {
      type: "timeline",
      item: retryToolCall(episode, {
        label: `Retrying ${retry.attempt}${limit}`,
        text: episode.attempts.map(attemptLine).join("\n"),
        status: "running",
        metadata: {
          attempt: retry.attempt,
          ...(retry.maxRetries !== undefined ? { maxRetries: retry.maxRetries } : {}),
          ...(retry.errorType ? { errorType: retry.errorType } : {}),
        },
      }),
    };
  }

  private recovered(state: SessionRetryState): AcpVendorUpdate | null {
    const episode = state.active;
    if (!episode) {
      return null;
    }
    state.active = null;
    const last = episode.attempts.at(-1);
    const limit = last?.maxRetries !== undefined ? `/${last.maxRetries}` : "";
    return {
      type: "timeline",
      item: retryToolCall(episode, {
        label: last ? `Retrying ${last.attempt}${limit} recovered` : "Retrying recovered",
        text: [
          last ? `Recovered after attempt ${last.attempt}${limit}.` : "Recovered.",
          episode.attempts.map(attemptLine).join("\n"),
        ]
          .filter(Boolean)
          .join("\n"),
        status: "completed",
        metadata: {
          terminal: "recovered",
          ...(last ? { attempt: last.attempt } : {}),
          ...(last?.maxRetries !== undefined ? { maxRetries: last.maxRetries } : {}),
        },
      }),
    };
  }
}
