import type { PluginClientContext } from "@getpaseo/plugin/client";

import { nativeForkRpc } from "./shared/native-fork.ts";

export default function contribute(client: PluginClientContext) {
  const removeSlashCommand = client.addSlashCommand({
    name: "grok-fork",
    description: "Create a new Grok session that inherits this session's native history and rewind points",
    argumentHint: "",
    context: "agent",
    async onSubmit(context) {
      await context.rpc(nativeForkRpc, { agentId: context.agent.id });
    },
  });
  return () => removeSlashCommand();
}
