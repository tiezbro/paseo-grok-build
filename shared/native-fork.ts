import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const nativeForkRpc = defineRpc({
  name: "grok-build.native-fork",
  input: z.object({
    agentId: z.string().min(1),
  }),
  output: z.object({
    agentId: z.string(),
    nativeSessionId: z.string(),
    parentSessionId: z.string().nullable(),
    cwd: z.string(),
    rewindPointCount: z.number().int().nullable(),
  }),
});
