import { runAcpProvider } from "@getpaseo/plugin/server/acp";
import type { AcpTransformer } from "@getpaseo/plugin/server/acp";
import type { ProviderRegistration } from "@getpaseo/plugin/server/provider";

import { createAcpLaunchBridge } from "./acp-launch-bridge.ts";
import { QUESTION_METHODS, questionCatalogCacheKey, wrapQuestionConnection } from "./questions.ts";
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

export function createGrokBuildProvider(): ProviderRegistration {
  return {
    ...providerOptions,
    command: COMMAND,
    launchWrap: true,
    catalogRefresh: "on_demand",
    getCatalogCacheKey: questionCatalogCacheKey,
    async connect(request) {
      const tracker = new GrokUsageTracker({
        command: request.launch?.command ?? COMMAND[0],
        env: { ...process.env, ...(request.launch?.env ?? {}) },
      });
      const bridge = await createAcpLaunchBridge({
        launch: request.launch,
        methods: QUESTION_METHODS,
      });
      try {
        const acp = runAcpProvider({
          ...providerOptions,
          command: bridge.command,
          transformers: [createUsageTransformer(tracker), createGrokRetryTransformer()],
        });
        const launchEnv =
          request.launch?.env ??
          (Object.fromEntries(
            Object.entries(process.env).filter(([, value]) => typeof value === "string"),
          ) as Record<string, string>);
        const connection = await acp.connect({
          ...request,
          launch: bridge.providerLaunch(launchEnv),
        });
        const wrapped = wrapQuestionConnection(
          attachUsageEvents(connection, tracker),
          bridge,
        );
        return {
          ...wrapped,
          async close() {
            try {
              await wrapped.close();
            } finally {
              await bridge.close();
            }
          },
        };
      } catch (error) {
        await bridge.close().catch(() => undefined);
        throw new Error(startupFailureMessage(error));
      }
    },
  };
}
