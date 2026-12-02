import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { PassThrough, Readable, Writable } from "node:stream";

import type { AcpConnector, AcpStreamMessage } from "@getpaseo/plugin/server/acp";
import type {
  ProviderCatalogOptions,
  ProviderConnection,
  ProviderEvent,
  ProviderLaunch,
  ProviderPermissionResponse,
  ProviderPersistence,
} from "@getpaseo/plugin/server/provider";

const QUESTION_METHODS = new Set([
  "_x.ai/ask_user_question",
  "x.ai/ask_user_question",
  "ask_user_question",
]);
const ALLOW_OPTION_ID = "grok-question-allow";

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

export type ParseQuestionsResult =
  | {
      ok: true;
      sessionId: string | undefined;
      toolCallId: string | undefined;
      questions: GrokQuestion[];
    }
  | { ok: false; message: string };

export type DeliverResult = { delivered: true } | { delivered: false; reason: string };

export interface QuestionNotice {
  nativeSessionId: string | undefined;
  severity: "warning" | "error";
  title: string;
  description: string;
}

export interface QueuedQuestion {
  permissionId: string;
  nativeSessionId: string | undefined;
  questions: GrokQuestion[];
  isPending(): boolean;
  answer(response: ProviderPermissionResponse): DeliverResult;
  expire(reason: string): void;
}

export class QuestionHub {
  private readonly questions = new Map<string, QueuedQuestion>();
  private sequence = 0;
  onNotice: ((notice: QuestionNotice) => void) | undefined;

  nextSyntheticId(): string {
    this.sequence += 1;
    return `grok-question-${this.sequence}`;
  }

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

export function isGrokQuestionMethod(method: string): boolean {
  return QUESTION_METHODS.has(method);
}

export function parseGrokQuestionParams(params: unknown): ParseQuestionsResult {
  if (!isRecord(params)) {
    return { ok: false, message: "question params must be an object" };
  }
  const rawQuestions = params.questions;
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    return { ok: false, message: "questions must be a non-empty array" };
  }

  const questions: GrokQuestion[] = [];
  for (let index = 0; index < rawQuestions.length; index += 1) {
    const raw = rawQuestions[index];
    if (!isRecord(raw)) {
      return { ok: false, message: `questions[${index}] must be an object` };
    }
    const text = readString(raw.question);
    if (!text) {
      return { ok: false, message: `questions[${index}].question is required` };
    }
    const options: GrokQuestionOption[] = [];
    if (raw.options !== undefined) {
      if (!Array.isArray(raw.options)) {
        return { ok: false, message: `questions[${index}].options must be an array` };
      }
      for (const option of raw.options) {
        const parsed = parseOption(option);
        if (!parsed) {
          return { ok: false, message: `questions[${index}].options must have labels` };
        }
        options.push(parsed);
      }
    }
    questions.push({
      question: text,
      header: readString(raw.header) ?? text,
      options,
      multiSelect: raw.multiSelect === true || raw.multi_select === true,
      allowOther: true,
    });
  }

