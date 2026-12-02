import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { AcpStreamMessage, AcpTransformer } from "@getpaseo/plugin/server/acp";
import type {
  ProviderConnection,
  ProviderEvent,
  ProviderInput,
  ProviderPermissionRequest,
  ProviderPermissionResponse,
} from "@getpaseo/plugin/server/provider";

import type { AcpLaunchBridge, VendorRequest } from "./acp-launch-bridge.ts";

export const MCP_ELICIT_METHODS = [
  "_x.ai/mcp/elicit",
  "x.ai/mcp/elicit",
] as const;
export const MCP_ELICIT_COMPLETE_METHODS = [
  "_x.ai/mcp/elicit_complete",
  "x.ai/mcp/elicit_complete",
] as const;
export const MCP_METHODS = MCP_ELICIT_METHODS;

const SUBMIT_OPTION_ID = "mcp-submit";
const DECLINE_OPTION_ID = "mcp-decline";
const SKIP_LABEL = "Skip";

type ElicitMode = "form" | "url";

interface ElicitField {
  key: string;
  title: string;
  question: string;
  required: boolean;
  kind: "string" | "number" | "integer" | "boolean" | "enum" | "multi-enum";
  enumValues: string[];
  enumLabels: string[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  format?: string;
}

interface PendingElicit {
  vendorId: string;
  nativeSessionId: string | undefined;
  serverName: string;
  message: string;
  mode: ElicitMode;
  url?: string;
  elicitationId?: string;
  requestedSchema?: JsonValue;
  fields: ElicitField[];
  round: number;
  state: "pending" | "answered" | "expired";
  permissionId?: string;
  invalidatedRound?: number;
  validationError?: string;
}

export interface McpPermissionView {
  questions: Array<{
    question: string;
    header: string;
    options: Array<{ label: string; description?: string }>;
    multiSelect: boolean;
    allowOther: boolean;
  }>;
}

export interface McpBridge {
  transformer: AcpTransformer;
  wrap(connection: ProviderConnection): ProviderConnection;
  close(): void;
}

type ParsedAnswer =
  | { ok: true; content: Record<string, unknown> | undefined }
  | { ok: false; message: string };

export function attachMcpBridge(bridge: AcpLaunchBridge): McpBridge {
  const pendingByVendor = new Map<string, PendingElicit>();
  const pendingByPermission = new Map<string, PendingElicit>();
  const settledPermissions = new Set<string>();
  const acceptedUrl = new Map<string, PendingElicit>();
  const boundaryByNative = new Map<string, string>();
  const listeners = new Set<(event: ProviderEvent) => void>();
  let noticeSequence = 0;
  let closed = false;

  const emit = (event: ProviderEvent): void => {
    if (closed) return;
    for (const listener of listeners) listener(event);
  };

  const boundarySession = (nativeSessionId: string | undefined): string | undefined => {
    if (nativeSessionId) return boundaryByNative.get(nativeSessionId);
    if (boundaryByNative.size === 1) return [...boundaryByNative.values()][0];
    return undefined;
  };

  const notify = (
    nativeSessionId: string | undefined,
    severity: "warning" | "error",
    title: string,
    description: string,
  ): void => {
    const sessionId = boundarySession(nativeSessionId);
    if (!sessionId) return;
    noticeSequence += 1;
    emit({
      type: "session.notice",
      sessionId,
      notice: {
        id: `grok-mcp-notice-${noticeSequence}`,
        severity,
        title,
        description,
      },
    });
  };

  const release = (pending: PendingElicit, state: "answered" | "expired"): void => {
    pending.state = state;
    pendingByVendor.delete(pending.vendorId);
    if (pending.permissionId) {
      settledPermissions.add(pending.permissionId);
      pendingByPermission.delete(pending.permissionId);
    }
  };

  const expire = (pending: PendingElicit, reason: string): void => {
    if (pending.state !== "pending") return;
    release(pending, "expired");
    bridge.expire(pending.vendorId, reason);
    const sessionId = boundarySession(pending.nativeSessionId);
    if (sessionId && pending.permissionId) {
      emit({
        type: "session.permission_resolved",
        sessionId,
        permissionId: pending.permissionId,
      });
    }
    notify(pending.nativeSessionId, "warning", "MCP request not delivered", reason);
  };

  const questionsFor = (pending: PendingElicit): McpPermissionView["questions"] =>
    pending.fields.map((field) => {
      const options = field.enumLabels.map((label, index) => ({
        label,
        description: field.enumValues[index],
      }));
      if (!field.required) {
        options.push({ label: SKIP_LABEL, description: "Leave this field unset" });
      }
      return {
        question: field.question,
        header: field.title,
        options,
        multiSelect: field.kind === "multi-enum",
        allowOther:
          field.kind === "string" ||
          field.kind === "number" ||
          field.kind === "integer",
      };
    });

  const showRound = (pending: PendingElicit, validationError?: string): boolean => {
    pending.round += 1;
    pending.validationError = validationError;
    const syntheticId = `mcp-elicit-${pending.vendorId}-${pending.round}`;
    const permissionId = `permission:${syntheticId}`;
    pending.permissionId = permissionId;
    pendingByPermission.set(permissionId, pending);
    const questions = questionsFor(pending);
    const synthetic: AcpStreamMessage = {
      jsonrpc: "2.0",
      id: syntheticId,
      method: "session/request_permission",
      params: {
        sessionId: pending.nativeSessionId ?? "unknown",
        toolCall: {
          toolCallId: syntheticId,
          title: `${pending.serverName}: ${pending.message}`,
          kind: "other",
          status: "pending",
          content: [],
          locations: [],
          rawInput: toJson({
            questions,
            serverName: pending.serverName,
            mode: pending.mode,
            message: pending.message,
            round: pending.round,
          }),
        },
        options: [
          {
            optionId: SUBMIT_OPTION_ID,
            name: pending.mode === "url" ? "Continue" : "Submit",
            kind: "allow_once",
          },
          { optionId: DECLINE_OPTION_ID, name: "Decline", kind: "reject_once" },
        ],
      },
    };
    if (bridge.show(pending.vendorId, synthetic)) return true;
    release(pending, "expired");
    bridge.answer(pending.vendorId, {
      error: { code: -32603, message: "The Grok process is no longer available." },
    });
    notify(
      pending.nativeSessionId,
      "error",
      "MCP request could not be delivered",
      "The Grok process is no longer available.",
    );
    return false;
  };

  const startElicit = (request: VendorRequest): void => {
    const parsed = parseElicitRequest(request.params);
    if (!parsed.ok) {
      bridge.answer(request.vendorId, { error: { code: -32602, message: parsed.message } });
      notify(
        request.nativeSessionId,
        "error",
        "MCP request could not be delivered",
        parsed.message,
      );
      return;
    }
    if (
      parsed.sessionId !== undefined &&
      request.nativeSessionId !== undefined &&
      parsed.sessionId !== request.nativeSessionId
    ) {
      const message = "sessionId does not match this Grok session";
      bridge.answer(request.vendorId, { error: { code: -32602, message } });
      notify(request.nativeSessionId, "error", "MCP request could not be delivered", message);
      return;
    }
    const pending: PendingElicit = {
      vendorId: request.vendorId,
      nativeSessionId: request.nativeSessionId ?? parsed.sessionId,
      serverName: parsed.serverName,
      message: parsed.message,
      mode: parsed.mode,
      url: parsed.url,
      elicitationId: parsed.elicitationId,
      requestedSchema: parsed.requestedSchema,
      fields: parsed.fields,
      round: 0,
      state: "pending",
    };
    pendingByVendor.set(pending.vendorId, pending);
    showRound(pending);
  };

  const settleElicit = (
    pending: PendingElicit,
    response: ProviderPermissionResponse,
  ): ParsedAnswer => {
    if (response.behavior === "deny") {
      const outcome = response.interrupt ? "cancel" : "decline";
      release(pending, "answered");
      if (!bridge.answer(pending.vendorId, { result: { outcome } })) {
        return { ok: false, message: "The Grok process is no longer available." };
      }
      return { ok: true, content: undefined };
    }
    if (pending.mode === "url") {
      release(pending, "answered");
      if (pending.elicitationId) {
        acceptedUrl.set(`${pending.nativeSessionId ?? ""}:${pending.elicitationId}`, pending);
      }
      if (!bridge.answer(pending.vendorId, { result: { outcome: "accept" } })) {
        return { ok: false, message: "The Grok process is no longer available." };
      }
      return { ok: true, content: undefined };
    }
    const answers = isRecord(response.updatedInput)
      ? response.updatedInput.answers
      : undefined;
    const parsed = buildElicitationContent(pending.fields, answers);
    if (!parsed.ok) return parsed;
    release(pending, "answered");
    if (
      !bridge.answer(pending.vendorId, {
        result: {
          outcome: "accept",
          ...(parsed.content === undefined ? {} : { content: parsed.content }),
        },
      })
    ) {
      return { ok: false, message: "The Grok process is no longer available." };
    }
    return parsed;
  };

  bridge.onVendorRequest((request) => {
    if (!(MCP_ELICIT_METHODS as readonly string[]).includes(request.method)) return;
    startElicit(request);
  });

  const transformer: AcpTransformer = {
    notification({ method, params }) {
      if ((MCP_ELICIT_COMPLETE_METHODS as readonly string[]).includes(method)) {
        const completed = completeElicitation(params);
        if (completed) return completed;
      }
      return null;
    },
  };

  function completeElicitation(params: unknown): {
    type: "notice";
    notice: {
      id: string;
      severity: "info";
      title: string;
      description: string;
    };
  } | null {
    if (!isRecord(params)) return null;
    const elicitationId = readString(params.elicitationId);
    const nativeSessionId = readString(params.sessionId);
    if (!elicitationId) return null;
    const candidates = [
      ...pendingByVendor.values(),
      ...acceptedUrl.values(),
    ];
    for (const pending of candidates) {
      if (pending.mode !== "url" || pending.elicitationId !== elicitationId) continue;
      if (
        nativeSessionId &&
        pending.nativeSessionId &&
        nativeSessionId !== pending.nativeSessionId
      ) {
        continue;
      }
      acceptedUrl.delete(`${pending.nativeSessionId ?? ""}:${elicitationId}`);
      noticeSequence += 1;
      return {
        type: "notice",
        notice: {
          id: `grok-mcp-notice-${noticeSequence}`,
          severity: "info",
          title: "MCP authorization completed",
          description: `${pending.serverName} finished its browser step.`,
        },
      };
    }
    return null;
  }

  return {
    transformer,
    wrap(connection) {
      const translate = (event: ProviderEvent): ProviderEvent => {
        if (event.type === "session.opened") {
          const nativeSessionId = readPersistenceSessionId(event.persistence);
          if (nativeSessionId) boundaryByNative.set(nativeSessionId, event.sessionId);
        }
        if (event.type === "session.permission") {
          const pending = pendingByPermission.get(event.request.id);
          if (pending && pending.state === "pending") {
            return {
              ...event,
              request: permissionRequestFor(event.request, pending),
            };
          }
        }
        if (event.type === "session.permission_resolved") {
          const pending = pendingByPermission.get(event.permissionId);
          if (pending) {
            if (pending.state === "pending" && pending.invalidatedRound !== pending.round) {
              expire(pending, "The turn ended before the MCP request was answered.");
            } else if (pending.state !== "pending") {
              pendingByPermission.delete(event.permissionId);
            }
          }
        }
        if (event.type === "session.runtime_failed" || event.type === "session.closed") {
          for (const pending of [...pendingByVendor.values()]) {
            if (pending.state !== "pending") continue;
            if (boundarySession(pending.nativeSessionId) !== event.sessionId) continue;
            expire(
              pending,
              "The Grok transport disconnected before the MCP request was answered.",
            );
          }
        }
        return event;
      };

      return {
        version: connection.version,
        capabilities: connection.capabilities,
        async send(input: ProviderInput) {
          if (input.type === "session.permission") {
            const pending = pendingByPermission.get(input.permissionId);
            if (pending) {
              const expectedSession = boundarySession(pending.nativeSessionId);
              if (input.sessionId !== expectedSession) {
                notify(
                  pending.nativeSessionId,
                  "warning",
                  "MCP form answer rejected",
                  "The answer belongs to another session; the form is still waiting.",
                );
                return;
              }
              if (pending.state !== "pending") {
                notify(
                  pending.nativeSessionId,
                  "warning",
                  "MCP form answer ignored",
                  "The form is no longer active; the answer was not delivered.",
                );
                return;
              }
              const result = settleElicit(pending, input.response);
              if (!result.ok) {
                bridge.hold(pending.vendorId);
                settledPermissions.add(input.permissionId);
                pendingByPermission.delete(input.permissionId);
                await connection.send({
                  ...input,
                  response: syntheticPermissionResponse(input.response),
                });
                showRound(pending, result.message);
                notify(
                  pending.nativeSessionId,
                  "warning",
                  "MCP form needs another answer",
                  result.message,
                );
                return;
              }
              await connection.send({
                ...input,
                response: syntheticPermissionResponse(input.response),
              });
              return;
            }
            if (settledPermissions.has(input.permissionId)) {
              notify(
                undefined,
                "warning",
                "MCP form answer ignored",
                "The form is no longer active; the answer was not delivered.",
              );
              return;
            }
          }
          if (input.type === "session.interrupt" || input.type === "session.prompt") {
            for (const pending of [...pendingByVendor.values()]) {
              if (pending.state !== "pending") continue;
              if (boundarySession(pending.nativeSessionId) !== input.sessionId) continue;
              expire(
                pending,
                "The turn ended before the MCP request was answered.",
              );
            }
          }
          await connection.send(input);
        },
        onEvent(listener) {
          const wrapped = (event: ProviderEvent) => listener(translate(event));
          listeners.add(wrapped);
          const unsubscribe = connection.onEvent(wrapped);
          return () => {
            listeners.delete(wrapped);
            unsubscribe();
          };
        },
        close() {
          closed = true;
          for (const pending of pendingByVendor.values()) {
            pending.state = "expired";
          }
          pendingByVendor.clear();
          pendingByPermission.clear();
          settledPermissions.clear();
          acceptedUrl.clear();
          listeners.clear();
          return connection.close();
        },
      };
    },
    close() {
      closed = true;
      for (const pending of pendingByVendor.values()) {
        pending.state = "expired";
      }
      pendingByVendor.clear();
      pendingByPermission.clear();
      settledPermissions.clear();
      acceptedUrl.clear();
      listeners.clear();
    },
  };
}

function permissionRequestFor(
  request: ProviderPermissionRequest,
  pending: PendingElicit,
): ProviderPermissionRequest {
  const questions = pending.fields.map((field) => {
    const options = field.enumLabels.map((label, index) => ({
      label,
      ...(field.enumValues[index] ? { description: field.enumValues[index] } : {}),
    }));
    if (!field.required) options.push({ label: SKIP_LABEL });
    return {
      question: field.question,
      header: field.title,
      options,
      multiSelect: field.kind === "multi-enum",
      allowOther:
        field.kind === "string" || field.kind === "number" || field.kind === "integer",
    };
  });
  return {
    ...request,
    name: pending.mode === "url" ? "mcp_auth" : "mcp_elicit",
    kind: "question",
    title: `${pending.serverName}: ${pending.message}`,
    description: describePending(pending),
    input: toJsonRecord({
      questions,
      serverName: pending.serverName,
      mode: pending.mode,
      message: pending.message,
      round: pending.round,
      ...(pending.url ? { url: pending.url } : {}),
      ...(pending.elicitationId ? { elicitationId: pending.elicitationId } : {}),
      ...(pending.requestedSchema ? { requestedSchema: pending.requestedSchema } : {}),
      ...(pending.validationError ? { validationError: pending.validationError } : {}),
    }),
    metadata: toJsonRecord({
      mcp: {
        serverName: pending.serverName,
        mode: pending.mode,
        round: pending.round,
        ...(pending.elicitationId ? { elicitationId: pending.elicitationId } : {}),
      },
    }),
    actions: [],
  };
}

function describePending(pending: PendingElicit): string {
  const lines: string[] = [];
  if (pending.validationError) lines.push(`Not submitted: ${pending.validationError}`);
  if (pending.mode === "url") {
    if (pending.url) lines.push(pending.url);
    return lines.join("\n");
  }
  if (pending.fields.length === 0) lines.push("No form fields were requested.");
  else {
    lines.push(
      pending.fields
        .map((field) => {
          const required = field.required ? "required" : "optional";
          const choices =
            field.enumLabels.length > 0 ? ` (${field.enumLabels.join(" / ")})` : "";
          return `${field.title}: ${field.kind} ${required}${choices}`;
        })
        .join("\n"),
    );
  }
  return lines.join("\n");
}

type ParseElicitResult =
  | {
      ok: true;
      sessionId: string | undefined;
      serverName: string;
      message: string;
      mode: ElicitMode;
      url?: string;
      elicitationId?: string;
      requestedSchema?: JsonValue;
      fields: ElicitField[];
    }
  | { ok: false; message: string };

function parseElicitRequest(params: unknown): ParseElicitResult {
  if (!isRecord(params)) return { ok: false, message: "MCP elicitation params must be an object" };
  const sessionId = readString(params.sessionId);
  const serverName = readString(params.serverName);
  const message = readString(params.message);
  if (!serverName) return { ok: false, message: "serverName is required" };
  if (!message) return { ok: false, message: "message is required" };
  const mode = params.mode === "url" ? "url" : "form";
  if (mode === "url") {
    const url = readString(params.url);
    const elicitationId = readString(params.elicitationId);
    if (!url) return { ok: false, message: "url is required for URL elicitation" };
    if (!elicitationId) {
      return { ok: false, message: "elicitationId is required for URL elicitation" };
    }
    return { ok: true, sessionId, serverName, message, mode, url, elicitationId, fields: [] };
  }
  const schema = params.requestedSchema;
  const parsed = schema === undefined ? { fields: [] as ElicitField[] } : parseSchema(schema);
  if ("error" in parsed) return { ok: false, message: parsed.error };
  return {
    ok: true,
    sessionId,
    serverName,
    message,
    mode,
    requestedSchema: toJson(schema),
    fields: parsed.fields,
  };
}

function parseSchema(
  raw: unknown,
): { fields: ElicitField[] } | { error: string } {
  if (!isRecord(raw)) return { error: "requestedSchema must be an object" };
  const properties = raw.properties;
  if (properties === undefined) return { fields: [] };
  if (!isRecord(properties)) return { error: "requestedSchema.properties must be an object" };
  const required = new Set(
    Array.isArray(raw.required)
      ? raw.required.filter((value): value is string => typeof value === "string")
      : [],
  );
  const fields: ElicitField[] = [];
  for (const [key, value] of Object.entries(properties)) {
    if (!isRecord(value)) return { error: `schema property ${key} must be an object` };
    const field = parseField(key, value, required.has(key));
    if ("error" in field) return { error: field.error };
    fields.push(field.field);
  }
  return { fields };
}

function parseField(
  key: string,
  raw: Record<string, unknown>,
  required: boolean,
): { field: ElicitField } | { error: string } {
  const title = readString(raw.title) ?? key;
  const description = readString(raw.description);
  const question = description ? `${title}: ${description}` : title;
  const base = {
    key,
    title,
    question,
    required,
    ...(readNumber(raw.minLength) !== undefined ? { minLength: readNumber(raw.minLength) } : {}),
    ...(readNumber(raw.maxLength) !== undefined ? { maxLength: readNumber(raw.maxLength) } : {}),
    ...(readNumber(raw.minimum) !== undefined ? { minimum: readNumber(raw.minimum) } : {}),
    ...(readNumber(raw.maximum) !== undefined ? { maximum: readNumber(raw.maximum) } : {}),
    ...(readNumber(raw.minItems) !== undefined ? { minItems: readNumber(raw.minItems) } : {}),
    ...(readNumber(raw.maxItems) !== undefined ? { maxItems: readNumber(raw.maxItems) } : {}),
    ...(readString(raw.format) !== undefined ? { format: readString(raw.format) } : {}),
  };
  if (raw.type === "boolean") {
    return { field: { ...base, kind: "boolean", enumValues: [], enumLabels: [] } };
  }
  if (raw.type === "number" || raw.type === "integer") {
    return {
      field: {
        ...base,
        kind: raw.type,
        enumValues: [],
        enumLabels: [],
      },
    };
  }
  if (raw.type === "string") {
    const choices = readEnumChoices(raw);
    if (choices) {
      return {
        field: { ...base, kind: "enum", enumValues: choices.values, enumLabels: choices.labels },
      };
    }
    return { field: { ...base, kind: "string", enumValues: [], enumLabels: [] } };
  }
  if (raw.type === "array") {
    const items = raw.items;
    if (!isRecord(items)) return { error: `schema property ${key} has no array items` };
    const choices = readEnumChoices(items);
    if (!choices) return { error: `schema property ${key} must be an enum array` };
    return {
      field: {
        ...base,
        kind: "multi-enum",
        enumValues: choices.values,
        enumLabels: choices.labels,
      },
    };
  }
  return { error: `schema property ${key} has unsupported type ${String(raw.type)}` };
}

function readEnumChoices(
  raw: Record<string, unknown>,
): { values: string[]; labels: string[] } | null {
  if (Array.isArray(raw.enum)) {
    const values = raw.enum.filter((value): value is string => typeof value === "string");
    if (values.length !== raw.enum.length) return null;
    const names = Array.isArray(raw.enumNames)
      ? raw.enumNames.filter((value): value is string => typeof value === "string")
      : [];
    return {
      values,
      labels: values.map((value, index) => names[index] ?? value),
    };
  }
  if (Array.isArray(raw.oneOf)) {
    const values: string[] = [];
    const labels: string[] = [];
    for (const item of raw.oneOf) {
      if (!isRecord(item) || typeof item.const !== "string") return null;
      values.push(item.const);
      labels.push(readString(item.title) ?? item.const);
    }
    if (values.length === 0) return null;
    return { values, labels };
  }
  return null;
}

function buildElicitationContent(
  fields: readonly ElicitField[],
  rawAnswers: unknown,
): ParsedAnswer {
  if (fields.length === 0) return { ok: true, content: {} };
  if (rawAnswers !== undefined && !isRecord(rawAnswers)) {
    return { ok: false, message: "answers must be an object keyed by field" };
  }
  const answers = isRecord(rawAnswers) ? rawAnswers : {};
  const content: Record<string, unknown> = {};
  const errors: string[] = [];
  for (const field of fields) {
    const raw = lookupAnswer(answers, field);
    if (isSkip(raw)) {
      if (field.required) errors.push(`${field.title} is required`);
      continue;
    }
    if (raw === undefined) {
      if (field.required) errors.push(`${field.title} is required`);
      continue;
    }
    const parsed = parseAnswer(field, raw);
    if (!parsed.ok) {
      errors.push(parsed.message);
      continue;
    }
    content[field.key] = parsed.value;
  }
  if (errors.length > 0) return { ok: false, message: errors.join("; ") };
  return { ok: true, content };
}

function lookupAnswer(
  answers: Record<string, unknown>,
  field: ElicitField,
): unknown {
  return answers[field.title] ?? answers[field.key] ?? answers[field.question];
}

function isSkip(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value !== "string") return false;
  const text = value.trim().toLowerCase();
  return text === "" || text === "skip" || text === "(unset)" || text === "not set";
}

