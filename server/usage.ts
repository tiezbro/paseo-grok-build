import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { AcpRequest, AcpTransformer } from "@getpaseo/plugin/server/acp";
import type {
  ProviderConnection,
  ProviderEvent,
  ProviderMetric,
  ProviderNotice,
  ProviderUsage,
} from "@getpaseo/plugin/server/provider";

const execFileAsync = promisify(execFile);

export interface GrokTurnUsage {
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens?: number;
  cacheCreationTokens?: number;
  totalTokens?: number;
}

export interface GrokSessionUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  costUsd?: number;
  turnCount?: number;
}

export interface GrokContextReading {
  usedTokens: number;
  maxTokens: number;
}


type JsonRecord = Record<string, unknown>;

interface SessionState {
  nativeSessionId?: string;
  request?: AcpRequest;
  turnUsage?: GrokTurnUsage;
  lastTokenUsage?: ProviderUsage;
  contextKey?: string;
  refreshing?: boolean;
  refreshAgain?: boolean;
  summaryKey?: string;
  summaryRefreshing?: boolean;
  summaryAgain?: boolean;
  profileKey?: string;
}

export type GrokUsageUpdate =
  | { type: "usage"; sessionId: string; usage: ProviderUsage }
  | { type: "metrics"; sessionId: string; metrics: readonly ProviderMetric[] }
  | { type: "notice"; sessionId: string; notice: ProviderNotice };

export interface GrokUsageTrackerOptions {
  command: string;
  env?: NodeJS.ProcessEnv;
  /** GROK_AGENT from the provider launch, when the user set one. */
  requestedAgent?: string;
  runUsage?: (nativeSessionId: string) => Promise<string>;
}

function record(value: unknown): JsonRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function unwrapResult(value: unknown): JsonRecord | null {
  let node = record(value);
  for (let depth = 0; depth < 4 && node && "result" in node; depth += 1) {
    const next = record(node.result);
    if (!next) break;
    node = next;
  }
  return node;
}

export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  const count = Math.round(tokens);
  if (count < 1000) return String(count);
  const tenthsOfThousands = Math.round(count / 100);
  if (tenthsOfThousands < 10000) return `${(tenthsOfThousands / 10).toFixed(1)}K`;
  return `${(Math.round(count / 100000) / 10).toFixed(1)}M`;
}

function tokenPair(input: number, output: number): string {
  return `${formatTokenCount(input)} ↑ · ${formatTokenCount(output)} ↓`;
}

function cachePercent(cachedRead: number | undefined, input: number): number | null {
  // Grok's inputTokens already includes cachedReadTokens; do not add them again.
  if (cachedRead === undefined || !Number.isFinite(cachedRead) || cachedRead < 0) return null;
  if (!Number.isFinite(input) || input <= 0 || cachedRead > input) return null;
  return Math.round((cachedRead / input) * 100);
}

function formatCost(usd: number | undefined): string | null {
  if (usd === undefined || !Number.isFinite(usd) || usd <= 0) return null;
  if (usd < 0.0005) return "<$0.001";
  return usd < 0.9995 ? `$${usd.toFixed(3)}` : `$${usd.toFixed(2)}`;
}

export function turnMetrics(usage: GrokTurnUsage): ProviderMetric[] {
  const metrics: ProviderMetric[] = [];
  if (usage.inputTokens + usage.outputTokens > 0) {
    metrics.push({ label: "Tokens", value: tokenPair(usage.inputTokens, usage.outputTokens) });
  }
  const percent = cachePercent(usage.cachedReadTokens, usage.inputTokens);
  if (percent !== null) {
    metrics.push({ label: "Cache", value: `${percent}%`, ...(percent >= 50 ? { tone: "ok" } : {}) });
  }
  return metrics;
}

export function sessionMetrics(usage: GrokSessionUsage): ProviderMetric[] {
  const input = usage.inputTokens ?? 0;
  const output = usage.outputTokens ?? 0;
  const metrics: ProviderMetric[] = [];
  if (input + output > 0) {
    metrics.push({ label: "Session tokens", value: tokenPair(input, output) });
  }
  const percent = cachePercent(usage.cachedReadTokens, input);
  if (percent !== null) {
    metrics.push({ label: "Session cache", value: `${percent}%`, ...(percent >= 50 ? { tone: "ok" } : {}) });
  }
  const cost = formatCost(usage.costUsd);
  if (cost) metrics.push({ label: "Cost", value: cost });
  return metrics;
}

