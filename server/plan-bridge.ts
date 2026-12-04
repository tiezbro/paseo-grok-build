import type { AcpStreamMessage, AcpTransformer } from "@getpaseo/plugin/server/acp";
import type {
  ProviderConfigState,
  ProviderConnection,
  ProviderEvent,
  ProviderInput,
  ProviderMode,
} from "@getpaseo/plugin/server/provider";
import type { JsonValue } from "@getpaseo/protocol/agent-types";

import {
  CURRENT_SESSION_ID,
  type AcpLaunchBridge,
  type VendorNotification,
  type VendorRequest,
} from "./acp-launch-bridge.ts";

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

export const PLAN_METHODS = ["_x.ai/exit_plan_mode", "x.ai/exit_plan_mode"] as const;

type PlanOutcome = "approved" | "cancelled" | "abandoned";

interface PlanPermission {
  vendorId: string;
  permissionId: string;
  nativeSessionId: string | undefined;
  planText: string | null;
  feedback?: string;
}

export interface PlanBridge {
  transformer: AcpTransformer;
  wrap(connection: ProviderConnection): ProviderConnection;
  close(): void;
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

function outcomeFor(response: {
  behavior: "allow" | "deny";
  selectedActionId?: string;
}): PlanOutcome {
  if (response.selectedActionId === "abandon") return "abandoned";
  if (response.selectedActionId === "reject" || response.behavior === "deny") return "cancelled";
  return "approved";
}

function feedbackFor(response: {
  behavior: "allow" | "deny";
  message?: string;
}): string | undefined {
  const message = response.message?.trim();
  return message && !GENERIC_DENIALS.has(message) ? message : undefined;
}

export function attachPlanBridge(bridge: AcpLaunchBridge): PlanBridge {
  const plans = new Map<string, PlanPermission>();
  const planByVendor = new Map<string, PlanPermission>();
  const modeByNative = new Map<string, string>();
  const modeBeforeBinding = new Map<string, string>();
  const nativeByBoundary = new Map<string, string>();
  const boundaryByNative = new Map<string, string>();
  const lastConfigs = new Map<string, ProviderConfigState>();
  const listeners = new Set<(event: ProviderEvent) => void>();
  let closed = false;

  const emit = (event: ProviderEvent): void => {
    for (const listener of listeners) listener(event);
  };

  const bind = (boundarySessionId: string, nativeSessionId: string): void => {
    nativeByBoundary.set(boundarySessionId, nativeSessionId);
    boundaryByNative.set(nativeSessionId, boundarySessionId);
    const confirmedMode = modeBeforeBinding.get(boundarySessionId);
    if (confirmedMode && !modeByNative.has(nativeSessionId)) {
      modeByNative.set(nativeSessionId, confirmedMode);
    }
    modeBeforeBinding.delete(boundarySessionId);
  };

  const modeFor = (boundarySessionId: string): string | undefined => {
    const nativeSessionId = nativeByBoundary.get(boundarySessionId);
    return nativeSessionId ? modeByNative.get(nativeSessionId) : undefined;
  };

  const present = (event: ProviderEvent): ProviderEvent => {
    if (event.type === "session.opened") {
      const nativeSessionId = nativeSessionIdFromPersistence(event.persistence);
      if (nativeSessionId) bind(event.sessionId, nativeSessionId);
      return event;
    }
    if (event.type === "session.closed") {
      const nativeSessionId = nativeByBoundary.get(event.sessionId);
      if (nativeSessionId) {
        boundaryByNative.delete(nativeSessionId);
        modeByNative.delete(nativeSessionId);
      }
      modeBeforeBinding.delete(event.sessionId);
      nativeByBoundary.delete(event.sessionId);
      lastConfigs.delete(event.sessionId);
      return event;
    }
    if (event.type === "catalog") {
      return { ...event, catalog: { ...event.catalog, modes: MODES } };
    }
    if (event.type === "session.config") {
      const config: ProviderConfigState = { ...event.config, modes: MODES };
      const mode = modeFor(event.sessionId);
      if (mode) config.mode = mode;
      lastConfigs.set(event.sessionId, config);
      return { ...event, config };
    }
    if (event.type === "session.permission") {
      const plan = plans.get(event.request.id);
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
    }
  };

  const answerPlan = (
    plan: PlanPermission,
    response: { behavior: "allow" | "deny"; selectedActionId?: string; message?: string },
  ): void => {
    const outcome = outcomeFor(response);
    const feedback = outcome === "cancelled" ? feedbackFor(response) : undefined;
    bridge.answer(plan.vendorId, {
      result: { outcome, ...(feedback ? { feedback } : {}) },
    });
    planByVendor.delete(plan.vendorId);
    plans.delete(plan.permissionId);
  };

  bridge.onVendorRequest((request: VendorRequest) => {
    if (!planMethod(request.method)) return;
    const planText =
      typeof request.params.planContent === "string" ? request.params.planContent : null;
    const nativeSessionId =
      request.nativeSessionId ??
      (typeof request.params.sessionId === "string" ? request.params.sessionId : undefined);
    const toolCallId = `grok-plan-${request.vendorId}`;
    const permission: PlanPermission = {
      vendorId: request.vendorId,
      permissionId: permissionIdFor(toolCallId),
      nativeSessionId,
      planText,
    };
    plans.set(permission.permissionId, permission);
    planByVendor.set(permission.vendorId, permission);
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
    const synthetic: AcpStreamMessage = {
      jsonrpc: "2.0",
      id: `grok-plan-request-${request.vendorId}`,
      method: "session/request_permission",
      params: {
        sessionId: nativeSessionId ?? "unknown",
        toolCall,
        options: PLAN_OPTIONS,
      },
    };
    if (!bridge.show(request.vendorId, synthetic)) {
      bridge.expire(request.vendorId, "Plan review could not be shown.");
      planByVendor.delete(permission.vendorId);
      plans.delete(permission.permissionId);
    }
  });

  bridge.onNotification((notification: VendorNotification) => {
    if (notification.method !== "session/update") return;
    const update = notification.params.update;
    const sessionId = notification.params.sessionId;
    if (
      isJsonObject(update) &&
      update.sessionUpdate === "current_mode_update" &&
      typeof update.currentModeId === "string"
    ) {
      const nativeSessionId =
        notification.nativeSessionId ??
        (typeof sessionId === "string" ? sessionId : undefined);
      if (!nativeSessionId) return;
      modeByNative.set(nativeSessionId, update.currentModeId);
      const boundarySessionId = boundaryByNative.get(nativeSessionId);
      const cached = boundarySessionId ? lastConfigs.get(boundarySessionId) : undefined;
      if (boundarySessionId && cached && cached.mode !== update.currentModeId) {
        const config: ProviderConfigState = {
          ...cached,
          modes: MODES,
          mode: update.currentModeId,
        };
        lastConfigs.set(boundarySessionId, config);
        emit({ type: "session.config", sessionId: boundarySessionId, config });
      }
    }
  });

  bridge.onResponse((vendorId, message) => {
    const plan = planByVendor.get(vendorId);
    if (!plan) return;
    const result = (message as { result?: unknown }).result;
    let outcome: PlanOutcome = "cancelled";
    if (isJsonObject(result) && isJsonObject(result.outcome) && result.outcome.outcome === "selected") {
      if (result.outcome.optionId === "approve") outcome = "approved";
      else if (result.outcome.optionId === "abandon") outcome = "abandoned";
    }
    bridge.answer(vendorId, { result: { outcome } });
    planByVendor.delete(vendorId);
    plans.delete(plan.permissionId);
  });

  bridge.onProxyClosed((vendorId: string) => {
    const plan = planByVendor.get(vendorId);
    if (!plan) return;
    planByVendor.delete(vendorId);
    plans.delete(plan.permissionId);
    const boundarySessionId = plan.nativeSessionId
      ? boundaryByNative.get(plan.nativeSessionId)
      : undefined;
    if (!boundarySessionId) return;
    emit({
      type: "session.permission_resolved",
      sessionId: boundarySessionId,
      permissionId: plan.permissionId,
    });
    emit({
      type: "session.notice",
      sessionId: boundarySessionId,
      notice: {
        id: `grok-plan-notice-${plan.vendorId}`,
        severity: "warning",
        title: "Grok plan review not delivered",
        description: "The Grok transport disconnected before the plan was answered.",
      },
    });
  });

  const transformer: AcpTransformer = {
    async configure(change, context) {
      if (change.target !== "mode") return "pass";
      if (!change.value) throw new Error("Grok mode cannot be cleared");
      try {
        await context.request("session/set_mode", {
          sessionId: CURRENT_SESSION_ID,
          modeId: change.value,
        } as JsonValue);
      } catch (error) {
        const data = isJsonObject(error) && typeof error.data === "string" ? error.data : undefined;
        throw new Error(data ?? (error instanceof Error ? error.message : String(error)));
      }
      // Grok can acknowledge an unchanged mode without sending current_mode_update.
      // Initial configuration runs before session.opened binds the native ID.
      const nativeId = nativeByBoundary.get(context.sessionId);
      if (nativeId) modeByNative.set(nativeId, change.value);
      else modeBeforeBinding.set(context.sessionId, change.value);
      return "handled";
    },
  };

  const wrap = (connection: ProviderConnection): ProviderConnection => {
    const unsubscribe = connection.onEvent((event) => {
      if (!closed) emit(present(event));
    });
    return {
      version: connection.version,
      capabilities: connection.capabilities,
      send(input) {
        noteInput(input);
        if (input.type === "session.permission") {
          const plan = plans.get(input.permissionId);
          if (plan) {
            answerPlan(plan, input.response);
            return connection.send(input);
          }
        }
        return connection.send(input);
      },
      onEvent(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      close() {
        closed = true;
        unsubscribe();
        listeners.clear();
        plans.clear();
        planByVendor.clear();
        modeBeforeBinding.clear();
        lastConfigs.clear();
        return connection.close();
      },
    };
  };

  return {
    transformer,
    wrap,
    close() {
      closed = true;
      listeners.clear();
      plans.clear();
      planByVendor.clear();
      lastConfigs.clear();
    },
  };
}