type FieldAnswer = { ok: true; value: unknown } | { ok: false; message: string };

function parseAnswer(field: ElicitField, raw: unknown): FieldAnswer {
  if (field.kind === "boolean") {
    if (typeof raw === "boolean") return { ok: true, value: raw };
    if (typeof raw === "string") {
      const text = raw.trim().toLowerCase();
      if (["true", "yes", "y", "1", "on", "confirm"].includes(text)) {
        return { ok: true, value: true };
      }
      if (["false", "no", "n", "0", "off"].includes(text)) {
        return { ok: true, value: false };
      }
    }
    return { ok: false, message: `${field.title} must be yes or no` };
  }
  if (field.kind === "number" || field.kind === "integer") {
    const value =
      typeof raw === "number"
        ? raw
        : typeof raw === "string" && raw.trim() !== ""
          ? Number(raw)
          : Number.NaN;
    if (!Number.isFinite(value)) {
      return { ok: false, message: `${field.title} must be a number` };
    }
    if (field.kind === "integer" && !Number.isInteger(value)) {
      return { ok: false, message: `${field.title} must be a whole number` };
    }
    if (field.minimum !== undefined && value < field.minimum) {
      return { ok: false, message: `${field.title} must be at least ${field.minimum}` };
    }
    if (field.maximum !== undefined && value > field.maximum) {
      return { ok: false, message: `${field.title} must be at most ${field.maximum}` };
    }
    return { ok: true, value };
  }
  if (field.kind === "multi-enum") {
    const rawValues = Array.isArray(raw)
      ? raw
      : typeof raw === "string"
        ? raw.split(",")
        : null;
    if (!rawValues) return { ok: false, message: `${field.title} must be a list` };
    const values: string[] = [];
    for (const candidate of rawValues) {
      if (typeof candidate !== "string") {
        return { ok: false, message: `${field.title} choices must be text` };
      }
      const normalized = normalizeChoice(candidate, field);
      if (normalized === null) {
        return {
          ok: false,
          message: `${field.title} must be one of ${field.enumLabels.join(", ")}`,
        };
      }
      if (!values.includes(normalized)) values.push(normalized);
    }
    if (field.minItems !== undefined && values.length < field.minItems) {
      return { ok: false, message: `${field.title} needs at least ${field.minItems} choices` };
    }
    if (field.maxItems !== undefined && values.length > field.maxItems) {
      return { ok: false, message: `${field.title} allows at most ${field.maxItems} choices` };
    }
    return { ok: true, value: values };
  }
  if (typeof raw !== "string") {
    return { ok: false, message: `${field.title} must be text` };
  }
  const value = raw;
  if (field.kind === "enum") {
    const normalized = normalizeChoice(value, field);
    if (normalized === null) {
      return {
        ok: false,
        message: `${field.title} must be one of ${field.enumLabels.join(", ")}`,
      };
    }
    return { ok: true, value: normalized };
  }
  if (field.minLength !== undefined && value.trim().length < field.minLength) {
    return {
      ok: false,
      message: `${field.title} must be at least ${field.minLength} characters`,
    };
  }
  if (field.maxLength !== undefined && value.length > field.maxLength) {
    return {
      ok: false,
      message: `${field.title} must be at most ${field.maxLength} characters`,
    };
  }
  if (field.format && !validFormat(value, field.format)) {
    return { ok: false, message: `${field.title} is not a valid ${field.format}` };
  }
  return { ok: true, value };
}

