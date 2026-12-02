import { createHash } from "node:crypto";

import { runAcpProvider } from "@getpaseo/plugin/server/acp";
import type { ProviderRegistration } from "@getpaseo/plugin/server/provider";

import { createPlanBridge } from "./plan-bridge.ts";

const COMMAND = ["grok", "agent", "stdio"] as const;

const DESCRIPTION = "The official Grok Build CLI through its native ACP stdio server";

export function startupFailureMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createGrokBuildProvider(): ProviderRegistration {
  return {
    id: "grok-build",
    label: "Grok Build",
    description: DESCRIPTION,
    command: [...COMMAND],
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
      const bridge = createPlanBridge(request.launch);
      const provider = runAcpProvider({
        id: "grok-build",
        label: "Grok Build",
        description: DESCRIPTION,
        connector: () => bridge.connector(),
        transformers: [bridge.transformer],
      });
      try {
        return bridge.wrap(await provider.connect(request));
      } catch (error) {
        throw new Error(startupFailureMessage(error));
      }
    },
  };
}
