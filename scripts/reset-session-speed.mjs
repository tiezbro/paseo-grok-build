// Run against a quiescent session before retiring the plugin. The CLI supplies
// its own authenticated daemon client for the selected local instance.
import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const [home, id, paseo] = process.argv.slice(2);
if (
  !home ||
  !isAbsolute(home) ||
  !paseo ||
  !isAbsolute(paseo) ||
  !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id ?? "")
) {
  throw Error(
    "Expected the absolute daemon home, one Grok agent UUID, and the absolute Paseo CLI executable",
  );
}
const clientPath = resolve(
  dirname(await realpath(paseo)),
  "../dist/utils/client.js",
);
const { connectToDaemon } = await import(pathToFileURL(clientPath).href);
const client = await connectToDaemon({ target: { kind: "instance", home } });
try {
  const read = async () => (await client.fetchAgent({ agentId: id })).agent;
  const agent = await read();
  if (
    agent.id !== id ||
    agent.provider !== "grok-build" ||
    !["idle", "closed"].includes(agent.status) ||
    agent.pendingPermissions?.length
  ) {
    throw Error(
      "Reset requires the specified idle or closed Grok Build agent with no pending permissions",
    );
  }
  await client.setAgentOptions(id, { fast: null });
  const after = await read();
  if (after.options?.fast != null)
    throw Error("The host still reports a Fast override");
  console.log(`Cleared Fast for ${id}`);
} finally {
  await client.close();
}
