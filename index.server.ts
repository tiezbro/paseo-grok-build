import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createGrokBuildProvider } from "./server/provider.js";

export default function contribute(server: PluginServerContext) {
  server.registerProvider(createGrokBuildProvider());
  return () => {};
}
