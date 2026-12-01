import { runAcpProvider } from "@getpaseo/plugin/server/acp";
import type { ProviderRegistration } from "@getpaseo/plugin/server/provider";

export function createGrokBuildProvider(): ProviderRegistration {
  return runAcpProvider({
    id: "grok-build",
    label: "Grok Build",
    description: "The official Grok Build CLI through its native ACP stdio server",
    command: ["grok", "agent", "stdio"],
  });
}
