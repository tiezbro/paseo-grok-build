import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AcpStreamMessage } from "@getpaseo/plugin/server/acp";
import type { ProviderLaunch } from "@getpaseo/plugin/server/provider";

import { ACP_PROXY_SOURCE } from "./acp-proxy-source.ts";

export const CURRENT_SESSION_ID = "__paseo_current_session__";

export interface VendorRequest {
  vendorId: string;
  method: string;
  params: Record<string, unknown>;
  nativeSessionId: string | undefined;
}

export interface VendorNotice {
  sessionId: string | undefined;
  severity: "warning" | "error";
  title: string;
  description: string;
}

export interface VendorResponse {
  vendorId: string;
  message: AcpStreamMessage;
}

export interface VendorNotification {
  method: string;
  params: Record<string, unknown>;
  nativeSessionId: string | undefined;
}

export interface VendorAnswer {
  result?: unknown;
  error?: { code: number; message: string };
}

type Handler<T> = (value: T) => void;

function addHandler<T>(handlers: Set<Handler<T>>, handler: Handler<T>): () => void {
  handlers.add(handler);
  return () => handlers.delete(handler);
}

function emitHandlers<T>(handlers: Set<Handler<T>>, value: T): void {
  for (const handler of handlers) handler(value);
}

export interface AcpLaunchBridge {
  readonly launchWrap: true;
  readonly command: [string, ...string[]];
  providerLaunch(env: Record<string, string>): ProviderLaunch;
  onVendorRequest(handler: Handler<VendorRequest>): () => void;
  onResponse(handler: (vendorId: string, message: AcpStreamMessage) => void): () => void;
  onNotification(handler: Handler<VendorNotification>): () => void;
  onNotice(handler: Handler<VendorNotice>): () => void;
  onProxyClosed(handler: Handler<string>): () => void;
  show(vendorId: string, message: AcpStreamMessage): boolean;
  hold(vendorId: string): boolean;
  answer(vendorId: string, answer: VendorAnswer): boolean;
  expire(vendorId: string, reason: string): boolean;
  close(): Promise<void>;
}

class BridgeControl {
  private readonly sockets = new Map<string, Socket>();
  private readonly socketTokens = new Map<Socket, string>();
  private readonly vendorTokens = new Map<string, string>();
  private readonly server: Server;
  private readonly onMessage: (socket: Socket, message: Record<string, unknown>) => void;
  private readonly onProxyGone: (proxyToken: string) => void;

  private constructor(
    server: Server,
    onMessage: (socket: Socket, message: Record<string, unknown>) => void,
    onProxyGone: (proxyToken: string) => void,
  ) {
    this.server = server;
    this.onMessage = onMessage;
    this.onProxyGone = onProxyGone;
  }

