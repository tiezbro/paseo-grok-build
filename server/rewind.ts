import { randomUUID } from "node:crypto";

import type { AcpRequest, AcpTransformer } from "@getpaseo/plugin/server/acp";
import type {
  ProviderConnection,
  ProviderEvent,
  ProviderInput,
  ProviderTimelineItem,
} from "@getpaseo/plugin/server/provider";

const REVERT_CAPABILITIES = [
  "session.revert.both",
  "session.revert.conversation",
  "session.revert.files",
] as const;

const REWIND_METHOD = "_x.ai/rewind/execute";
const REWIND_POINTS_METHOD = "_x.ai/rewind/points";
const FORK_METHOD = "_x.ai/session/fork";
const REWIND_MODES = {
  conversation: "conversation_only",
  files: "files_only",
  both: "all",
} as const;

type RevertScope = keyof typeof REWIND_MODES;
type JsonRecord = Record<string, unknown>;
type RevertInput = Extract<ProviderInput, { type: "session.revert" }>;
type PermissionInput = Extract<ProviderInput, { type: "session.permission" }>;
type OpenInput = Extract<ProviderInput, { type: "session.open" }>;
type PromptInput = Extract<ProviderInput, { type: "session.prompt" }>;
type UserMessageItem = Extract<ProviderTimelineItem, { type: "user_message" }>;

export type RevertToken = {
  promptIndex: number;
  preview?: string;
};

interface RewindPoint {
  promptIndex: number;
  preview?: string;
}

interface RewindResult {
  success: boolean;
  conflictFiles: string[];
  cleanFiles: string[];
  revertedFiles: string[];
  error?: string;
}

export type FileRewindPreviewKind = "conflicts" | "ready" | "failed";

const PREVIEW_INCOMPLETE_ERROR =
  "Grok did not complete the rewind preview. No files were changed. Try again.";

/**
 * Grok 1.0.97 informational conflict-preview errors (exact full messages only).
 * Source: grok-1.0.97-linux-x86_64 `strings` — only this sentence appears once; no bare
 * "External modifications detected." in the target binary. Substring matching caused false positives.
 */
const INFORMATIONAL_CONFLICT_PREVIEW_ERRORS = new Set([
  "External modifications detected. Confirm to revert anyway.",
]);

export function isInformationalConflictPreviewError(message: string | undefined): boolean {
  if (!message) return false;
  return INFORMATIONAL_CONFLICT_PREVIEW_ERRORS.has(message.trim());
}

function conflictPreviewFailure(message: string | undefined): { kind: "failed"; message: string } | null {
  if (!message) return null;
  if (isInformationalConflictPreviewError(message)) return null;
  return { kind: "failed", message };
}

interface ConflictConfirmation {
  permissionId: string;
  input: RevertInput;
  publish: (event: ProviderEvent) => void;
  target: number;
  scope: RevertScope;
  files: Set<string>;
}

function record(value: unknown): JsonRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function unwrapResult(value: unknown): JsonRecord | null {
  let node = record(value);
  for (let depth = 0; depth < 4 && node && "result" in node; depth += 1) {
    const next = record(node.result);
    if (!next) break;
    node = next;
  }
  return node;
}

export function promptPreview(value: string): string {
  const firstLine = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return "";
  const characters = [...firstLine];
  if (characters.length <= 60) return firstLine;
  return `${characters.slice(0, 57).join("")}...`;
}

export function parseRevertToken(value: unknown): RevertToken | null {
  const token = record(value);
  if (!token) return null;
  const promptIndex = finiteNumber(token.promptIndex);
  if (promptIndex === undefined || !Number.isInteger(promptIndex) || promptIndex < 0) return null;
  const preview = text(token.preview);
  return preview ? { promptIndex, preview } : { promptIndex };
}

export function parseRewindPoints(payload: unknown): RewindPoint[] | null {
  const root = unwrapResult(payload);
  const points = root?.rewind_points ?? root?.rewindPoints;
  if (!Array.isArray(points)) return null;
  const parsed: RewindPoint[] = [];
  for (const point of points) {
    const entry = record(point);
    const promptIndex = finiteNumber(entry?.prompt_index ?? entry?.promptIndex);
    if (promptIndex === undefined || !Number.isInteger(promptIndex) || promptIndex < 0) continue;
    const preview = text(entry?.prompt_preview ?? entry?.promptPreview);
    parsed.push(preview ? { promptIndex, preview } : { promptIndex });
  }
  return parsed;
}