function normalizeChoice(value: string, field: ElicitField): string | null {
  const text = value.trim();
  const byValue = field.enumValues.find((candidate) => candidate === text);
  if (byValue !== undefined) return byValue;
  const index = field.enumLabels.findIndex(
    (label) => label.trim().toLowerCase() === text.toLowerCase(),
  );
  return index >= 0 ? field.enumValues[index] ?? null : null;
}

function validFormat(value: string, format: string): boolean {
  if (format === "email") return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
  if (format === "uri") {
    try {
      const parsed = new URL(value);
      return Boolean(parsed.protocol && parsed.hostname);
    } catch {
      return false;
    }
  }
  if (format === "date") return /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (format === "date-time") return !Number.isNaN(Date.parse(value));
  return true;
}

function syntheticPermissionResponse(
  response: ProviderPermissionResponse,
): ProviderPermissionResponse {
  if (response.behavior === "allow") {
    return { behavior: "allow", selectedActionId: SUBMIT_OPTION_ID };
  }
  return {
    behavior: "deny",
    ...(response.interrupt ? { interrupt: true } : {}),
    selectedActionId: DECLINE_OPTION_ID,
  };
}

function readPersistenceSessionId(persistence: unknown): string | undefined {
  if (!isRecord(persistence) || !isRecord(persistence.data)) return undefined;
  return readString(persistence.data.sessionId);
}

function toJson(value: unknown): JsonValue {
  return value as JsonValue;
}

function toJsonRecord(value: Record<string, unknown>): Readonly<Record<string, JsonValue>> {
  return value as Readonly<Record<string, JsonValue>>;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