  static async start(
    path: string,
    onMessage: (socket: Socket, message: Record<string, unknown>) => void,
    onProxyGone: (proxyToken: string) => void,
  ): Promise<BridgeControl> {
    const control = new BridgeControl(createServer(), onMessage, onProxyGone);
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

  writeToProxy(proxyToken: string, message: Record<string, unknown>): boolean {
    const socket = this.sockets.get(proxyToken);
    if (!socket || socket.destroyed) return false;
    try {
      socket.write(`${JSON.stringify(message)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  socketTokenFor(socket: Socket): string | undefined {
    return this.socketTokens.get(socket);
  }

  bindVendor(vendorId: string, proxyToken: string): void {
    this.vendorTokens.set(vendorId, proxyToken);
  }

  vendorProxy(vendorId: string): string | undefined {
    return this.vendorTokens.get(vendorId);
  }

  removeVendor(vendorId: string): void {
    this.vendorTokens.delete(vendorId);
  }

  async close(): Promise<void> {
    for (const socket of this.sockets.values()) socket.destroy();
    this.sockets.clear();
    this.socketTokens.clear();
    this.vendorTokens.clear();
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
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
      const token = this.socketTokens.get(socket);
      if (token) {
        this.sockets.delete(token);
        this.socketTokens.delete(socket);
        for (const [vendorId, vendorToken] of this.vendorTokens) {
          if (vendorToken === token) this.vendorTokens.delete(vendorId);
        }
        this.onProxyGone(token);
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
    if (typeof message !== "object" || message === null || Array.isArray(message)) return;
    const record = message as Record<string, unknown>;
    if (record.type === "hello") {
      const proxyToken = typeof record.proxyToken === "string" ? record.proxyToken : undefined;
      if (!proxyToken) return;
      this.sockets.set(proxyToken, socket);
      this.socketTokens.set(socket, proxyToken);
      return;
    }
    this.onMessage(socket, record);
  }
}

interface BridgeState {
  control: BridgeControl;
  vendorTokens: Map<string, string>;
  handlers: {
    vendor: Set<Handler<VendorRequest>>;
    response: Set<Handler<VendorResponse>>;
    notification: Set<Handler<VendorNotification>>;
    notice: Set<Handler<VendorNotice>>;
    closed: Set<Handler<string>>;
  };
}

export async function createAcpLaunchBridge(options: {
  launch: ProviderLaunch | undefined;
  methods: readonly string[];
}): Promise<AcpLaunchBridge> {
  const directory = await mkdtemp(join(tmpdir(), "paseo-grok-bridge-"));
  const launchPath = join(directory, "launch.json");
  const methodsPath = join(directory, "methods.json");
  const proxyPath = join(directory, "proxy.cjs");
  const native = options.launch ?? fallbackLaunch();
  const launchDescription = { command: native.command, args: [...native.args] };
  const controlPath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\paseo-grok-bridge-${randomUUID()}`
      : join(directory, "control.sock");
  const state: BridgeState = {
    control: undefined as unknown as BridgeControl,
    vendorTokens: new Map(),
    handlers: {
      vendor: new Set(),
      response: new Set(),
      notification: new Set(),
      notice: new Set(),
      closed: new Set(),
    },
  };
  const handleControlMessage = (socket: Socket, message: Record<string, unknown>): void => {
    const proxyToken = state.control.socketTokenFor(socket);
    if (!proxyToken) return;
    if (message.type === "vendor") {
      const vendorId = typeof message.vendorId === "string" ? message.vendorId : undefined;
      if (!vendorId) return;
      state.control.bindVendor(vendorId, proxyToken);
      state.vendorTokens.set(vendorId, proxyToken);
      emitHandlers(state.handlers.vendor, {
        vendorId,
        method: typeof message.method === "string" ? message.method : "",
        params: isRecord(message.params) ? message.params : {},
        nativeSessionId:
          typeof message.nativeSessionId === "string" ? message.nativeSessionId : undefined,
      });
      return;
    }
    if (message.type === "response") {
      const vendorId = typeof message.vendorId === "string" ? message.vendorId : undefined;
      if (!vendorId || !isRecord(message.message)) return;
      emitHandlers(state.handlers.response, {
        vendorId,
        message: message.message as AcpStreamMessage,
      });
      return;
    }
    if (message.type === "notification") {
      emitHandlers(state.handlers.notification, {
        method: typeof message.method === "string" ? message.method : "",
        params: isRecord(message.params) ? message.params : {},
        nativeSessionId:
          typeof message.nativeSessionId === "string" ? message.nativeSessionId : undefined,
      });
      return;
    }
    if (message.type === "notice") {
      emitHandlers(state.handlers.notice, {
        sessionId: typeof message.sessionId === "string" ? message.sessionId : undefined,
        severity: message.severity === "error" ? "error" : "warning",
        title: typeof message.title === "string" ? message.title : "Grok request",
        description: typeof message.description === "string" ? message.description : "",
      });
    }
  };
  const handleProxyGone = (proxyToken: string): void => {
    for (const [vendorId, token] of state.vendorTokens) {
      if (token !== proxyToken) continue;
      state.vendorTokens.delete(vendorId);
      emitHandlers(state.handlers.closed, vendorId);
    }
  };
  let started: BridgeControl | undefined;
  try {
    writeFileSync(launchPath, JSON.stringify(launchDescription), { mode: 0o600 });
    writeFileSync(methodsPath, JSON.stringify([...options.methods]), { mode: 0o600 });
    writeFileSync(proxyPath, ACP_PROXY_SOURCE, { mode: 0o600 });
    started = await BridgeControl.start(controlPath, handleControlMessage, handleProxyGone);
    state.control = started;
  } catch (error) {
    await started?.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
    throw error;
  }

  return {
    launchWrap: true,
    command: [process.execPath, proxyPath, controlPath, launchPath, methodsPath],
    providerLaunch(env) {
      return { command: process.execPath, args: [proxyPath, controlPath, launchPath, methodsPath], env };
    },
    onVendorRequest(handler) {
      return addHandler(state.handlers.vendor, handler);
    },
    onResponse(handler) {
      return addHandler(state.handlers.response, (value) =>
        handler(value.vendorId, value.message),
      );
    },
    onNotification(handler) {
      return addHandler(state.handlers.notification, handler);
    },
    onNotice(handler) {
      return addHandler(state.handlers.notice, handler);
    },
    onProxyClosed(handler) {
      return addHandler(state.handlers.closed, handler);
    },
    show(vendorId, message) {
      const proxyToken = state.control.vendorProxy(vendorId);
      if (!proxyToken) return false;
      return state.control.writeToProxy(proxyToken, {
        type: "show",
        vendorId,
        message,
      });
    },
    hold(vendorId) {
      const proxyToken = state.control.vendorProxy(vendorId);
      if (!proxyToken) return false;
      return state.control.writeToProxy(proxyToken, {
        type: "hold",
        vendorId,
      });
    },
    answer(vendorId, answer) {
      const proxyToken = state.control.vendorProxy(vendorId);
      if (!proxyToken) return false;
      const written = state.control.writeToProxy(proxyToken, {
        type: "answer",
        vendorId,
        ...answer,
      });
      if (written) {
        state.control.removeVendor(vendorId);
        state.vendorTokens.delete(vendorId);
      }
      return written;
    },
    expire(vendorId, reason) {
      const proxyToken = state.control.vendorProxy(vendorId);
      if (!proxyToken) return false;
      const written = state.control.writeToProxy(proxyToken, {
        type: "expire",
        vendorId,
        reason,
      });
      if (written) {
        state.control.removeVendor(vendorId);
        state.vendorTokens.delete(vendorId);
      }
      return written;
    },
    async close() {
      try {
        await state.control.close();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  };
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