export function parseSessionUsage(output: string): GrokSessionUsage | null {
  const start = output.indexOf("{");
  if (start < 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(output.slice(start));
  } catch {
    return null;
  }
  const root = record(parsed);
  const session = record(root?.session) ?? root;
  if (!session) return null;
  const usage: GrokSessionUsage = {};
  const input = finiteNumber(session.inputTokens);
  const tokensOut = finiteNumber(session.outputTokens);
  const cached = finiteNumber(session.cachedReadTokens);
  const cost = finiteNumber(session.costUsd) ?? finiteNumber(session.totalCostUsd);
  const turns = finiteNumber(session.turnCount);
  if (input !== undefined) usage.inputTokens = input;
  if (tokensOut !== undefined) usage.outputTokens = tokensOut;
  if (cached !== undefined) usage.cachedReadTokens = cached;
  if (cost !== undefined) usage.costUsd = cost;
  if (turns !== undefined) usage.turnCount = turns;
  return Object.keys(usage).length > 0 ? usage : null;
}

export function agentNameFromSessionInfo(payload: unknown): string | undefined {
  return text(unwrapResult(payload)?.agentName);
}

export function agentProfileNotice(
  agentName: string,
  requestedAgent?: string,
): Omit<ProviderNotice, "id"> | null {
  const name = agentName.trim();
  if (!name) return null;
  const requested = requestedAgent?.trim();
  if (!requested) {
    return {
      severity: "info",
      title: "Grok agent profile",
      description: `This session runs the "${name}" agent profile.`,
    };
  }
  if (requested.includes("/") || requested.includes("\\")) {
    return {
      severity: "info",
      title: "Grok agent profile",
      description: `This session runs the "${name}" agent profile from the GROK_AGENT definition file.`,
    };
  }
  if (requested !== name) {
    return {
      severity: "warning",
      title: "Grok agent profile differs from GROK_AGENT",
      description: `GROK_AGENT requested "${requested}"; this session runs "${name}".`,
    };
  }
  return {
    severity: "info",
    title: "Grok agent profile",
    description: `This session runs the requested GROK_AGENT profile "${name}".`,
  };
}

export function contextFromSessionInfo(payload: unknown): GrokContextReading | null {
  const root = unwrapResult(payload);
  const context = record(root?.context) ?? root;
  if (!context) return null;
  const used = finiteNumber(context.used);
  const max = finiteNumber(context.total);
  if (used === undefined || used < 0 || max === undefined || max <= 0) return null;
  return { usedTokens: used, maxTokens: max };
}

export function turnUsageFromNotification(params: unknown): GrokTurnUsage | null {
  const update = record(record(params)?.update);
  if (!update || update.sessionUpdate !== "turn_completed") return null;
  const usage = record(update.usage);
  if (!usage) return null;
  const inputTokens = finiteNumber(usage.inputTokens);
  const outputTokens = finiteNumber(usage.outputTokens);
  if (inputTokens === undefined || outputTokens === undefined) return null;
  const result: GrokTurnUsage = { inputTokens, outputTokens };
  const cached = finiteNumber(usage.cachedReadTokens);
  const cacheCreation = finiteNumber(usage.cacheCreationTokens);
  const total = finiteNumber(usage.totalTokens);
  if (cached !== undefined) result.cachedReadTokens = cached;
  if (cacheCreation !== undefined) result.cacheCreationTokens = cacheCreation;
  if (total !== undefined) result.totalTokens = total;
  return result;
}

export class GrokUsageTracker {
  private readonly sessions = new Map<string, SessionState>();
  private readonly listeners = new Set<(update: GrokUsageUpdate) => void>();
  private readonly options: GrokUsageTrackerOptions;
  private profileSequence = 0;

  constructor(options: GrokUsageTrackerOptions) {
    this.options = options;
  }

