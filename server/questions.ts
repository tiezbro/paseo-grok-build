import { createHash, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  ProviderCatalogOptions,
  ProviderConnection,
  ProviderEvent,
  ProviderLaunch,
  ProviderPermissionResponse,
} from "@getpaseo/plugin/server/provider";

import { ACP_PROXY_SOURCE } from "./acp-proxy-source.ts";

export interface GrokQuestionOption {
  label: string;
  description?: string;
}

export interface GrokQuestion {
  question: string;
  header: string;
  options: GrokQuestionOption[];
  multiSelect: boolean;
  allowOther: boolean;
}

export type DeliverResult = { delivered: true } | { delivered: false; reason: string };

export interface QuestionNotice {
  nativeSessionId: string | undefined;
  severity: "warning" | "error";
  title: string;
  description: string;
}

export interface QueuedQuestion {
  permissionId: string;
  proxyToken: string;
  nativeSessionId: string | undefined;
  questions: GrokQuestion[];
  isPending(): boolean;
  answer(response: ProviderPermissionResponse): DeliverResult;
  expire(reason: string): void;
  markExpired(): void;
}

export class QuestionHub {
  private readonly questions = new Map<string, QueuedQuestion>();
  onNotice: ((notice: QuestionNotice) => void) | undefined;

  register(question: QueuedQuestion): void {
    this.questions.set(question.permissionId, question);
  }

  find(permissionId: string): QueuedQuestion | undefined {
    return this.questions.get(permissionId);
  }

  all(): QueuedQuestion[] {
    return [...this.questions.values()];
  }

  notify(notice: QuestionNotice): void {
    this.onNotice?.(notice);
  }

  clear(): void {
    this.onNotice = undefined;
    this.questions.clear();
  }
}

interface ControlNotice {
  sessionId: string | undefined;
  severity: "warning" | "error";
  title: string;
  description: string;
}

interface QuestionAnswerPayload {
  result?: unknown;
  error?: { code: number; message: string };
}

export class QuestionControl {
  private readonly sockets = new Map<string, Socket>();
  private readonly tokens = new Map<Socket, string>();
  private readonly server: Server;
  onNotice: ((notice: ControlNotice) => void) | undefined;
  onProxyClosed: ((proxyToken: string) => void) | undefined;

  private constructor(server: Server) {
    this.server = server;
  }

