import { createHash } from "node:crypto";

import { runAcpProvider } from "@getpaseo/plugin/server/acp";
import type { ProviderRegistration } from "@getpaseo/plugin/server/provider";

import { createAcpLaunchBridge } from "./acp-launch-bridge.ts";
import { attachPlanBridge, PLAN_METHODS } from "./plan-bridge.ts";

const COMMAND = ["grok", "agent", "stdio"] as const;

const providerOptions = {
  id: "grok-build",
  label: "Grok Build",
  description: "The official Grok Build CLI through its native ACP stdio server",
} as const;

export function startupFailureMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createGrokBuildProvider(): ProviderRegistration {
  return {
    ...providerOptions,
    command: COMMAND,
    launchWrap: true,
    catalogRefresh: "on_demand",
    async getCatalogCacheKey(options) {
      const launch = options.launch;
      const env = launch?.env ? Object.entries(launch.env).sort() : null;
      return createHash("sha256")
        .update(
          JSON.stringify(["grok-build/plan-review/1", launch?.command ?? null, launch?.args ?? null, env]),
        )
        .digest("hex");
    },
    async connect(request) {
      const bridge = await createAcpLaunchBridge({
        launch: request.launch,
        methods: PLAN_METHODS,
      });
      const plan = attachPlanBridge(bridge);
      try {
        const acp = runAcpProvider({
          ...providerOptions,
          command: bridge.command,
          transformers: [plan.transformer],
        });
        const connection = await acp.connect({ ...request, launch: undefined });
        const wrapped = plan.wrap(connection);
        return {
          ...wrapped,
          async close() {
            try {
              await wrapped.close();
            } finally {
              plan.close();
              await bridge.close();
            }
          },
        };
      } catch (error) {
        plan.close();
        await bridge.close().catch(() => undefined);
        throw new Error(startupFailureMessage(error));
      }
    },
  };
}