export function resolveRewindTarget(token: RevertToken, points: RewindPoint[] | null): number {
  if (!points) return token.promptIndex;
  const direct = points.find((point) => point.promptIndex === token.promptIndex);
  if (direct) return token.promptIndex;
  const preview = token.preview;
  if (preview) {
    const matches = points.filter((point) => point.preview === preview);
    if (matches.length === 1) return matches[0].promptIndex;
    if (matches.length > 1) {
      return matches
        .slice()
        .sort(
          (left, right) =>
            Math.abs(left.promptIndex - token.promptIndex) -
            Math.abs(right.promptIndex - token.promptIndex),
        )[0].promptIndex;
    }
  }
  throw new Error(
    "Grok has no rewind point for the selected message. Reload the session and try again.",
  );
}

function pathList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const paths: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.length > 0) {
      paths.push(item);
      continue;
    }
    const path = text(record(item)?.path);
    if (path) paths.push(path);
  }
  return paths;
}

export function parseRewindResult(payload: unknown): RewindResult {
  const root = unwrapResult(payload);
  if (!root) {
    return {
      success: false,
      conflictFiles: [],
      cleanFiles: [],
      revertedFiles: [],
      error: "Grok returned no rewind result",
    };
  }
  return {
    success: root.success === true,
    conflictFiles: pathList(root.conflicts),
    cleanFiles: pathList(root.clean_files),
    revertedFiles: pathList(root.reverted_files),
    error: text(root.error),
  };
}

/** Classify a non-forced `_x.ai/rewind/execute` reply per Grok 1.0.97 preview shapes. */
export function interpretFileRewindPreview(preview: RewindResult):
  | { kind: "conflicts"; files: string[] }
  | { kind: "ready" }
  | { kind: "failed"; message: string } {
  if (preview.conflictFiles.length > 0) {
    const hard = conflictPreviewFailure(preview.error);
    if (hard) return hard;
    return { kind: "conflicts", files: preview.conflictFiles };
  }
  // Grok may attach informational error text alongside conflicts (handled above). Any other
  // non-empty error means the preview is not safe to force — even with clean_files shapes.
  if (preview.error) return { kind: "failed", message: preview.error };
  if (preview.success) return { kind: "ready" };
  if (preview.cleanFiles.length > 0 || preview.revertedFiles.length > 0) return { kind: "ready" };
  return {
    kind: "failed",
    message: PREVIEW_INCOMPLETE_ERROR,
  };
}

export class GrokRewindSession {
  readonly id: string;
  nativeSessionId?: string;
  cwd?: string;
  request?: AcpRequest;

  private nextPromptIndex = 0;
  private livePromptIndexes = new Map<string, number>();
  private replayIndexes = new Map<string, number>();
  private nextReplayIndex = 0;
  private pendingConfirmation?: ConflictConfirmation;
  private reverting = false;

  constructor(id: string) {
    this.id = id;
  }

  rememberRequest(request: AcpRequest): void {
    this.request = request;
  }

  rememberNativeSession(nativeSessionId: string): void {
    if (this.nativeSessionId && liveSessionsByNative.get(this.nativeSessionId) === this) {
      liveSessionsByNative.delete(this.nativeSessionId);
    }
    this.nativeSessionId = nativeSessionId;
    liveSessionsByNative.set(nativeSessionId, this);
  }

  rememberCwd(cwd: string): void {
    this.cwd = cwd;
  }

  notePrompt(prompt: PromptInput["prompt"]): void {
    const id = prompt.clientMessageId;
    if (this.livePromptIndexes.has(id)) return;
    this.livePromptIndexes.set(id, this.nextPromptIndex);
    this.nextPromptIndex += 1;
  }

