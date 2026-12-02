import { runAcpProvider } from "@getpaseo/plugin/server/acp";
import type { ProviderRegistration } from "@getpaseo/plugin/server/provider";

import {
  QuestionHub,
  createGrokQuestionConnector,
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
    catalogRefresh: "on_demand",
    getCatalogCacheKey: questionCatalogCacheKey,
    async connect(request) {
      const hub = new QuestionHub();
      const acp = runAcpProvider({
        id: ID,
        label: LABEL,
        description: DESCRIPTION,
        connector: createGrokQuestionConnector({ launch: request.launch, hub }),
      });
      try {
        return wrapQuestionConnection(await acp.connect(request), hub);
      } catch (error) {
        throw new Error(startupFailureMessage(error));
      }
    },
  };
}
