import { runAcpProvider } from "@getpaseo/plugin/server/acp";
import type { AcpTransformer } from "@getpaseo/plugin/server/acp";
import type { ProviderRegistration } from "@getpaseo/plugin/server/provider";
import { GrokRetryProjector } from "./retry.ts";

const COMMAND = ["grok", "agent", "stdio"] as const;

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

export function createGrokBuildProvider(): ProviderRegistration {
  const provider = runAcpProvider({
    id: "grok-build",
    label: "Grok Build",
    description: "The official Grok Build CLI through its native ACP stdio server",
    command: [...COMMAND],
    transformers: [createGrokRetryTransformer()],
  });
  return {
    ...provider,
    async connect(request) {
      try {
        return await provider.connect(request);
      } catch (error) {
        throw new Error(startupFailureMessage(error));
      }
    },
  };
}
