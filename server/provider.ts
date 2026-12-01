import { execCommand } from "@getpaseo/plugin/server";
import { runAcpProvider } from "@getpaseo/plugin/server/acp";
import type { ProviderLaunch, ProviderRegistration } from "@getpaseo/plugin/server/provider";

const DEFAULT_COMMAND = ["grok", "agent", "stdio"] as const;
const FAILURE_PROBE_TIMEOUT_MS = 2000;

type ProbeFailure = { code?: unknown; stderr?: unknown };

export function describeStartupFailure(message: string, probe: ProbeFailure | null): string {
  if (!probe) return message;
  const stderr = typeof probe.stderr === "string" ? probe.stderr.trim() : "";
  const code = typeof probe.code === "number" && probe.code !== 0 ? `exit ${probe.code}` : "";
  const detail = [stderr, code].filter(Boolean).join("; ");
  return detail ? `${message}: ${detail}` : message;
}

async function probeLaunch(launch?: ProviderLaunch): Promise<ProbeFailure | null> {
  const command = launch?.command ?? DEFAULT_COMMAND[0];
  try {
    await execCommand(command, ["--version"], {
      env: { ...process.env, ...(launch?.env ?? {}) },
      timeout: FAILURE_PROBE_TIMEOUT_MS,
      maxBuffer: 8192,
    });
    return null;
  } catch (error) {
    if (typeof error !== "object" || error === null) return null;
    const failure = error as ProbeFailure & { killed?: unknown };
    if (failure.killed === true) return null;
    return { code: failure.code, stderr: failure.stderr };
  }
}

export function createGrokBuildProvider(): ProviderRegistration {
  const provider = runAcpProvider({
    id: "grok-build",
    label: "Grok Build",
    description: "The official Grok Build CLI through its native ACP stdio server",
    command: [...DEFAULT_COMMAND],
  });
  return {
    ...provider,
    async connect(request) {
      try {
        return await provider.connect(request);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(describeStartupFailure(message, await probeLaunch(request.launch)));
      }
    },
  };
}
