import { randomUUID } from "node:crypto";

import type { RpcInput } from "@getpaseo/plugin";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";

import { nativeForkRpc } from "../shared/native-fork.ts";
import {
  expectNativeFork,
  forgotNativeFork,
  liveGrokSession,
  liveGrokSessionByNative,
  nativeForkTitle,
} from "./rewind.ts";

const READY_TIMEOUT_MS = 15_000;
const READY_POLL_MS = 100;

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function nativeSessionIdFromSnapshot(snapshot: unknown): string | undefined {
  const agent = record(record(snapshot)?.agent) ?? record(snapshot);
  const persistence = record(agent?.persistence);
  const metadata = record(persistence?.metadata);
  const plugin = record(metadata?.pluginProviderPersistence);
  const data = record(plugin?.data);
  return text(data?.sessionId);
}

async function waitForRewindPointCount(nativeSessionId: string): Promise<number | null> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const session = liveGrokSessionByNative(nativeSessionId);
    if (session?.nativeSessionId && session.request) {
      try {
        const points = await session.rewindPoints();
        return points ? points.length : null;
      } catch {
        return null;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS));
  }
  return null;
}

export async function createNativeFork(
  input: RpcInput<typeof nativeForkRpc>,
  context: PluginHandlerContext,
) {
  const refreshed = await context.paseo.agents.ref(input.agentId).refresh();
  const snapshot = refreshed?.agent;
  if (!snapshot) throw new Error("The Grok session is no longer available.");
  const nativeSessionId = nativeSessionIdFromSnapshot(refreshed);
  const session =
    (nativeSessionId ? liveGrokSessionByNative(nativeSessionId) : undefined) ??
    liveGrokSession(input.agentId);
  if (!session) {
    throw new Error("Open the Grok session before creating a native fork.");
  }
  const forked = await session.nativeFork();
  const cwd = session.cwd ?? snapshot.cwd;
  const provider = snapshot.model
    ? `${snapshot.provider}/${snapshot.model}`
    : snapshot.provider;
  const newAgentId = randomUUID();
  expectNativeFork(newAgentId, forked.newSessionId);
  const options = {
    agentId: newAgentId,
    config: {
      provider,
      ...(snapshot.currentModeId ? { modeId: snapshot.currentModeId } : {}),
      ...(snapshot.thinkingOptionId ? { thinkingOptionId: snapshot.thinkingOptionId } : {}),
      ...(snapshot.options && Object.keys(snapshot.options).length > 0
        ? { options: snapshot.options }
        : {}),
    },
    title: nativeForkTitle(newAgentId),
    metadata: {
      "grok-build.nativeFork": {
        nativeSessionId: forked.newSessionId,
        parentSessionId: forked.parentSessionId ?? null,
      },
    },
  };
  try {
    if (snapshot.workspaceId) {
      await context.paseo.workspaces.ref(snapshot.workspaceId).agents.create(options);
    } else {
      await context.paseo.agents.create({ ...options, cwd });
    }
  } catch (error) {
    forgotNativeFork(newAgentId);
    throw error;
  }
  return {
    agentId: newAgentId,
    nativeSessionId: forked.newSessionId,
    parentSessionId: forked.parentSessionId ?? null,
    cwd,
    rewindPointCount: await waitForRewindPointCount(forked.newSessionId),
  };
}
