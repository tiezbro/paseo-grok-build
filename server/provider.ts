import { createHash } from "node:crypto";

import { runAcpProvider } from "@getpaseo/plugin/server/acp";
import type {
  ProviderCatalogOptions,
  ProviderRegistration,
} from "@getpaseo/plugin/server/provider";

import { createPermissionsBridge } from "./permissions.ts";
import { attachUsageEvents, createUsageTransformer, GrokUsageTracker } from "./usage.ts";

const COMMAND = ["grok", "agent", "stdio"] as const;

const CATALOG_VERSION = "grok-build/permissions/1";

const providerOptions = {
  id: "grok-build",
  label: "Grok Build",
  description: "The official Grok Build CLI through its native ACP stdio server",
} as const;

async function catalogCacheKey(options: ProviderCatalogOptions): Promise<string> {
  const launch = options.launch;
  const env = launch?.env ? Object.entries(launch.env).sort() : null;
  return createHash("sha256")
    .update(JSON.stringify([CATALOG_VERSION, launch?.command ?? null, launch?.args ?? null, env]))
    .digest("hex");
}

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
    getCatalogCacheKey: catalogCacheKey,
    async connect(request) {
      const tracker = new GrokUsageTracker({
        command: request.launch?.command ?? COMMAND[0],
        env: { ...process.env, ...(request.launch?.env ?? {}) },
      });
      const permissions = createPermissionsBridge();
      const provider = runAcpProvider({
        ...providerOptions,
        command: [...COMMAND],
        transformers: [permissions.transformer, createUsageTransformer(tracker)],
      });
      try {
        const connection = await provider.connect(request);
        return permissions.wrap(attachUsageEvents(connection, tracker));
      } catch (error) {
        throw new Error(startupFailureMessage(error));
      }
    },
  };
}