  static async start(path: string): Promise<QuestionControl> {
    const control = new QuestionControl(createServer());
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        control.server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        control.server.off("error", onError);
        resolve();
      };
      control.server.once("error", onError);
      control.server.once("listening", onListening);
      control.server.listen(path);
    });
    control.server.on("connection", (socket) => control.accept(socket));
    return control;
  }

  sendAnswer(
    proxyToken: string,
    questionToken: string,
    payload: QuestionAnswerPayload,
  ): boolean {
    return this.writeToProxy(proxyToken, {
      type: "answer",
      questionToken,
      ...payload,
    });
  }

  sendExpire(proxyToken: string, questionToken: string, reason: string): boolean {
    return this.writeToProxy(proxyToken, { type: "expire", questionToken, reason });
  }

  async close(): Promise<void> {
    for (const socket of this.sockets.values()) socket.destroy();
    this.sockets.clear();
    this.tokens.clear();
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
  }

  private writeToProxy(proxyToken: string, message: Record<string, unknown>): boolean {
    const socket = this.sockets.get(proxyToken);
    if (!socket || socket.destroyed) return false;
    try {
      socket.write(`${JSON.stringify(message)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  private accept(socket: Socket): void {
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (line.trim()) this.handle(socket, line);
        index = buffer.indexOf("\n");
      }
    });
    socket.on("error", () => undefined);
    socket.on("close", () => {
      const token = this.tokens.get(socket);
      if (token) {
        this.sockets.delete(token);
        this.tokens.delete(socket);
        this.onProxyClosed?.(token);
      }
    });
  }

  private handle(socket: Socket, line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(message)) return;
    if (message.type === "hello") {
      const proxyToken = readString(message.proxyToken);
      if (!proxyToken) return;
      this.sockets.set(proxyToken, socket);
      this.tokens.set(socket, proxyToken);
      return;
    }
    if (message.type === "notice") {
      this.onNotice?.({
        sessionId: readString(message.sessionId),
        severity: message.severity === "error" ? "error" : "warning",
        title: readString(message.title) ?? "Grok question",
        description: readString(message.description) ?? "",
      });
    }
  }
}

export interface QuestionBridge {
  command: [string, ...string[]];
  control: QuestionControl;
  close(): Promise<void>;
}

export async function createQuestionBridge(
  launch: ProviderLaunch | undefined,
): Promise<QuestionBridge> {
  const directory = await mkdtemp(join(tmpdir(), "paseo-grok-question-"));
  const launchPath = join(directory, "launch.json");
  const proxyPath = join(directory, "proxy.cjs");
  writeFileSync(launchPath, JSON.stringify(launch ?? fallbackLaunch()), { mode: 0o600 });
  writeFileSync(proxyPath, ACP_PROXY_SOURCE, { mode: 0o600 });
  const controlPath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\paseo-grok-${randomUUID()}`
      : join(directory, "control.sock");
  let control: QuestionControl;
  try {
    control = await QuestionControl.start(controlPath);
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return {
    command: [process.execPath, proxyPath, controlPath, launchPath],
    control,
    async close() {
      await control.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

export async function questionCatalogCacheKey(
  options: ProviderCatalogOptions,
): Promise<string> {
  if (!options.launch) return "acp:connector:grok-question";
  const env = Object.entries(options.launch.env).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  return createHash("sha256")
    .update(JSON.stringify(["grok-question/1", options.launch.command, options.launch.args, env]))
    .digest("hex");
}

export function questionTitle(questions: readonly GrokQuestion[]): string {
  if (questions.length === 1) return questions[0]?.question ?? "Question";
  return `Ask ${questions.length} questions`;
}

export function questionDetail(questions: readonly GrokQuestion[]): string {
  return questions
    .map((question) => {
      const labels = question.options.map((option) => option.label);
      return labels.length > 0
        ? `${question.question} - ${labels.join(" / ")}`
        : question.question;
    })
    .join("\n");
}

export function buildGrokQuestionAnswers(
  questions: readonly GrokQuestion[],
  rawAnswers: unknown,
): Record<string, string> | null {
  if (!isRecord(rawAnswers)) return null;
  const answers: Record<string, string> = {};
  for (const question of questions) {
    const raw =
      readString(rawAnswers[question.header]) ?? readString(rawAnswers[question.question]);
    if (raw !== undefined) answers[question.question] = raw;
  }
  return answers;
}

export function wrapQuestionConnection(
  connection: ProviderConnection,
  control: QuestionControl,
): ProviderConnection {
  const hub = new QuestionHub();
  const listeners = new Set<(event: ProviderEvent) => void>();
  const boundaryByNative = new Map<string, string>();
  const settled = new Set<string>();
  let noticeSequence = 0;
  let closed = false;

  const emit = (event: ProviderEvent) => {
    for (const listener of listeners) listener(event);
  };

  const boundarySession = (nativeSessionId: string | undefined): string | undefined => {
    if (nativeSessionId && boundaryByNative.has(nativeSessionId)) {
      return boundaryByNative.get(nativeSessionId);
    }
    if (boundaryByNative.size === 1) return [...boundaryByNative.values()][0];
    return undefined;
  };

  const notify = (notice: QuestionNotice) => {
    const sessionId = boundarySession(notice.nativeSessionId);
    if (!sessionId) return;
    noticeSequence += 1;
    emit({
      type: "session.notice",
      sessionId,
      notice: {
        id: `grok-question-notice-${noticeSequence}`,
        severity: notice.severity,
        title: notice.title,
        description: notice.description,
      },
    });
  };

  const expireForTransport = (proxyToken: string) => {
    if (closed) return;
    const reason = "The Grok transport disconnected before the question was answered.";
    for (const question of hub.all()) {
      if (question.proxyToken !== proxyToken) continue;
      if (settled.has(question.permissionId)) continue;
      const sessionId = boundarySession(question.nativeSessionId);
      if (!sessionId) continue;
      settled.add(question.permissionId);
      question.expire(reason);
      emit({
        type: "session.permission_resolved",
        sessionId,
        permissionId: question.permissionId,
      });
      notify({
        nativeSessionId: question.nativeSessionId,
        severity: "warning",
        title: "Grok question not delivered",
        description: reason,
      });
    }
  };

  hub.onNotice = notify;
  control.onProxyClosed = expireForTransport;
  control.onNotice = (notice) =>
    notify({
      nativeSessionId: notice.sessionId,
      severity: notice.severity,
      title: notice.title,
      description: notice.description,
    });

  connection.onEvent((event) => {
    if (event.type === "session.opened") {
      const nativeSessionId = readPersistenceSessionId(event.persistence);
      if (nativeSessionId) boundaryByNative.set(nativeSessionId, event.sessionId);
    }
    if (event.type === "session.permission_resolved") {
      settled.add(event.permissionId);
      const question = hub.find(event.permissionId);
      if (question?.isPending()) {
        const reason = "The turn ended before the question was answered.";
        question.expire(reason);
        notify({
          nativeSessionId: question.nativeSessionId,
          severity: "warning",
          title: "Grok question not delivered",
          description:
            "The turn ended before the question was answered, so it was returned to Grok as a delivery error.",
        });
      }
    }
    if (event.type === "session.runtime_failed") {
      const reason = "The Grok transport disconnected before the question was answered.";
      for (const question of hub.all()) {
        if (settled.has(question.permissionId)) continue;
        if (boundarySession(question.nativeSessionId) !== event.sessionId) continue;
        settled.add(question.permissionId);
        question.expire(reason);
        emit({
          type: "session.permission_resolved",
          sessionId: event.sessionId,
          permissionId: question.permissionId,
        });
        notify({
          nativeSessionId: question.nativeSessionId,
          severity: "warning",
          title: "Grok question not delivered",
          description: reason,
        });
      }
    }
    if (event.type === "session.closed") {
      for (const [nativeSessionId, sessionId] of boundaryByNative) {
        if (sessionId === event.sessionId) boundaryByNative.delete(nativeSessionId);
      }
    }

    let translated = event;
    if (event.type === "session.permission") {
      const questions = readQuestions(
        isRecord(event.request.input) ? event.request.input.questions : undefined,
      );
      const meta = readBridgeMeta(event.request.input);
      if (questions && meta) {
        if (!hub.find(event.request.id)) {
          let state: "pending" | "answered" | "expired" = "pending";
          hub.register({
            permissionId: event.request.id,
            proxyToken: meta.proxyToken,
            nativeSessionId: meta.sessionId,
            questions,
            isPending: () => state === "pending",
            answer: (response) => {
              if (state === "answered") {
                return { delivered: false, reason: "The question was already answered." };
              }
              if (state === "expired") {
                return {
                  delivered: false,
                  reason:
                    "The question is no longer active; the answer was not delivered to Grok.",
                };
              }
              const payload = buildNativeAnswer(questions, response);
              state = "answered";
              const sent = control.sendAnswer(meta.proxyToken, meta.questionToken, payload);
              if (!sent) {
                return {
                  delivered: false,
                  reason: "The Grok process is no longer available.",
                };
              }
              return payload.error
                ? {
                    delivered: false,
                    reason: "The answer payload did not contain question answers.",
                  }
                : { delivered: true };
            },
            expire: (reason) => {
              if (state !== "pending") return;
              state = "expired";
              control.sendExpire(meta.proxyToken, meta.questionToken, reason);
            },
            markExpired: () => {
              if (state === "pending") state = "expired";
            },
          });
        }
        translated = {
          ...event,
          request: {
            ...event.request,
            kind: "question",
            name: "ask_user_question",
            title: questionTitle(questions),
            description: questionDetail(questions),
            actions: [],
          },
        };
      }
    }
    emit(translated);
  });

  return {
    version: connection.version,
    capabilities: connection.capabilities,
    async send(input) {
      if (input.type === "session.interrupt" || input.type === "session.prompt") {
        const reason = "The turn ended before the question was answered.";
        for (const question of hub.all()) {
          if (!question.isPending()) continue;
          if (boundarySession(question.nativeSessionId) !== input.sessionId) continue;
          question.markExpired();
          notify({
            nativeSessionId: question.nativeSessionId,
            severity: "warning",
            title: "Grok question not delivered",
            description:
              "The turn ended before the question was answered, so it was returned to Grok as a delivery error.",
          });
        }
      }
      if (input.type === "session.permission") {
        const question = hub.find(input.permissionId);
        if (question) {
          const delivery = question.answer(input.response);
          if (!delivery.delivered) {
            notify({
              nativeSessionId: question.nativeSessionId,
              severity: "warning",
              title: "Answer not delivered",
              description: delivery.reason,
            });
          }
          await connection.send({
            ...input,
            response: syntheticPermissionResponse(input.response),
          });
          return;
        }
      }
      await connection.send(input);
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      closed = true;
      hub.clear();
      control.onNotice = undefined;
      control.onProxyClosed = undefined;
      return connection.close();
    },
  };
}

function buildNativeAnswer(
  questions: readonly GrokQuestion[],
  response: ProviderPermissionResponse,
): QuestionAnswerPayload {
  if (response.behavior === "deny") {
    return { result: { outcome: "cancelled" } };
  }
  const answers = buildGrokQuestionAnswers(questions, response.updatedInput?.answers);
  if (answers === null) {
    return {
      error: {
        code: -32602,
        message: "question answers must be an object keyed by question header",
      },
    };
  }
  return { result: { outcome: "accepted", answers, annotations: {} } };
}

function syntheticPermissionResponse(
  response: ProviderPermissionResponse,
): ProviderPermissionResponse {
  if (response.behavior === "allow") {
    return { behavior: "allow", selectedActionId: "grok-question-allow" };
  }
  return { behavior: "deny" };
}

function fallbackLaunch(): ProviderLaunch {
  return {
    command: "grok",
    args: ["agent", "stdio"],
    env: Object.fromEntries(
      Object.entries(process.env).filter(([, value]) => typeof value === "string"),
    ) as Record<string, string>,
  };
}

interface BridgeMeta {
  proxyToken: string;
  questionToken: string;
  sessionId: string | undefined;
}

function readBridgeMeta(input: unknown): BridgeMeta | null {
  if (!isRecord(input)) return null;
  const raw = input._grokQuestion;
  if (!isRecord(raw)) return null;
  const proxyToken = readString(raw.proxyToken);
  const questionToken = readString(raw.questionToken);
  if (!proxyToken || !questionToken) return null;
  return { proxyToken, questionToken, sessionId: readString(raw.sessionId) };
}

function readQuestions(value: unknown): GrokQuestion[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const questions: GrokQuestion[] = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    const question = readString(item.question);
    if (!question) return null;
    if (!Array.isArray(item.options)) return null;
    const options: GrokQuestionOption[] = [];
    for (const rawOption of item.options) {
      if (!isRecord(rawOption)) return null;
      const label = readString(rawOption.label);
      if (!label) return null;
      const description = readString(rawOption.description);
      options.push(
        description === undefined ? { label } : { label, description },
      );
    }
    questions.push({
      question,
      header: readString(item.header) ?? question,
      options,
      multiSelect: item.multiSelect === true,
      allowOther: item.allowOther === true,
    });
  }
  return questions;
}

function readPersistenceSessionId(persistence: unknown): string | undefined {
  if (!isRecord(persistence) || !isRecord(persistence.data)) return undefined;
  return readString(persistence.data.sessionId);
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
