import type { AcpTransformer } from "@getpaseo/plugin/server/acp";
import type {
  ProviderConfigState,
  ProviderConnection,
  ProviderEvent,
  ProviderMode,
  ProviderPersistence,
} from "@getpaseo/plugin/server/provider";
import type { JsonValue } from "@getpaseo/protocol/agent-types";

export const NATIVE_MODES: readonly ProviderMode[] = [
  { id: "plan", label: "Plan", description: "Research and propose a plan before changing files" },
  { id: "ask", label: "Ask", description: "Answer questions without changing files" },
  { id: "default", label: "Agent", description: "Use the session's tools to make changes" },
];

export const FULL_ACCESS_MODE: ProviderMode = {
  id: "full-access",
  label: "Full access",
  description: "Approve tool requests without asking.",
  icon: "ShieldOff",
  colorTier: "dangerous",
  isUnattended: true,
};

const MODES: readonly ProviderMode[] = [...NATIVE_MODES, FULL_ACCESS_MODE];
const FULL_ACCESS = FULL_ACCESS_MODE.id;
const FULL_ACCESS_NATIVE_MODE = "default";

type PermissionRequest = Extract<ProviderEvent, { type: "session.permission" }>["request"];
type PermissionAction = NonNullable<PermissionRequest["actions"]>[number];

export interface PermissionsBridge {
  transformer: AcpTransformer;
  wrap(connection: ProviderConnection): ProviderConnection;
}

interface SessionState {
  nativeSessionId?: string;
  selectedMode?: string;
  fullAccess: boolean;
  pendingNativeMode?: string;
  applyMode?: (modeId: string) => Promise<JsonValue>;
  autoApproved: Set<string>;
}

function allowOnceAction(request: PermissionRequest): PermissionAction | undefined {
  const actions = request.actions ?? [];
  return actions.find((action) => action.behavior === "allow" && action.id === "allow-once")
    ?? actions.find((action) => action.behavior === "allow");
}

function nativeSessionIdFromPersistence(persistence: unknown): string | undefined {
  if (typeof persistence !== "object" || persistence === null) return undefined;
  const data = (persistence as { data?: unknown }).data;
  if (typeof data !== "object" || data === null || Array.isArray(data)) return undefined;
  return typeof (data as Record<string, unknown>).sessionId === "string"
    ? (data as Record<string, string>).sessionId
    : undefined;
}

export function createPermissionsBridge(): PermissionsBridge {
  const sessions = new Map<string, SessionState>();

  const stateFor = (sessionId: string): SessionState => {
    let state = sessions.get(sessionId);
    if (!state) {
      state = { fullAccess: false, autoApproved: new Set() };
      sessions.set(sessionId, state);
    }
    return state;
  };

  const requestMode = async (state: SessionState, modeId: string): Promise<void> => {
    if (!state.applyMode || !state.nativeSessionId) return;
    await state.applyMode(modeId);
  };

  const transformer: AcpTransformer = {
    discover(catalog) {
      return { ...catalog, modes: MODES };
    },
    config(config: ProviderConfigState, context) {
      const state = sessions.get(context.sessionId);
      return {
        ...config,
        modes: MODES,
        ...(state?.selectedMode ? { mode: state.selectedMode } : {}),
      };
    },
    async configure(change, context) {
      if (change.target !== "mode") return "pass";
      if (!change.value) throw new Error("Grok mode cannot be cleared");
      const state = stateFor(context.sessionId);
      state.applyMode = (modeId) =>
        context.request("session/set_mode", { sessionId: state.nativeSessionId ?? "", modeId });
      state.selectedMode = change.value;
      state.fullAccess = change.value === FULL_ACCESS;
      const nativeMode = state.fullAccess ? FULL_ACCESS_NATIVE_MODE : change.value;
      if (state.nativeSessionId) await requestMode(state, nativeMode);
      else state.pendingNativeMode = nativeMode;
      return "handled";
    },
  };

  const wrap = (connection: ProviderConnection): ProviderConnection => {
    const forward = (event: ProviderEvent, listeners: Set<(event: ProviderEvent) => void>): void => {
      for (const listener of listeners) listener(event);
    };
    const present = (event: ProviderEvent, listeners: Set<(event: ProviderEvent) => void>): void => {
      if (event.type === "session.opened") {
        const state = stateFor(event.sessionId);
        state.nativeSessionId = nativeSessionIdFromPersistence(event.persistence) ?? state.nativeSessionId;
        if (state.pendingNativeMode && state.nativeSessionId) {
          const mode = state.pendingNativeMode;
          state.pendingNativeMode = undefined;
          void requestMode(state, mode).catch(() => undefined);
        }
        forward(event, listeners);
        return;
      }
      if (event.type === "session.permission_resolved") {
        const state = sessions.get(event.sessionId);
        if (state?.autoApproved.delete(event.permissionId)) return;
        forward(event, listeners);
        return;
      }
      if (event.type !== "session.permission" || event.request.kind !== "tool") {
        forward(event, listeners);
        return;
      }
      const state = sessions.get(event.sessionId);
      if (!state?.fullAccess) {
        forward(event, listeners);
        return;
      }
      const option = allowOnceAction(event.request);
      if (!option) {
        forward(event, listeners);
        return;
      }
      state.autoApproved.add(event.request.id);
      void connection
        .send({
          type: "session.permission",
          sessionId: event.sessionId,
          permissionId: event.request.id,
          response: { behavior: "allow", selectedActionId: option.id },
        })
        .catch(() => {
          state.autoApproved.delete(event.request.id);
          forward(event, listeners);
        });
    };
    const listeners = new Set<(event: ProviderEvent) => void>();
    const unsubscribe = connection.onEvent((event) => present(event, listeners));
    return {
      version: connection.version,
      capabilities: connection.capabilities,
      send: (input) => connection.send(input),
      onEvent(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      async close() {
        unsubscribe();
        listeners.clear();
        sessions.clear();
        await connection.close();
      },
    };
  };

  return { transformer, wrap };
}