  return {
    ok: true,
    sessionId: readString(params.sessionId),
    toolCallId: readString(params.toolCallId),
    questions,
  };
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

interface PendingQuestion {
  nativeRequestId: string | number;
  syntheticId: string;
  nativeSessionId: string | undefined;
  questions: GrokQuestion[];
  state: "pending" | "answered" | "expired";
}

export async function questionCatalogCacheKey(options: ProviderCatalogOptions): Promise<string> {
  if (!options.launch) return "acp:connector:grok-question";
  const env = Object.entries(options.launch.env).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  return createHash("sha256")
    .update(JSON.stringify(["grok-question/1", options.launch.command, options.launch.args, env]))
    .digest("hex");
}

export function createGrokQuestionConnector(options: {
  launch: ProviderLaunch | undefined;
  hub: QuestionHub;
}): AcpConnector {
  return async () => {
    // shortcut: the public connector has no per-session cwd/env hook; Grok takes the
    // session cwd from session/new, and only the provider launch env is inherited.
    const launch = resolveLaunch(options.launch);
    const child = spawn(launch.command, launch.args, {
      cwd: process.cwd(),
      env: launch.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stderr.resume();
    child.stdin.on("error", () => undefined);
    child.stdout.on("error", () => undefined);
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.on("error", () => undefined);

    const inbound = new PassThrough({ objectMode: true });
    const outbound = new PassThrough({ objectMode: true });
    const pendingBySynthetic = new Map<string, PendingQuestion>();
    let nativeSessionId: string | undefined;
    let newSessionRequestId: string | number | undefined;
    let closed = false;

    const writeToAgent = (message: AcpStreamMessage): boolean => {
      if (closed || !child.stdin.writable) return false;
      try {
        child.stdin.write(`${JSON.stringify(message)}\n`);
        return true;
      } catch {
        return false;
      }
    };

    const rejectQuestion = (
      requestId: string | number,
      code: number,
      message: string,
      nativeSession: string | undefined,
    ) => {
      writeToAgent({ jsonrpc: "2.0", id: requestId, error: { code, message } });
      options.hub.notify({
        nativeSessionId: nativeSession,
        severity: "error",
        title: "Grok question could not be delivered",
        description: message,
      });
    };

    const answerQuestion = (
      pending: PendingQuestion,
      response: ProviderPermissionResponse,
    ): DeliverResult => {
      if (pending.state === "answered") {
        return { delivered: false, reason: "The question was already answered." };
      }
      if (pending.state === "expired") {
        return {
          delivered: false,
          reason: "The question is no longer active; the answer was not delivered to Grok.",
        };
      }

      const answers =
        response.behavior === "allow"
          ? buildGrokQuestionAnswers(pending.questions, response.updatedInput?.answers)
          : null;
      pending.state = "answered";

      if (response.behavior === "deny") {
        const written = writeToAgent({
          jsonrpc: "2.0",
          id: pending.nativeRequestId,
          result: { outcome: "cancelled" },
        });
        return written
          ? { delivered: true }
          : { delivered: false, reason: "The Grok process is no longer available." };
      }

      if (answers === null) {
        const written = writeToAgent({
          jsonrpc: "2.0",
          id: pending.nativeRequestId,
          error: {
            code: -32602,
            message: "question answers must be an object keyed by question header",
          },
        });
        return written
          ? { delivered: false, reason: "The answer payload did not contain question answers." }
          : { delivered: false, reason: "The Grok process is no longer available." };
      }

      const written = writeToAgent({
        jsonrpc: "2.0",
        id: pending.nativeRequestId,
        result: { outcome: "accepted", answers, annotations: {} },
      });
      return written
        ? { delivered: true }
        : { delivered: false, reason: "The Grok process is no longer available." };
    };

    const expireQuestion = (pending: PendingQuestion, reason: string): void => {
      if (pending.state !== "pending") return;
      pending.state = "expired";
      writeToAgent({
        jsonrpc: "2.0",
        id: pending.nativeRequestId,
        error: { code: -32603, message: reason },
      });
    };

    const handleNativeQuestion = (message: Record<string, unknown>): void => {
      const requestId = message.id;
      if (typeof requestId !== "string" && typeof requestId !== "number") return;
      const parsed = parseGrokQuestionParams(message.params);
      if (!parsed.ok) {
        rejectQuestion(
          requestId,
          -32602,
          parsed.message,
          isRecord(message.params) ? readString(message.params.sessionId) : undefined,
        );
        return;
      }
      if (
        parsed.sessionId !== undefined &&
        nativeSessionId !== undefined &&
        parsed.sessionId !== nativeSessionId
      ) {
        rejectQuestion(
          requestId,
          -32602,
          "sessionId does not match this Grok session",
          parsed.sessionId,
        );
        return;
      }

      const syntheticId = options.hub.nextSyntheticId();
      const pending: PendingQuestion = {
        nativeRequestId: requestId,
        syntheticId,
        nativeSessionId: parsed.sessionId ?? nativeSessionId,
        questions: parsed.questions,
        state: "pending",
      };
      pendingBySynthetic.set(syntheticId, pending);

      const permissionId = `permission:${syntheticId}`;
      options.hub.register({
        permissionId,
        nativeSessionId: pending.nativeSessionId,
        questions: parsed.questions,
        isPending: () => pending.state === "pending",
        answer: (response) => answerQuestion(pending, response),
        expire: (reason) => expireQuestion(pending, reason),
      });

      inbound.write({
        jsonrpc: "2.0",
        id: syntheticId,
        method: "session/request_permission",
        params: {
          sessionId: pending.nativeSessionId ?? "unknown",
          toolCall: {
            toolCallId: syntheticId,
            title: questionTitle(parsed.questions),
            kind: "other",
            status: "pending",
            content: [],
            locations: [],
            rawInput: { questions: parsed.questions },
          },
          options: [{ optionId: ALLOW_OPTION_ID, name: "Answer", kind: "allow_once" }],
        },
      });
    };

    createInterface({ input: child.stdout }).on("line", (line) => {
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (!isRecord(message)) return;

      if (message.id !== undefined && !("method" in message)) {
        if (
          newSessionRequestId !== undefined &&
          String(message.id) === String(newSessionRequestId)
        ) {
          const sessionId = isRecord(message.result)
            ? readString(message.result.sessionId)
            : undefined;
          if (sessionId) nativeSessionId = sessionId;
          newSessionRequestId = undefined;
        }
      }

      if (
        "method" in message &&
        typeof message.method === "string" &&
        isGrokQuestionMethod(message.method) &&
        message.id !== undefined &&
        message.id !== null
      ) {
        handleNativeQuestion(message);
        return;
      }

      inbound.write(message);
    });

    outbound.on("data", (message: unknown) => {
      if (!isRecord(message)) return;
      if (
        message.id !== undefined &&
        !("method" in message) &&
        typeof message.id === "string" &&
        pendingBySynthetic.has(message.id)
      ) {
        const pending = pendingBySynthetic.get(message.id);
        pendingBySynthetic.delete(message.id);
        if (pending && pending.state === "pending") {
          expireQuestion(
            pending,
            "Question not delivered: the turn ended before it was answered.",
          );
          options.hub.notify({
            nativeSessionId: pending.nativeSessionId,
            severity: "warning",
            title: "Grok question not delivered",
            description:
              "The turn ended before the question was answered, so it was returned to Grok as a delivery error.",
          });
        }
        return;
      }

      if (
        "method" in message &&
        (message.method === "session/new" || message.method === "session/load")
      ) {
        if (message.method === "session/new") {
          if (typeof message.id === "string" || typeof message.id === "number") {
            newSessionRequestId = message.id;
          }
        } else {
          const sessionId = isRecord(message.params)
            ? readString(message.params.sessionId)
            : undefined;
          if (sessionId) nativeSessionId = sessionId;
        }
      }
      writeToAgent(message as AcpStreamMessage);
    });

    const close = () => {
      if (closed) return;
      closed = true;
      inbound.end();
      if (child.exitCode === null && !child.killed) child.kill();
    };

    child.once("close", () => {
      closed = true;
      inbound.end();
    });
    outbound.on("finish", () => {
      if (closed) return;
      closed = true;
      child.stdin.end();
    });
    inbound.on("close", close);

    return {
      readable: Readable.toWeb(inbound) as ReadableStream<AcpStreamMessage>,
      writable: Writable.toWeb(outbound) as WritableStream<AcpStreamMessage>,
    };
  };
}

export function wrapQuestionConnection(
  connection: ProviderConnection,
  hub: QuestionHub,
): ProviderConnection {
  const listeners = new Set<(event: ProviderEvent) => void>();
  const boundaryByNative = new Map<string, string>();
  const settled = new Set<string>();
  let noticeSequence = 0;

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

  hub.onNotice = (notice) => {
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

  connection.onEvent((event) => {
    if (event.type === "session.opened") {
      const nativeSessionId = readPersistenceSessionId(event.persistence);
      if (nativeSessionId) boundaryByNative.set(nativeSessionId, event.sessionId);
    }
    if (event.type === "session.permission_resolved") {
      settled.add(event.permissionId);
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
        hub.notify({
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
      const question = hub.find(event.request.id);
      if (question) {
        translated = {
          ...event,
          request: {
            ...event.request,
            kind: "question",
            name: "ask_user_question",
            title: questionTitle(question.questions),
            description: questionDetail(question.questions),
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
      if (input.type === "session.permission") {
        const question = hub.find(input.permissionId);
        if (question) {
          const delivery = question.answer(input.response);
          if (!delivery.delivered) {
            hub.notify({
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
      hub.clear();
      return connection.close();
    },
  };
}

function syntheticPermissionResponse(
  response: ProviderPermissionResponse,
): ProviderPermissionResponse {
  if (response.behavior === "allow") {
    return { behavior: "allow", selectedActionId: ALLOW_OPTION_ID };
  }
  return { behavior: "deny" };
}

function resolveLaunch(launch: ProviderLaunch | undefined): {
  command: string;
  args: string[];
  env: Record<string, string>;
} {
  if (launch) {
    return { command: launch.command, args: [...launch.args], env: { ...launch.env } };
  }
  return {
    command: "grok",
    args: ["agent", "stdio"],
    env: Object.fromEntries(
      Object.entries(process.env).filter(([, value]) => typeof value === "string"),
    ) as Record<string, string>,
  };
}

function readPersistenceSessionId(persistence: ProviderPersistence | undefined): string | undefined {
  if (!persistence || !isRecord(persistence.data)) return undefined;
  return readString(persistence.data.sessionId);
}

function parseOption(value: unknown): GrokQuestionOption | null {
  const label = readString(value);
  if (label !== undefined) return { label };
  if (!isRecord(value)) return null;
  const text =
    readString(value.label) ??
    readString(value.title) ??
    readString(value.name) ??
    readString(value.text);
  if (!text) return null;
  const description = readString(value.description);
  return description === undefined ? { label: text } : { label: text, description };
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
