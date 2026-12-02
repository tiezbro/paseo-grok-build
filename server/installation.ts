import { spawn } from "node:child_process";

import type {
  ProviderInstallation,
  ProviderInstallationContext,
  ProviderInspection,
  ProviderUpdateCheck,
  ProviderUpdateContext,
  ProviderUpdateResult,
} from "@getpaseo/plugin/server/provider";

/** The official CLI is the installer on every host, so both links point at its own documentation. */
const GROK_BUILD_DOCS_URL = "https://docs.x.ai/build/overview";

const DEFAULT_COMMAND = "grok";

/** `grok update --check` asks the release server; Paseo abandons the check after 25 seconds. */
const UPDATE_CHECK_TIMEOUT_MS = 20_000;

/** Paseo's own wording for a CLI update: running agents keep the version they started with. */
const UPDATED_MESSAGE =
  "Grok Build is updated. New agents use the new version; running agents keep theirs until restarted.";

export interface CliResult {
  stdout: string;
  stderr: string;
  code: number | null;
  signal: NodeJS.Signals | null;
}

interface RunCliOptions {
  command: string;
  args: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  signal: AbortSignal;
  timeoutMs?: number;
}

class StartupFailure extends Error {}

/** Runs one official CLI invocation to completion, merging the launch environment like a session. */
function runCli(options: RunCliOptions): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(options.command, [...options.args], {
      stdio: ["ignore", "pipe", "pipe"],
      signal: options.signal,
      env: options.env,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let timer: NodeJS.Timeout | undefined;
    if (options.timeoutMs !== undefined) {
      timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new StartupFailure(`${options.command} ${options.args.join(" ")} timed out`));
      }, options.timeoutMs);
    }
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.once("error", (error) => {
      if (timer) clearTimeout(timer);
      reject(new StartupFailure(error.message));
    });
    child.once("close", (code, signal) => {
      if (timer) clearTimeout(timer);
      resolve({
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
        code,
        signal,
      });
    });
  });
}

/**
 * The official CLI prints `grok 1.0.97 (945b2101f8a1)`. The version is what the updater compares,
 * so drop the program name and keep the rest as the CLI wrote it.
 */
export function readGrokVersion(output: string): string | undefined {
  const firstLine = output.split("\n")[0]?.trim() ?? "";
  const match = /^grok\s+(\S.*)$/.exec(firstLine);
  return match?.[1]?.trim() || undefined;
}

function launchEnv(
  context: ProviderInstallationContext,
): Readonly<Record<string, string | undefined>> {
  return { ...process.env, ...(context.launch?.env ?? {}) };
}

function launchCommand(context: ProviderInstallationContext): string {
  return context.launch?.command ?? DEFAULT_COMMAND;
}

/** `grok --version` answers in under a second; a hung binary must not hold the Provider settings. */
const VERSION_TIMEOUT_MS = 5_000;

/**
 * Paseo shows this message as the inspection error, so it carries what the CLI itself said: the
 * command line, how it ended and the CLI's own reason.
 */
export function describeCliFailure(
  commandLine: string,
  result: CliResult,
  limit = 400,
): string {
  const ended =
    result.code === null
      ? `was stopped by ${result.signal ?? "a signal"}`
      : `exited with code ${result.code}`;
  const bounded = (text: string): string =>
    text.length > limit ? `${text.slice(0, limit)}…` : text;
  // The CLI marks its cause with `Error:` and follows it with the advice it gives the reader, so
  // the cause is preferred over whichever line happens to come last.
  const reason = `${result.stderr}\n${result.stdout}`
    .split("\n")
    .map((line) => line.trim())
    .find((line) => /^(error|fatal)\b/i.test(line));
  const detail = reason ?? lastLine(result.stderr) ?? lastLine(result.stdout);
  return detail ? `${commandLine} ${ended}: ${bounded(detail)}` : `${commandLine} ${ended}`;
}

/** The last non-empty line, which is where a CLI without an `Error:` marker puts its reason. */
function lastLine(text: string): string | undefined {
  return [...text.split("\n")].map((line) => line.trim()).filter(Boolean).pop();
}

interface GrokUpdateCheckAnswer {
  latestVersion?: unknown;
  updateAvailable?: unknown;
  error?: unknown;
}

