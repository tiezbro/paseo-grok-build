import type { AcpToolCallSnapshot, AcpTransformer } from "@getpaseo/plugin/server/acp";
import type { ProviderToolCallDetail } from "@getpaseo/plugin/server/provider";

type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function contentText(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const block of content) {
    const entry = record(block);
    if (!entry || entry.type !== "content") continue;
    const body = record(entry.content);
    if (body?.type === "text" && typeof body.text === "string" && body.text.length > 0) {
      parts.push(body.text);
    }
  }
  return parts.length > 0 ? parts.join("\n") : undefined;
}

function bashOutput(call: AcpToolCallSnapshot): JsonRecord | null {
  const output = record(call.output);
  return output?.type === "Bash" ? output : null;
}

function shellCommand(input: unknown): string | undefined {
  const raw = record(input);
  if (!raw) return undefined;
  const command = text(raw.command);
  if (!command) return undefined;
  const args = Array.isArray(raw.args)
    ? raw.args.filter((arg): arg is string => typeof arg === "string")
    : [];
  return args.length > 0 ? `${command} ${args.join(" ")}` : command;
}

function finalStatus(call: AcpToolCallSnapshot): boolean {
  return call.status === "completed" || call.status === "failed";
}

function statusNotes(call: AcpToolCallSnapshot, output: JsonRecord): string[] {
  if (!finalStatus(call)) return [];
  const notes: string[] = [];
  const body = contentText(call.content);
  if (output.truncated === true) {
    const total = typeof output.total_bytes === "number" && Number.isFinite(output.total_bytes)
      ? `${output.total_bytes} bytes`
      : "the full output";
    const file = text(output.output_file);
    notes.push(
      file
        ? `[output truncated: showing ${body?.length ?? 0} characters of ${total}; full output: ${file}]`
        : `[output truncated: showing ${body?.length ?? 0} characters of ${total}]`,
    );
  }
  if (output.timed_out === true) notes.push("[command timed out]");
  const signal = text(output.signal);
  if (signal) notes.push(`[command terminated by signal: ${signal}]`);
  const exitCode = typeof output.exit_code === "number" && Number.isFinite(output.exit_code)
    ? output.exit_code
    : undefined;
  if (exitCode !== undefined && exitCode !== 0) notes.push(`[exit code: ${exitCode}]`);
  return notes;
}

/**
 * Grok's Bash result uses snake_case (`exit_code`, `timed_out`, `truncated`) and keeps the
 * reason outside the ACP content text. Paseo's standard detail only reads the content text,
 * so put the real final reason into the shell row the user expands.
 */
export function grokShellDetail(call: AcpToolCallSnapshot): ProviderToolCallDetail | undefined {
  const output = bashOutput(call);
  if (!output) return undefined;
  const body = contentText(call.content);
  const notes = statusNotes(call, output);
  const outputText =
    notes.length === 0
      ? (body ?? "")
      : [body?.replace(/\n+$/, ""), ...notes].filter((part) => part).join("\n");
  const exitCode = finalStatus(call) && typeof output.exit_code === "number" && Number.isFinite(output.exit_code)
    ? output.exit_code
    : undefined;
  return {
    type: "shell",
    command: shellCommand(call.input) ?? text(output.command) ?? call.title,
    cwd: text(output.current_dir),
    output: outputText.length > 0 ? outputText : undefined,
    exitCode,
  };
}

export function createToolDetailTransformer(): AcpTransformer {
  return {
    toolCall(call) {
      const detail = grokShellDetail(call);
      return detail ? { ...call, detail } : call;
    },
  };
}
