import { createHash } from "node:crypto";

import { runAcpProvider } from "@getpaseo/plugin/server/acp";
import type { AcpTransformer } from "@getpaseo/plugin/server/acp";
import type { ProviderRegistration } from "@getpaseo/plugin/server/provider";

import { createAcpLaunchBridge } from "./acp-launch-bridge.ts";
import { createSessionSpeedTransformer } from "./session-speed.ts";
import { createConfigErrorTransformer } from "./config-errors.ts";
import { createGrokBuildInstallation } from "./installation.ts";
import { attachMcpBridge, MCP_METHODS } from "./mcp.ts";
import { attachPlanBridge, PLAN_METHODS } from "./plan-bridge.ts";
import { QUESTION_METHODS, wrapQuestionConnection } from "./questions.ts";
import { attachRewindEvents, createRewindTransformer } from "./rewind.ts";
import { GrokRetryProjector } from "./retry.ts";
import { attachUsageEvents, createUsageTransformer, GrokUsageTracker } from "./usage.ts";
import { createToolDetailTransformer } from "./tool-detail.ts";

const COMMAND = ["grok", "agent", "stdio"] as const;

const BRIDGE_METHODS = [...PLAN_METHODS, ...QUESTION_METHODS, ...MCP_METHODS];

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
  return {
    ...providerOptions,
    icon: "server/grok.svg",
    command: COMMAND,
    launchWrap: true,
    catalogRefresh: "on_demand",
    async getCatalogCacheKey(options) {
      const launch = options.launch;
      const env = launch?.env ? Object.entries(launch.env).sort() : null;
      return createHash("sha256")
        .update(
          JSON.stringify([
            "grok-build/launch-bridge/1",
            launch?.command ?? null,
            launch?.args ?? null,
            env,
          ]),
        )
        .digest("hex");
    },
    // Paseo's standard Provider settings read the version, check for updates and run the CLI's own
    // updater through this contract.
    installation: createGrokBuildInstallation(),
    async connect(request) {
      const tracker = new GrokUsageTracker({
        command: request.launch?.command ?? COMMAND[0],
        env: { ...process.env, ...(request.launch?.env ?? {}) },
      });
      const bridge = await createAcpLaunchBridge({
        launch: request.launch,
        methods: BRIDGE_METHODS,
      });
      const plan = attachPlanBridge(bridge);
      const mcp = attachMcpBridge(bridge);
      try {
        const acp = runAcpProvider({
          ...providerOptions,
          command: bridge.command,
          transformers: [
            createGrokRetryTransformer(),
            createRulesTransformer(),
            createUsageTransformer(tracker),
            createRewindTransformer(),
            plan.transformer,
            mcp.transformer,
            createToolDetailTransformer(),
            createSessionSpeedTransformer(),
            createConfigErrorTransformer(),
          ],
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
        const withUsage = attachUsageEvents(connection, tracker);
        const withRewind = attachRewindEvents(withUsage);
        const withQuestions = wrapQuestionConnection(withRewind, bridge);
        const withMcp = mcp.wrap(withQuestions);
        const wrapped = plan.wrap(withMcp);
        return {
          ...wrapped,
          send(input) {
            // ACP in SDK 0.18.1 reads changes.settings. For a plugin publishing
            // controls the host sends live edits in providerOptions alone.
            if (
              input.type === "session.configure" &&
              input.changes.providerOptions &&
              !input.changes.settings
            ) {
              return wrapped.send({
                ...input,
                changes: { ...input.changes, settings: input.changes.providerOptions },
              });
            }
            return wrapped.send(input);
          },
          async close() {
            try {
              await wrapped.close();
            } finally {
              plan.close();
              mcp.close();
              await bridge.close();
            }
          },
        };
      } catch (error) {
        plan.close();
        mcp.close();
        await bridge.close().catch(() => undefined);
        throw new Error(startupFailureMessage(error));
      }
    },
  };
}
