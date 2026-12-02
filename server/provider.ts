import { runAcpProvider } from "@getpaseo/plugin/server/acp";
import type { ProviderRegistration } from "@getpaseo/plugin/server/provider";

import {
  createQuestionBridge,
  questionCatalogCacheKey,
  wrapQuestionConnection,
} from "./questions.ts";

const COMMAND = ["grok", "agent", "stdio"] as const;
const ID = "grok-build";
const LABEL = "Grok Build";
const DESCRIPTION = "The official Grok Build CLI through its native ACP stdio server";

export function startupFailureMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createGrokBuildProvider(): ProviderRegistration {
  return {
    id: ID,
    label: LABEL,
    description: DESCRIPTION,
    command: COMMAND,
    launchWrap: true,
    catalogRefresh: "on_demand",
    getCatalogCacheKey: questionCatalogCacheKey,
    async connect(request) {
      const bridge = await createQuestionBridge(request.launch);
      try {
        const acp = runAcpProvider({
          id: ID,
          label: LABEL,
          description: DESCRIPTION,
          command: bridge.command,
        });
        const connection = await acp.connect({ ...request, launch: undefined });
        const wrapped = wrapQuestionConnection(connection, bridge.control);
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