  tokenForUserMessage(item: UserMessageItem): RevertToken {
    const key = item.clientMessageId ?? item.messageId ?? item.id;
    let promptIndex = this.livePromptIndexes.get(key);
    if (promptIndex !== undefined) {
      this.livePromptIndexes.delete(key);
    } else {
      promptIndex = this.replayIndexes.get(key);
      if (promptIndex === undefined) {
        promptIndex = Math.max(this.nextReplayIndex, this.nextPromptIndex);
        this.replayIndexes.set(key, promptIndex);
        this.nextReplayIndex = promptIndex + 1;
        this.nextPromptIndex = Math.max(this.nextPromptIndex, this.nextReplayIndex);
      }
    }
    return { promptIndex, preview: promptPreview(item.text) };
  }

  async rewindPoints(): Promise<RewindPoint[] | null> {
    if (!this.request || !this.nativeSessionId) return null;
    const payload = await this.request(REWIND_POINTS_METHOD, {
      sessionId: this.nativeSessionId,
    });
    return parseRewindPoints(payload);
  }

  async nativeFork(): Promise<{ newSessionId: string; parentSessionId?: string }> {
    if (!this.request || !this.nativeSessionId) {
      throw new Error("The Grok session is not ready; open it and try again.");
    }
    if (!this.cwd) throw new Error("The Grok session has no working directory.");
    const payload = await this.request(FORK_METHOD, {
      sourceSessionId: this.nativeSessionId,
      sourceCwd: this.cwd,
      newCwd: this.cwd,
    });
    const root = unwrapResult(payload);
    const newSessionId = text(root?.newSessionId) ?? text(root?.sessionId);
    if (!newSessionId) throw new Error("Grok did not return a session for the native fork.");
    return {
      newSessionId,
      ...(text(root?.parentSessionId) ? { parentSessionId: text(root?.parentSessionId) } : {}),
    };
  }

  async revert(input: RevertInput, publish: (event: ProviderEvent) => void): Promise<void> {
    const fail = (message: string) =>
      publish({
        type: "request.failed",
        requestId: input.requestId,
        error: { message },
      });
    const complete = () =>
      publish({ type: "request.completed", requestId: input.requestId });

    if (!this.request || !this.nativeSessionId) {
      fail("The Grok session is not ready; open it and try again.");
      return;
    }
    if (this.reverting) {
      fail("A rewind is already running for this session.");
      return;
    }
    if (this.pendingConfirmation) {
      fail(
        "A rewind confirmation is already waiting for this session. Respond to that confirmation or cancel it first.",
      );
      return;
    }
    const token = parseRevertToken(input.token);
    if (!token) {
      fail("The selected message has no Grok rewind point.");
      return;
    }
    this.reverting = true;
    try {
      let points: RewindPoint[] | null = null;
      try {
        points = await this.rewindPoints();
      } catch {
        points = null;
      }
      const target = resolveRewindTarget(token, points);
      if (input.scope === "conversation") {
        const result = await this.execute(target, "conversation", true);
        this.assertExecuted(result);
        complete();
        return;
      }
      const preview = await this.execute(target, input.scope, false);
      const interpretation = interpretFileRewindPreview(preview);
      if (interpretation.kind === "conflicts") {
        this.askForConfirmation(input, publish, target, input.scope, interpretation.files);
        return;
      }
      if (interpretation.kind === "failed") throw new Error(interpretation.message);
      const result = await this.execute(target, input.scope, true);
      this.assertExecuted(result);
      complete();
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    } finally {
      this.reverting = false;
    }
  }

  respondToPermission(input: PermissionInput): boolean {
    const pending = this.pendingConfirmation;
    if (!pending || input.permissionId !== pending.permissionId) return false;
    this.pendingConfirmation = undefined;
    pending.publish({
      type: "session.permission_resolved",
      sessionId: this.id,
      permissionId: pending.permissionId,
    });
    const selectedAction = input.response.selectedActionId;
    if (
      input.response.behavior !== "allow" ||
      (selectedAction !== undefined && selectedAction !== "rewind-overwrite")
    ) {
      // Preview request already completed; cancel only dismisses confirmation.
      return true;
    }
    this.reverting = true;
    void this.executeConfirmed(pending).finally(() => {
      this.reverting = false;
    });
    return true;
  }

