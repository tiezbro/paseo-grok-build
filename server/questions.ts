import { createHash } from "node:crypto";

import type { AcpStreamMessage } from "@getpaseo/plugin/server/acp";
import type {
  ProviderCatalogOptions,
  ProviderConnection,
  ProviderEvent,
  ProviderPermissionResponse,
} from "@getpaseo/plugin/server/provider";

import type { AcpLaunchBridge, VendorRequest } from "./acp-launch-bridge.ts";

export const QUESTION_METHODS = [
  "_x.ai/ask_user_question",
  "x.ai/ask_user_question",
  "ask_user_question",
] as const;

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

export type DeliverResult = { delivered: true } | { delivered: false; reason: string };

export interface QuestionNotice {
  nativeSessionId: string | undefined;
  severity: "warning" | "error";
  title: string;
  description: string;
}

export interface QueuedQuestion {
  permissionId: string;
  vendorId: string;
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
  bridge: AcpLaunchBridge,
): ProviderConnection {
  const hub = new QuestionHub();
  const byVendor = new Map<string, QueuedQuestion>();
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
    if (closed) return;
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

  const expireForTransport = (vendorId: string) => {
    if (closed) return;
    const question = byVendor.get(vendorId);
    if (!question || settled.has(question.permissionId)) return;
    const sessionId = boundarySession(question.nativeSessionId);
    if (!sessionId) return;
    settled.add(question.permissionId);
    question.markExpired();
    emit({
      type: "session.permission_resolved",
      sessionId,
      permissionId: question.permissionId,
    });
    const reason = "The Grok transport disconnected before the question was answered.";
    notify({
      nativeSessionId: question.nativeSessionId,
      severity: "warning",
      title: "Grok question not delivered",
      description: reason,
    });
  };

  hub.onNotice = notify;
  bridge.onNotice((notice) =>
    notify({
      nativeSessionId: notice.sessionId,
      severity: notice.severity,
      title: notice.title,
      description: notice.description,
    }),
  );
  bridge.onProxyClosed(expireForTransport);
  bridge.onVendorRequest((request) => {
    if (!isQuestionMethod(request.method)) return;
    handleQuestionRequest(request, bridge, hub, byVendor, notify);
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
        question.markExpired();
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
      byVendor.clear();
      return connection.close();
    },
  };
}

function handleQuestionRequest(
  request: VendorRequest,
  bridge: AcpLaunchBridge,
  hub: QuestionHub,
  byVendor: Map<string, QueuedQuestion>,
  notify: (notice: QuestionNotice) => void,
): void {
  const parsed = parseGrokQuestionParams(request.params);
  if (!parsed.ok) {
    bridge.answer(request.vendorId, {
      error: { code: -32602, message: parsed.message },
    });
    notify({
      nativeSessionId: request.nativeSessionId,
      severity: "error",
      title: "Grok question could not be delivered",
      description: parsed.message,
    });
    return;
  }
  if (
    parsed.sessionId !== undefined &&
    request.nativeSessionId !== undefined &&
    parsed.sessionId !== request.nativeSessionId
  ) {
    const message = "sessionId does not match this Grok session";
    bridge.answer(request.vendorId, { error: { code: -32602, message } });
    notify({
      nativeSessionId: request.nativeSessionId,
      severity: "error",
      title: "Grok question could not be delivered",
      description: message,
    });
    return;
  }

  const nativeSessionId = request.nativeSessionId ?? parsed.sessionId;
  const permissionId = `permission:${request.vendorId}`;
  let state: "pending" | "answered" | "expired" = "pending";
  const question: QueuedQuestion = {
    permissionId,
    vendorId: request.vendorId,
    nativeSessionId,
    questions: parsed.questions,
    isPending: () => state === "pending",
    answer: (response) => {
      if (state === "answered") {
        return { delivered: false, reason: "The question was already answered." };
      }
      if (state === "expired") {
        return {
          delivered: false,
          reason: "The question is no longer active; the answer was not delivered to Grok.",
        };
      }
      const payload = buildNativeAnswer(parsed.questions, response);
      state = "answered";
      const sent = bridge.answer(request.vendorId, payload);
      if (!sent) {
        return { delivered: false, reason: "The Grok process is no longer available." };
      }
      return payload.error
        ? { delivered: false, reason: "The answer payload did not contain question answers." }
        : { delivered: true };
    },
    expire: (reason) => {
      if (state !== "pending") return;
      state = "expired";
      bridge.expire(request.vendorId, reason);
    },
    markExpired: () => {
      if (state === "pending") state = "expired";
    },
  };
  hub.register(question);
  byVendor.set(request.vendorId, question);

  const synthetic: AcpStreamMessage = {
    jsonrpc: "2.0",
    id: `grok-question-${request.vendorId}`,
    method: "session/request_permission",
    params: {
      sessionId: nativeSessionId ?? "unknown",
      toolCall: {
        toolCallId: request.vendorId,
        title: questionTitle(parsed.questions),
        kind: "other",
        status: "pending",
        content: [],
        locations: [],
        rawInput: { questions: parsed.questions },
      },
      options: [{ optionId: ALLOW_OPTION_ID, name: "Answer", kind: "allow_once" }],
    },
  };
  bridge.show(request.vendorId, synthetic);
}

function buildNativeAnswer(
  questions: readonly GrokQuestion[],
  response: ProviderPermissionResponse,
): { result?: unknown; error?: { code: number; message: string } } {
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
    return { behavior: "allow", selectedActionId: ALLOW_OPTION_ID };
  }
  return { behavior: "deny" };
}

function isQuestionMethod(method: string): boolean {
  return (QUESTION_METHODS as readonly string[]).includes(method);
}

type ParseQuestionsResult =
  | {
      ok: true;
      sessionId: string | undefined;
      questions: GrokQuestion[];
    }
  | { ok: false; message: string };

function parseGrokQuestionParams(params: unknown): ParseQuestionsResult {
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
    questions,
  };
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
