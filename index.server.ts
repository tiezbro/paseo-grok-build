import type { PluginServerContext } from "@getpaseo/plugin/server";

import { createGrokBuildProvider } from "./server/provider.ts";
import { createNativeFork } from "./server/native-fork.ts";
import { nativeForkRpc } from "./shared/native-fork.ts";

export default function contribute(server: PluginServerContext) {
  server.registerProvider(createGrokBuildProvider());
  server.handle(nativeForkRpc, createNativeFork);
  return () => {};
}