  failPendingConfirmation(message: string): void {
    const pending = this.pendingConfirmation;
    if (!pending) return;
    this.pendingConfirmation = undefined;
    pending.publish({
      type: "session.permission_resolved",
      sessionId: this.id,
      permissionId: pending.permissionId,
    });
    pending.publish({
      type: "request.failed",
      requestId: pending.input.requestId,
      error: { message },
    });
  }

  private askForConfirmation(
    input: RevertInput,
    publish: (event: ProviderEvent) => void,
    target: number,
    scope: RevertScope,
    files: string[],
  ): void {
    const permissionId = `rewind:${randomUUID()}`;
    this.pendingConfirmation = {
      permissionId,
      input,
      publish,
      target,
      scope,
      files: new Set(files),
    };
    publish({
      type: "session.permission",
      sessionId: this.id,
      request: {
        id: permissionId,
        name: "Rewind confirmation",
        kind: "other",
        title: "Rewind would overwrite files changed outside this session",
        description: `Files: ${files.join(", ")}. Choose Overwrite and rewind to continue, or Cancel to keep them.`,
        input: { files },
        actions: [
          {
            id: "rewind-overwrite",
            label: "Overwrite and rewind",
            behavior: "allow",
            variant: "danger",
            intent: "implement",
          },
          {
            id: "rewind-cancel",
            label: "Cancel",
            behavior: "deny",
            variant: "secondary",
            intent: "dismiss",
          },
        ],
      },
    });
    // Paseo blocks agent.rewind until the provider revert request completes; preview must not change files.
    publish({ type: "request.completed", requestId: input.requestId });
  }

  private async executeConfirmed(pending: ConflictConfirmation): Promise<void> {
    try {
      const preview = await this.execute(pending.target, pending.scope, false);
      const interpretation = interpretFileRewindPreview(preview);
      if (interpretation.kind === "failed") throw new Error(interpretation.message);
      if (interpretation.kind === "conflicts") {
        const newFiles = interpretation.files.filter((file) => !pending.files.has(file));
        if (newFiles.length > 0) {
          throw new Error(
            `Files changed after confirmation: ${newFiles.join(", ")}. Start the rewind again to review the new conflict set.`,
          );
        }
        const hard = conflictPreviewFailure(preview.error);
        if (hard) throw new Error(hard.message);
      }
      const result = await this.execute(pending.target, pending.scope, true);
      this.assertExecuted(result);
      pending.publish({ type: "request.completed", requestId: pending.input.requestId });
    } catch (error) {
      pending.publish({
        type: "request.failed",
        requestId: pending.input.requestId,
        error: { message: error instanceof Error ? error.message : String(error) },
      });
    }
  }

  private assertExecuted(result: RewindResult): void {
    if (!result.success) {
      throw new Error(result.error ?? "Grok did not complete the rewind.");
    }
  }

  private async execute(target: number, scope: RevertScope, force: boolean): Promise<RewindResult> {
    if (!this.request || !this.nativeSessionId) {
      throw new Error("The Grok session is not ready; open it and try again.");
    }
    const payload = await this.request(REWIND_METHOD, {
      sessionId: this.nativeSessionId,
      targetPromptIndex: target,
      mode: REWIND_MODES[scope],
      force,
    });
    return parseRewindResult(payload);
  }
}

const liveSessions = new Map<string, GrokRewindSession>();
const liveSessionsByNative = new Map<string, GrokRewindSession>();
const pendingNativeForks = new Map<string, string>();
const NATIVE_FORK_TITLE_PREFIX = "Grok native fork ";

function sessionFor(id: string): GrokRewindSession {
  let session = liveSessions.get(id);
  if (!session) {
    session = new GrokRewindSession(id);
    liveSessions.set(id, session);
  }
  return session;
}

export function liveGrokSession(id: string): GrokRewindSession | undefined {
  return liveSessions.get(id);
}

export function liveGrokSessionByNative(nativeSessionId: string): GrokRewindSession | undefined {
  return liveSessionsByNative.get(nativeSessionId);
}

export function nativeForkTitle(agentId: string): string {
  return `${NATIVE_FORK_TITLE_PREFIX}${agentId}`;
}

export function expectNativeFork(agentId: string, nativeSessionId: string): void {
  pendingNativeForks.set(agentId, nativeSessionId);
}

