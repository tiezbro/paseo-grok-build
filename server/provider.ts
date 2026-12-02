import { runAcpProvider } from "@getpaseo/plugin/server/acp";
import type { AcpTransformer } from "@getpaseo/plugin/server/acp";
import type { ProviderRegistration } from "@getpaseo/plugin/server/provider";
import { GrokRetryProjector } from "./retry.ts";

import { attachUsageEvents, createUsageTransformer, GrokUsageTracker } from "./usage.ts";

const COMMAND = ["grok", "agent", "stdio"] as const;

const providerOptions = {
  id: "grok-build",
  label: "Grok Build",
  description: "The official Grok Build CLI through its native ACP stdio server",
} as const;

export function startupFailureMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createGrokRetryTransformer(
  projector = new GrokRetryProjector(),
): AcpTransformer {
  return {
    notification({ method, params }, context) {
      return projector.handle(context.sessionId, method, params);
    },
  };
}

export function createRulesTransformer(): AcpTransformer {
  return {
    sessionOpen({ persistence, systemPrompt }) {
      if (persistence) return {};
      const rules = systemPrompt?.trim();
      return rules ? { metadata: { rules } } : {};
    },
  };
}

export function createGrokBuildProvider(): ProviderRegistration {
  const base = runAcpProvider({
    ...providerOptions,
    command: [...COMMAND],
  });
  return {
    ...base,
    async connect(request) {
      const tracker = new GrokUsageTracker({
        command: request.launch?.command ?? COMMAND[0],
        env: { ...process.env, ...(request.launch?.env ?? {}) },
      });
      const provider = runAcpProvider({
        ...providerOptions,
        command: [...COMMAND],
        transformers: [
          createGrokRetryTransformer(),
          createRulesTransformer(),
          createUsageTransformer(tracker),
        ],
      });
      try {
        const connection = await provider.connect(request);
        return attachUsageEvents(connection, tracker);
      } catch (error) {
        throw new Error(startupFailureMessage(error));
      }
    },
  };
}