/**
 * Maps `grok update --check --json` onto Paseo's answer. The CLI compares the running binary with
 * the release server itself, so its verdict is reported as written; anything it could not settle
 * becomes `unknown` with the CLI's own reason rather than a guess.
 */
export function readUpdateCheck(command: string, result: CliResult): ProviderUpdateCheck {
  let answer: GrokUpdateCheckAnswer;
  try {
    answer = JSON.parse(result.stdout.trim()) as GrokUpdateCheckAnswer;
  } catch {
    return {
      status: "unknown",
      message:
        result.code === 0
          ? `${command} update --check --json printed no update answer`
          : describeCliFailure(`${command} update --check --json`, result),
    };
  }
  if (typeof answer.error === "string" && answer.error.trim()) {
    return { status: "unknown", message: answer.error.trim() };
  }
  const latest = typeof answer.latestVersion === "string" ? answer.latestVersion.trim() : "";
  if (answer.updateAvailable === true) {
    return latest ? { status: "available", versions: [latest] } : { status: "available" };
  }
  if (answer.updateAvailable === false) {
    return { status: "current" };
  }
  return {
    status: "unknown",
    message: `${command} update --check --json did not say whether an update exists`,
  };
}

export function createGrokBuildInstallation(): ProviderInstallation {
  return {
    installUrl: GROK_BUILD_DOCS_URL,
    updateUrl: GROK_BUILD_DOCS_URL,

    async inspect(context): Promise<ProviderInspection> {
      // Paseo already resolved the executable a session would launch; stop before spawning a path
      // it could not find.
      if (context.launch && !context.launch.resolved) {
        return { status: "not_installed" };
      }
      const result = await runCli({
        command: launchCommand(context),
        args: ["--version"],
        env: launchEnv(context),
        signal: context.signal,
        timeoutMs: VERSION_TIMEOUT_MS,
      });
      if (result.code !== 0) {
        throw new StartupFailure(
          describeCliFailure(`${launchCommand(context)} --version`, result),
        );
      }
      const version = readGrokVersion(`${result.stdout}\n${result.stderr}`);
      return version ? { status: "installed", version } : { status: "installed" };
    },

    async checkForUpdates(context): Promise<ProviderUpdateCheck> {
      if (context.launch && !context.launch.resolved) {
        return { status: "unknown", message: "Grok Build is not installed" };
      }
      const command = launchCommand(context);
      const result = await runCli({
        command,
        args: ["update", "--check", "--json"],
        env: launchEnv(context),
        signal: context.signal,
        timeoutMs: UPDATE_CHECK_TIMEOUT_MS,
      });
      return readUpdateCheck(command, result);
    },

    async update(context): Promise<ProviderUpdateResult> {
      if (context.launch && !context.launch.resolved) {
        return { status: "failed", message: "Grok Build is not installed" };
      }
      return runUpdate(context);
    },
  };
}

/** Runs `grok update`, forwarding the updater's output unchanged and in order. */
function runUpdate(context: ProviderUpdateContext): Promise<ProviderUpdateResult> {
  const command = launchCommand(context);
  const args = ["update"];
  const commandLine = `${command} ${args.join(" ")}`;
  context.report({ type: "message", text: `Running ${commandLine}\n` });
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        stdio: ["ignore", "pipe", "pipe"],
        signal: context.signal,
        env: launchEnv(context),
      });
    } catch (error) {
      resolve({ status: "failed", message: error instanceof Error ? error.message : String(error) });
      return;
    }
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (text: string) => {
      stdout.push(Buffer.from(text));
      context.report({ type: "stdout", text });
    });
    child.stderr?.on("data", (text: string) => {
      stderr.push(Buffer.from(text));
      context.report({ type: "stderr", text });
    });
    child.once("error", (error) => {
      resolve({ status: "failed", message: error.message });
    });
    child.once("close", (code, exitSignal) => {
      const result: CliResult = {
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
        code,
        signal: exitSignal,
      };
      resolve(
        code === 0
          ? { status: "succeeded", message: UPDATED_MESSAGE }
          : { status: "failed", message: describeCliFailure(commandLine, result) },
      );
    });
  });
}