  subscribe(listener: (update: GrokUsageUpdate) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  rememberRequest(sessionId: string, request: AcpRequest): void {
    this.state(sessionId).request = request;
  }

  rememberNativeSession(sessionId: string, nativeSessionId: string): void {
    const state = this.state(sessionId);
    if (state.nativeSessionId === nativeSessionId) return;
    state.nativeSessionId = nativeSessionId;
    this.refreshContext(sessionId);
  }

  observeNotification(sessionId: string, method: string, params: unknown): void {
    const state = this.state(sessionId);
    const paramsRecord = record(params);
    const nativeSessionId = text(paramsRecord?.sessionId);
    if (nativeSessionId) this.rememberNativeSession(sessionId, nativeSessionId);

    const update = record(paramsRecord?.update);
    if (!update) return;
    const replayed =
      method === "_x.ai/session/update" ||
      record(paramsRecord?._meta)?.isReplay === true;

    if (update.sessionUpdate === "turn_completed") {
      const usage = turnUsageFromNotification(params);
      if (usage) {
        state.lastTokenUsage = {
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          ...(usage.cachedReadTokens !== undefined
            ? { cachedInputTokens: usage.cachedReadTokens }
            : {}),
        };
        if (!replayed) state.turnUsage = usage;
      }
      if (!replayed) this.refreshContext(sessionId);
      return;
    }

    if (update.sessionUpdate === "auto_compact_completed") {
      this.refreshContext(sessionId);
    }
  }

  takeTurnUsage(sessionId: string): GrokTurnUsage | null {
    const state = this.sessions.get(sessionId);
    if (!state?.turnUsage) return null;
    const usage = state.turnUsage;
    state.turnUsage = undefined;
    return usage;
  }

  clearTurnUsage(sessionId: string): void {
    const state = this.sessions.get(sessionId);
    if (state) state.turnUsage = undefined;
  }

  forget(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  refreshContext(sessionId: string): void {
    const state = this.state(sessionId);
    const nativeSessionId = state.nativeSessionId;
    const request = state.request;
    if (!nativeSessionId || !request) return;
    if (state.refreshing) {
      state.refreshAgain = true;
      return;
    }
    state.refreshing = true;
    void request("_x.ai/session/info", { sessionId: nativeSessionId })
      .then((payload) => {
        if (!this.sessions.has(sessionId)) return;
        this.publishAgentProfile(sessionId, payload);
        const reading = contextFromSessionInfo(payload);
        if (reading) this.publishContext(sessionId, reading);
        else this.publishContextUnavailable(sessionId);
      })
      .catch(() => {
        this.publishContextUnavailable(sessionId);
      })
      .finally(() => {
        state.refreshing = false;
        if (state.refreshAgain) {
          state.refreshAgain = false;
          this.refreshContext(sessionId);
        }
      });
  }

  refreshSessionSummary(sessionId: string): void {
    const state = this.state(sessionId);
    const nativeSessionId = state.nativeSessionId;
    if (!nativeSessionId) return;
    if (state.summaryRefreshing) {
      state.summaryAgain = true;
      return;
    }
    state.summaryRefreshing = true;
    void this.readSessionUsage(nativeSessionId)
      .then((output) => {
        if (!this.sessions.has(sessionId)) return;
        const parsed = parseSessionUsage(output);
        if (!parsed) return;
        const metrics = sessionMetrics(parsed);
        if (metrics.length === 0) return;
        const key = JSON.stringify(metrics);
        if (key === state.summaryKey) return;
        state.summaryKey = key;
        this.publish({ type: "metrics", sessionId, metrics });
      })
      .catch(() => undefined)
      .finally(() => {
        state.summaryRefreshing = false;
        if (state.summaryAgain) {
          state.summaryAgain = false;
          this.refreshSessionSummary(sessionId);
        }
      });
  }

  private state(sessionId: string): SessionState {
    let state = this.sessions.get(sessionId);
    if (!state) {
      state = {};
      this.sessions.set(sessionId, state);
    }
    return state;
  }

  private publishAgentProfile(sessionId: string, payload: unknown): void {
    const state = this.state(sessionId);
    const agentName = agentNameFromSessionInfo(payload);
    if (!agentName) return;
    const key = `${agentName}\u0000${this.options.requestedAgent ?? ""}`;
    if (state.profileKey === key) return;
    state.profileKey = key;
    const notice = agentProfileNotice(agentName, this.options.requestedAgent);
    if (!notice) return;
    this.profileSequence += 1;
    this.publish({
      type: "notice",
      sessionId,
      notice: { id: `grok-agent-profile-${this.profileSequence}`, ...notice },
    });
  }

  private publishContextUnavailable(sessionId: string): void {
    const state = this.sessions.get(sessionId);
    if (!state?.contextKey) return;
    const usage: ProviderUsage = { ...(state.lastTokenUsage ?? {}) };
    const key = JSON.stringify(usage);
    if (key === state.contextKey) return;
    state.contextKey = key;
    this.publish({ type: "usage", sessionId, usage });
  }

  private publishContext(sessionId: string, reading: GrokContextReading): void {
    const state = this.state(sessionId);
    const usage: ProviderUsage = {
      ...(state.lastTokenUsage ?? {}),
      contextWindowUsedTokens: reading.usedTokens,
      contextWindowMaxTokens: reading.maxTokens,
    };
    const key = JSON.stringify(usage);
    if (key === state.contextKey) return;
    state.contextKey = key;
    this.publish({ type: "usage", sessionId, usage });
  }

  private publish(update: GrokUsageUpdate): void {
    for (const listener of this.listeners) listener(update);
  }

  private async readSessionUsage(nativeSessionId: string): Promise<string> {
    if (this.options.runUsage) return await this.options.runUsage(nativeSessionId);
    const { stdout } = await execFileAsync(this.options.command, ["usage", nativeSessionId], {
      env: this.options.env,
      encoding: "utf8",
      timeout: 15_000,
      maxBuffer: 1_000_000,
    });
    return stdout;
  }
}

export function createUsageTransformer(tracker: GrokUsageTracker): AcpTransformer {
  return {
    configure(_change, context) {
      tracker.rememberRequest(context.sessionId, context.request);
      return Promise.resolve("pass");
    },
    notification(notification, context) {
      tracker.observeNotification(context.sessionId, notification.method, notification.params);
      return null;
    },
  };
}

export function attachUsageEvents(
  connection: ProviderConnection,
  tracker: GrokUsageTracker,
): ProviderConnection {
  const listeners = new Set<(event: ProviderEvent) => void>();
  const opened = new Set<string>();
  const delivered = new Set<string>();
  const queued = new Map<string, GrokUsageUpdate[]>();
  const flushTimers = new Map<string, ReturnType<typeof setTimeout>>();
  // The ACP adapter does not list session.metrics, but this wrapper publishes it.
  const capabilities = connection.capabilities.includes("session.metrics")
    ? connection.capabilities
    : [...connection.capabilities, "session.metrics"];

  const publish = (event: ProviderEvent) => {
    for (const listener of listeners) listener(event);
  };

  const deliver = (update: GrokUsageUpdate) => {
    if (update.type === "usage") {
      publish({ type: "session.usage", sessionId: update.sessionId, usage: update.usage });
    } else if (update.type === "metrics") {
      publish({ type: "session.metrics", sessionId: update.sessionId, metrics: update.metrics });
    } else {
      publish({ type: "session.notice", sessionId: update.sessionId, notice: update.notice });
    }
  };

  const flush = (sessionId: string) => {
    const timer = flushTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      flushTimers.delete(sessionId);
    }
    delivered.add(sessionId);
    const pending = queued.get(sessionId);
    if (!pending) return;
    queued.delete(sessionId);
    for (const update of pending) deliver(update);
  };

  const scheduleFlush = (sessionId: string) => {
    if (flushTimers.has(sessionId)) return;
    flushTimers.set(
      sessionId,
      setTimeout(() => {
        flushTimers.delete(sessionId);
        flush(sessionId);
      }, 1500),
    );
  };

  const unsubscribeTracker = tracker.subscribe((update) => {
    if (update.type === "notice") {
      deliver(update);
      return;
    }
    if (!opened.has(update.sessionId) || !delivered.has(update.sessionId)) {
      const pending = queued.get(update.sessionId) ?? [];
      pending.push(update);
      queued.set(update.sessionId, pending);
      if (opened.has(update.sessionId)) scheduleFlush(update.sessionId);
      return;
    }
    deliver(update);
  });

  const unsubscribeConnection = connection.onEvent((event) => {
    let outgoing = event;
    if (event.type === "session.opened") {
      const persistence = record(event.persistence?.data);
      const nativeSessionId = text(persistence?.sessionId);
      if (nativeSessionId) tracker.rememberNativeSession(event.sessionId, nativeSessionId);
      tracker.refreshContext(event.sessionId);
      tracker.refreshSessionSummary(event.sessionId);
    } else if (event.type === "session.ready") {
      opened.add(event.sessionId);
      scheduleFlush(event.sessionId);
    } else if (event.type === "session.config") {
      tracker.refreshContext(event.sessionId);
    } else if (event.type === "session.turn") {
      if (event.state === "started") flush(event.sessionId);
      if (event.state === "started" || event.state === "canceled" || event.state === "failed") {
        tracker.clearTurnUsage(event.sessionId);
      } else if (event.state === "completed") {
        const usage = tracker.takeTurnUsage(event.sessionId);
        if (usage) {
          const metrics = turnMetrics(usage);
          if (metrics.length > 0) outgoing = { ...event, metrics };
        }
        tracker.refreshSessionSummary(event.sessionId);
      }
    } else if (event.type === "session.closed") {
      opened.delete(event.sessionId);
      delivered.delete(event.sessionId);
      queued.delete(event.sessionId);
      tracker.forget(event.sessionId);
      const timer = flushTimers.get(event.sessionId);
      if (timer) {
        clearTimeout(timer);
        flushTimers.delete(event.sessionId);
      }
    }
    publish(outgoing);
  });

  return {
    version: connection.version,
    capabilities,
    send: (input) => connection.send(input),
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async close() {
      unsubscribeConnection();
      unsubscribeTracker();
      for (const timer of flushTimers.values()) clearTimeout(timer);
      flushTimers.clear();
      listeners.clear();
      await connection.close();
    },
  };
}
