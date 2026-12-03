import type { AcpTransformer } from "@getpaseo/plugin/server/acp";
import { SESSION_SPEED_DESCRIPTION } from "./acp-proxy-source.ts";

/** ACP booleans have no null value. An operator clearing the override for
 * rollback needs both the native selection and Paseo's saved key removed. */
export function createSessionSpeedTransformer(): AcpTransformer {
  const ours = new Set<string>();
  const retiring = new Set<string>();
  return {
    config(state, { sessionId }) {
      const fast = state.settings?.find(
        (s) =>
          s.id === "fast" &&
          s.type === "toggle" &&
          s.description === SESSION_SPEED_DESCRIPTION,
      );
      if (!fast) {
        ours.delete(sessionId);
        retiring.delete(sessionId);
        return state;
      }
      ours.add(sessionId);
      if (!retiring.has(sessionId) || fast.value !== false) return state;
      return { ...state, settings: state.settings?.filter((s) => s !== fast) };
    },
    async configure(change, context) {
      if (
        change.target !== "setting" ||
        change.id !== "fast" ||
        !ours.has(context.sessionId)
      )
        return "pass";
      if (change.value !== null) {
        retiring.delete(context.sessionId);
        return "pass";
      }
      await context.apply({ ...change, value: false });
      retiring.add(context.sessionId);
      return "handled";
    },
  };
}
