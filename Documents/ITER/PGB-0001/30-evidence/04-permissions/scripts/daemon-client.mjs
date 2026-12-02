import { connectToDaemon } from "/home/tiezbro/.local/lib/node_modules/@getpaseo/cli/dist/utils/client.js";

const [, , command, home, ...rest] = process.argv;
const client = await connectToDaemon({ target: { kind: "instance", home } });
try {
  if (command === "pending") {
    const agents = await client.fetchAgents({ statuses: ["running", "idle", "initializing"] });
    const result = [];
    for (const entry of agents.agents ?? agents.entries ?? []) {
      const id = entry.id ?? entry.agentId ?? entry.agent?.id;
      if (!id) continue;
      const fetched = await client.fetchAgent({ agentId: id });
      const agent = fetched?.agent ?? fetched;
      if (!agent) continue;
      if ((agent.pendingPermissions ?? []).length > 0) {
        result.push({ agentId: id, status: agent.status, mode: agent.currentModeId ?? agent.mode ?? null, pendingPermissions: agent.pendingPermissions });
      }
    }
    console.log(JSON.stringify(result, null, 1));
  } else if (command === "agent") {
    const fetched = await client.fetchAgent({ agentId: rest[0] });
    const agent = fetched?.agent ?? fetched;
    console.log(JSON.stringify({ mode: agent.currentModeId ?? agent.mode ?? null, status: agent.status, pendingPermissions: agent.pendingPermissions ?? [], runtimeInfo: agent.runtimeInfo ?? null }, null, 1));
  } else if (command === "watch-tools") {
    const [stopFile, logFile] = rest;
    const fs = await import("node:fs");
    for (;;) {
      if (fs.existsSync(stopFile)) break;
      const payload = await client.fetchAgents({});
      for (const entry of payload.entries ?? []) {
        const id = entry.id ?? entry.agentId ?? entry.agent?.id;
        if (!id) continue;
        const fetched = await client.fetchAgent({ agentId: id });
        const agent = fetched?.agent ?? fetched;
        for (const request of agent?.pendingPermissions ?? []) {
          if (request.kind !== "tool") continue;
          const allow = (request.actions ?? []).find((action) => action.behavior === "allow");
          await client.respondToPermissionAndWait(id, request.id, { behavior: "allow", ...(allow ? { selectedActionId: allow.id } : {}) }, 15000);
          fs.appendFileSync(logFile, JSON.stringify({ agentId: id, requestId: request.id, action: allow?.id ?? null }) + "\n");
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  } else if (command === "respond") {
    const [agentId, requestId, response] = rest;
    const resolved = await client.respondToPermissionAndWait(agentId, requestId, JSON.parse(response), 15000);
    console.log(JSON.stringify(resolved, null, 1));
  }
} finally {
  await client.close();
}
