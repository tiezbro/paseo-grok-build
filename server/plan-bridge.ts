import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

import type { AcpStream, AcpStreamMessage, AcpTransformer } from "@getpaseo/plugin/server/acp";
import type {
  ProviderConfigState,
  ProviderConnection,
  ProviderEvent,
  ProviderInput,
  ProviderLaunch,
  ProviderMode,
} from "@getpaseo/plugin/server/provider";
import type { JsonValue } from "@getpaseo/protocol/agent-types";

const DEFAULT_COMMAND = ["grok", "agent", "stdio"] as const;

const MODES: readonly ProviderMode[] = [
  { id: "plan", label: "Plan", description: "Research and propose a plan before changing files" },
  { id: "ask", label: "Ask", description: "Answer questions without changing files" },
  { id: "default", label: "Agent", description: "Use the session's tools to make changes" },
];

const PLAN_OPTIONS = [
  { optionId: "approve", name: "Approve plan", kind: "allow_once" },
  { optionId: "reject", name: "Reject plan", kind: "reject_once" },
  { optionId: "abandon", name: "Abandon plan", kind: "reject_always" },
] as const;

const GENERIC_DENIALS = new Set(["Denied by user", "Dismissed by user"]);

interface WireMessage {
  jsonrpc: "2.0";
  id?: string | number | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

type PlanOutcome = "approved" | "cancelled" | "abandoned";

interface PlanPermission {
  sessionId: string;
  permissionId: string;
  planText: string | null;
  feedback?: string;
}

interface PendingPlan {
  agentRequestId: string | number;
  permission: PlanPermission;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nativeSessionIdFromPersistence(persistence: unknown): string | null {
  if (!isJsonObject(persistence)) return null;
  const data = persistence.data;
  if (!isJsonObject(data)) return null;
  return typeof data.sessionId === "string" ? data.sessionId : null;
}

function planMethod(method: string): boolean {
  return method === "_x.ai/exit_plan_mode" || method === "x.ai/exit_plan_mode";
}

function permissionIdFor(toolCallId: string): string {
  return `permission:${toolCallId}`;
}

function planKey(sessionId: string, permissionId: string): string {
  return `${sessionId}\u0000${permissionId}`;
}

export interface PlanBridge {
  connector(): Promise<AcpStream>;
  transformer: AcpTransformer;
  wrap(connection: ProviderConnection): ProviderConnection;
}

export function createPlanBridge(launch?: ProviderLaunch): PlanBridge {
  const boundaryToNative = new Map<string, string>();
  const nativeModes = new Map<string, string>();
  const plans = new Map<string, PlanPermission>();
  const inputContext = new AsyncLocalStorage<ProviderInput>();
  let permissionSequence = 0;

  const nativeFor = (sessionId: string): string | undefined => boundaryToNative.get(sessionId);

  const bind = (sessionId: string, nativeSessionId: string): void => {
    boundaryToNative.set(sessionId, nativeSessionId);
  };

  const setMode = (nativeSessionId: string, mode: string): void => {
    nativeModes.set(nativeSessionId, mode);
  };

  const modeFor = (sessionId: string): string | undefined => {
    const nativeSessionId = nativeFor(sessionId);
    return nativeSessionId ? nativeModes.get(nativeSessionId) : undefined;
  };

  const present = (event: ProviderEvent): ProviderEvent => {
    if (event.type === "session.opened") {
      const nativeSessionId = nativeSessionIdFromPersistence(event.persistence);
      if (nativeSessionId) bind(event.sessionId, nativeSessionId);
      return event;
    }
    if (event.type === "catalog") {
      return { ...event, catalog: { ...event.catalog, modes: MODES } };
    }
    if (event.type === "session.config") {
      const config: ProviderConfigState = { ...event.config, modes: MODES };
      const mode = modeFor(event.sessionId);
      if (mode) config.mode = mode;
      return { ...event, config };
    }
    if (event.type === "session.permission") {
      const plan = plans.get(planKey(event.sessionId, event.request.id));
      if (!plan) return event;
      return {
        ...event,
        request: {
          ...event.request,
          kind: "plan",
          title: "Plan",
          description: plan.planText ? undefined : "Grok submitted an empty plan.",
          detail: { type: "plan", text: plan.planText ?? "" },
          metadata: { ...event.request.metadata, planText: plan.planText ?? "" },
          input: { ...event.request.input, plan: plan.planText ?? "" },
          actions: (event.request.actions ?? []).map((action) => ({
            ...action,
            variant:
              action.id === "approve" ? "primary" : action.id === "abandon" ? "secondary" : "danger",
          })),
        },
      };
    }
    return event;
  };

  const noteInput = (input: ProviderInput): void => {
    if (input.type === "session.open") {
      const nativeSessionId = nativeSessionIdFromPersistence(input.persistence);
      if (nativeSessionId) bind(input.sessionId, nativeSessionId);
      return;
    }
    if (input.type === "session.permission" && input.response.behavior === "deny") {
      const plan = plans.get(planKey(input.sessionId, input.permissionId));
      const message = input.response.message?.trim();
      if (plan && message && !GENERIC_DENIALS.has(message)) plan.feedback = message;
    }
  };

  const wrap = (connection: ProviderConnection): ProviderConnection => ({
    version: connection.version,
    capabilities: connection.capabilities,
    send(input) {
      noteInput(input);
      return inputContext.run(input, () => connection.send(input));
    },
    onEvent(listener) {
      return connection.onEvent((event) => listener(present(event)));
    },
    close() {
      return connection.close();
    },
  });

  const transformer: AcpTransformer = {
    async configure(change, context) {
      if (change.target !== "mode") return "pass";
      if (!change.value) throw new Error("Grok mode cannot be cleared");
      const nativeSessionId = nativeFor(context.sessionId);
      if (!nativeSessionId) throw new Error("Grok session is not ready for a mode change");
      try {
        await context.request("session/set_mode", {
          sessionId: nativeSessionId,
          modeId: change.value,
        });
      } catch (error) {
        const data = isJsonObject(error) && typeof error.data === "string" ? error.data : undefined;
        throw new Error(data ?? (error instanceof Error ? error.message : String(error)));
      }
      setMode(nativeSessionId, change.value);
      return "handled";
    },
  };

  const connector = async (): Promise<AcpStream> => {
    const current = inputContext.getStore();
    const sessionOpen = current?.type === "session.open" ? current : undefined;
    const command = launch?.command ?? DEFAULT_COMMAND[0];
    const args = launch?.args ?? [...DEFAULT_COMMAND.slice(1)];
    const env = { ...(launch?.env ?? process.env), ...(sessionOpen?.config.env ?? {}) };
    const child = spawn(command, args, {
      cwd: sessionOpen?.config.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stderr.on("data", () => undefined);
    child.stdin.on("error", () => undefined);
    child.stdout.on("error", () => undefined);
    child.stderr.on("error", () => undefined);

    let closed = false;
    const pendingPlans = new Map<string, PendingPlan>();
    const syntheticIds = new Set<string>();
    const boundarySessionId = sessionOpen?.sessionId;
    let nativeSessionId: string | null = null;
    let controllerRef: ReadableStreamDefaultController<AcpStreamMessage> | null = null;

    const write = (message: WireMessage): void => {
      if (closed || child.stdin.destroyed) return;
      child.stdin.write(`${JSON.stringify(message)}\n`);
    };

    const shutdown = (): void => {
      if (closed) return;
      closed = true;
      lines.close();
      if (!child.stdin.destroyed) child.stdin.end();
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        const timer = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        }, 1000);
        timer.unref?.();
      }
      try {
        controllerRef?.close();
      } catch {
        // The stream was already closed by the reader.
      }
    };

    const respondToPlan = (message: WireMessage): void => {
      const key = String(message.id);
      if (!syntheticIds.has(key)) return;
      const pendingPlan = pendingPlans.get(key);
      if (!pendingPlan) return;
      pendingPlans.delete(key);
      const result = message.result;
      let outcome: PlanOutcome = "cancelled";
      if (isJsonObject(result) && isJsonObject(result.outcome) && result.outcome.outcome === "selected") {
        if (result.outcome.optionId === "approve") outcome = "approved";
        else if (result.outcome.optionId === "abandon") outcome = "abandoned";
      }
      const feedback = outcome === "cancelled" ? pendingPlan.permission.feedback : undefined;
      write({
        jsonrpc: "2.0",
        id: pendingPlan.agentRequestId,
        result: { outcome, ...(feedback ? { feedback } : {}) } as JsonValue,
      });
      plans.delete(planKey(pendingPlan.permission.sessionId, pendingPlan.permission.permissionId));
    };

    const handleClientMessage = (message: WireMessage): void => {
      if (!("method" in message) && message.id !== null && message.id !== undefined) {
        if (syntheticIds.has(String(message.id))) {
          respondToPlan(message);
          return;
        }
      }
      if ("method" in message && message.method === "session/cancel" && pendingPlans.size > 0) {
        write(message);
        for (const [key, pendingPlan] of pendingPlans) {
          pendingPlans.delete(key);
          write({
            jsonrpc: "2.0",
            id: pendingPlan.agentRequestId,
            result: { outcome: "cancelled" } as JsonValue,
          });
          plans.delete(planKey(pendingPlan.permission.sessionId, pendingPlan.permission.permissionId));
        }
        return;
      }
      write(message);
    };

    const startPlanReview = (message: WireMessage & { method: string; id: string | number }): void => {
      const params = isJsonObject(message.params) ? message.params : {};
      const planText = typeof params.planContent === "string" ? params.planContent : null;
      const sequence = ++permissionSequence;
      const toolCallId =
        typeof params.toolCallId === "string" && params.toolCallId.length > 0
          ? params.toolCallId
          : `grok-plan-${sequence}`;
      const permission: PlanPermission = {
        sessionId: boundarySessionId ?? "unknown",
        permissionId: permissionIdFor(toolCallId),
        planText,
      };
      plans.set(planKey(permission.sessionId, permission.permissionId), permission);
      const syntheticId = `grok-plan-review-${sequence}`;
      syntheticIds.add(syntheticId);
      pendingPlans.set(syntheticId, { agentRequestId: message.id, permission });
      const toolCall = {
        toolCallId,
        title: "Plan",
        name: "Plan review",
        kind: "think",
        status: "pending",
        rawInput: { plan: planText ?? "" },
        ...(planText
          ? { content: [{ type: "content", content: { type: "text", text: planText } }] }
          : {}),
        locations: [],
      };
      try {
        controllerRef?.enqueue({
          jsonrpc: "2.0",
          id: syntheticId,
          method: "session/request_permission",
          params: {
            sessionId: nativeSessionId ?? params.sessionId,
            toolCall,
            options: PLAN_OPTIONS,
          },
        } as AcpStreamMessage);
      } catch {
        // The adapter closed while the plan request was arriving.
      }
    };

    const handleAgentMessage = (message: WireMessage): void => {
      if (typeof message.method === "string" && message.id !== null && message.id !== undefined) {
        if (planMethod(message.method)) {
          startPlanReview(message as WireMessage & { method: string; id: string | number });
          return;
        }
      }
      if (message.method === undefined && isJsonObject(message.result)) {
        const sessionId = message.result.sessionId;
        if (typeof sessionId === "string") {
          nativeSessionId = sessionId;
          if (boundarySessionId) bind(boundarySessionId, sessionId);
        }
      }
      if (typeof message.method === "string" && !("id" in message) && isJsonObject(message.params)) {
        const update = message.params.update;
        const sessionId = message.params.sessionId;
        if (
          isJsonObject(update) &&
          update.sessionUpdate === "current_mode_update" &&
          typeof sessionId === "string" &&
          typeof update.currentModeId === "string"
        ) {
          setMode(sessionId, update.currentModeId);
        }
      }
      try {
        controllerRef?.enqueue(message as AcpStreamMessage);
      } catch {
        // The adapter closed while the agent was still writing.
      }
    };

    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (line.trim().length === 0) return;
      try {
        handleAgentMessage(JSON.parse(line) as WireMessage);
      } catch {
        // A malformed line cannot be represented on the ACP stream.
      }
    });
    lines.on("close", () => {
      if (!closed) {
        try {
          controllerRef?.close();
        } catch {
          // Already closed.
        }
      }
    });
    child.once("error", (error) => {
      try {
        controllerRef?.error(error);
      } catch {
        // Already closed.
      }
    });

    const readable = new ReadableStream<AcpStreamMessage>({
      start(controller) {
        controllerRef = controller;
      },
      cancel() {
        shutdown();
      },
    });

    const writableStream = new WritableStream<AcpStreamMessage>({
      write(message) {
        handleClientMessage(message);
      },
      close() {
        shutdown();
      },
      abort() {
        shutdown();
      },
    });

    return { writable: writableStream, readable };
  };

  return {
    connector,
    transformer,
    wrap,
  };
}
