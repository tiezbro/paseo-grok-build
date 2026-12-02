import { runAcpProvider } from "@getpaseo/plugin/server/acp";
import type { ProviderRegistration } from "@getpaseo/plugin/server/provider";

import { createConfigErrorTransformer } from "./config-errors.ts";
import { attachUsageEvents, createUsageTransformer, GrokUsageTracker } from "./usage.ts";

const COMMAND = ["grok", "agent", "stdio"] as const;

const providerOptions = {
  id: "grok-build",
  label: "Grok Build",
  description: "The official Grok Build CLI through its native ACP stdio server",
  // Grok reports reasoning_effort options for the selected model only.
  acpOptions: { perModelThinkingOptions: true },
} as const;

export function startupFailureMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
        transformers: [createUsageTransformer(tracker), createConfigErrorTransformer()],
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