export function forgotNativeFork(agentId: string): void {
  pendingNativeForks.delete(agentId);
}

function takeNativeForkForTitle(title: string | undefined): string | undefined {
  if (!title?.startsWith(NATIVE_FORK_TITLE_PREFIX)) return undefined;
  const agentId = title.slice(NATIVE_FORK_TITLE_PREFIX.length);
  const nativeSessionId = pendingNativeForks.get(agentId);
  pendingNativeForks.delete(agentId);
  return nativeSessionId;
}

export function createRewindTransformer(): AcpTransformer {
  return {
    configure(_change, context) {
      sessionFor(context.sessionId).rememberRequest(context.request);
      return Promise.resolve("pass");
    },
  };
}

export function attachRewindEvents(connection: ProviderConnection): ProviderConnection {
  const capabilities = new Set(connection.capabilities);
  for (const capability of REVERT_CAPABILITIES) capabilities.add(capability);
  const listeners = new Set<(event: ProviderEvent) => void>();
  const touched = new Set<string>();
  const publish = (event: ProviderEvent) => {
    for (const listener of listeners) listener(event);
  };

  const rewrite = (event: ProviderEvent): ProviderEvent => {
    if (event.type === "session.opened") {
      touched.add(event.sessionId);
      const session = sessionFor(event.sessionId);
      session.rememberCwd(event.cwd);
      const persistence = record(event.persistence?.data);
      const nativeSessionId = text(persistence?.sessionId);
      if (nativeSessionId) session.rememberNativeSession(nativeSessionId);
      return {
        ...event,
        capabilities: [...new Set([...event.capabilities, ...REVERT_CAPABILITIES])],
      };
    }
    if (event.type === "timeline.item" && event.item.type === "user_message") {
      touched.add(event.sessionId);
      const session = sessionFor(event.sessionId);
      return {
        ...event,
        item: { ...event.item, revertToken: session.tokenForUserMessage(event.item) },
      };
    }
    if (event.type === "session.closed") {
      touched.delete(event.sessionId);
      const session = liveSessions.get(event.sessionId);
      session?.failPendingConfirmation("The session closed before the rewind was confirmed.");
      if (session?.nativeSessionId && liveSessionsByNative.get(session.nativeSessionId) === session) {
        liveSessionsByNative.delete(session.nativeSessionId);
      }
      liveSessions.delete(event.sessionId);
    }
    return event;
  };

  const unsubscribe = connection.onEvent((event) => {
    const outgoing = rewrite(event);
    for (const listener of listeners) listener(outgoing);
  });

  return {
    version: connection.version,
    capabilities: [...capabilities],
    send: async (input) => {
      if (input.type === "session.open") {
        touched.add(input.sessionId);
        const pendingNativeSession = takeNativeForkForTitle(input.config.title);
        if (pendingNativeSession) {
          const opened: OpenInput = {
            ...input,
            persistence: { version: 1, data: { sessionId: pendingNativeSession } },
            history: "replay",
          };
          await connection.send(opened);
          return;
        }
      }
      if (input.type === "session.prompt") {
        touched.add(input.sessionId);
        sessionFor(input.sessionId).notePrompt(input.prompt);
      }
      if (input.type === "session.permission") {
        const session = liveSessions.get(input.sessionId);
        if (session?.respondToPermission(input)) return;
      }
      if (input.type === "session.revert") {
        const session = liveSessions.get(input.sessionId);
        if (!session) {
          publish({
            type: "request.failed",
            requestId: input.requestId,
            error: { message: "The Grok session is not ready; open it and try again." },
          });
          return;
        }
        void session.revert(input, publish);
        return;
      }
      await connection.send(input);
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async close() {
      unsubscribe();
      for (const sessionId of touched) {
        const session = liveSessions.get(sessionId);
        session?.failPendingConfirmation("The Grok connection closed before the rewind was confirmed.");
        if (session?.nativeSessionId && liveSessionsByNative.get(session.nativeSessionId) === session) {
          liveSessionsByNative.delete(session.nativeSessionId);
        }
        liveSessions.delete(sessionId);
      }
      touched.clear();
      listeners.clear();
      await connection.close();
    },
  };
}
