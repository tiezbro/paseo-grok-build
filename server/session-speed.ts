import type { AcpTransformer } from "@getpaseo/plugin/server/acp";
import { SESSION_SPEED_DESCRIPTION } from "./acp-proxy-source.ts";

/** ACP booleans have no null value. An operator clearing the override for
 * rollback needs both the native selection and Paseo's saved key removed. */
export function createSessionSpeedTransformer(): AcpTransformer {
  const ours = new Set<string>();
  const retiring = new Set<string>();
  return {
    config(state, { sessionId }) {
      const settings = state.settings ?? [];
      const fast = settings.find(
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
      if (retiring.has(sessionId) && fast.value === false) {
        return { ...state, settings: settings.filter((s) => s !== fast) };
      }
      // Paseo reads the entire option snapshot from controls/providerOptions once
      // either is present. Include sibling ACP settings so they remain usable.
      return {
        ...state,
        controls: settings.map((setting) => {
          const base = {
            key: setting.id,
            label: setting.label,
            ...(setting.description && { description: setting.description }),
          };
          return setting.type === "select"
            ? { ...base, type: "select", choices: setting.options }
            : { ...base, type: "toggle", ...(setting === fast && { icon: "zap" }) };
        }),
        providerOptions: Object.fromEntries(settings.map((s) => [s.id, s.value])),
      };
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
