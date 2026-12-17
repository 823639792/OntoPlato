import { access } from "node:fs/promises";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { z } from "zod";
import type {
  RuntimeImage, RuntimeMessage, RuntimeText, RuntimeToolDisplay,
} from "@ontomato/contracts/agent-runtime-messages";
import type { RuntimeJsonObject } from "@ontomato/contracts/agent-runtime-values";
import {
  sortToolDeclarations,
  type HarnessOpenRequest, type HarnessPlugin, type HarnessProcess, type HarnessSession, type HarnessSteerResult,
  type HarnessToolCallResult, type HarnessTurnInput, type HarnessTurnRequest, type HarnessTurnResult,
} from "../contract";
import { PiEvents } from "./events";
import { PiTransport, deferred, type PiBridgeFrame, type PiRpcFrame } from "./transport";
import { piProgram } from "../../native-paths";

const program = piProgram();
const text = (value: string): RuntimeText => ({ type: "text", text: value });

function notification(message: Extract<RuntimeMessage, { role: "notification" }>) {
  return `[Agent notification: ${JSON.stringify({
    kind: message.kind, source: message.source, replyTo: message.replyTo, selectedOption: message.selectedOption,
    answerId: message.answerId, outcome: message.outcome,
  })}]\n${message.content}${message.defaultAssumption ? `\nDefault assumption: ${message.defaultAssumption}` : ""}`;
}

function inputContent(input: HarnessTurnInput): (RuntimeText | RuntimeImage)[] {
  const message = input.message;
  const context = input.context ? [text(input.context)] : [];
  if (message.role === "notification") return [...context, text(notification(message))];
  if (message.role !== "user") throw new Error(`Invalid PI input role ${message.role}`);
  return [...context, ...(typeof message.content === "string" ? [text(message.content)] : message.content)];
}

/** PI's own tools: `bash` runs a command line, `write` and `edit` change one file, everything else shows as it is. */
export function describePiTool(name: string, args: RuntimeJsonObject): RuntimeToolDisplay {
  if (name === "bash" && typeof args.command === "string") return { kind: "command", command: args.command };
  if ((name === "write" || name === "edit") && typeof args.path === "string") return { kind: "file_change", paths: [args.path] };
  return { kind: "other" };
}

type BridgeRequest = Extract<PiBridgeFrame, { type: "request" }>;
type ToolCall = Extract<BridgeRequest, { method: "invoke" }>["data"];

interface ActiveTurn {
  readonly host: HarnessTurnRequest["host"];
  readonly events: PiEvents;
  readonly abort: AbortController;
  readonly done: ReturnType<typeof deferred<HarnessTurnResult>>;
  readonly invokes: Map<number, { controller: AbortController; done: Promise<void> }>;
  readonly steer: Map<string, boolean>;
  readonly started: Promise<{ success: boolean; error?: string }>;
  toolError?: string;
  interrupt?: Promise<void>;
  accepting: boolean;
  order: Promise<void>;
}

class PiSession implements HarnessSession {
  private active?: ActiveTurn;

  constructor(
    readonly engineRef: string,
    private readonly process: HarnessProcess,
    private readonly transport: PiTransport,
    private readonly cleanup?: () => void,
  ) {}

  async startTurn(turn: HarnessTurnRequest): Promise<HarnessTurnResult> {
    if (this.active) throw new Error("PI already has an active turn");
    const content = [...(turn.context ? [text(turn.context)] : []), ...inputContent(turn.input)];
    const started = this.transport.rpc("prompt", {
      message: JSON.stringify({ type: "startTurn", ids: [turn.input.id], content }),
    });
    const active: ActiveTurn = {
      host: turn.host, events: new PiEvents(fact => turn.host.emit(fact)), abort: new AbortController(),
      invokes: new Map(), steer: new Map(), started, accepting: true, order: Promise.resolve(), done: deferred(),
    };
    this.active = active;
    const exited = () => {
      void this.failed(active, this.transport.exited.reason.message).then(active.done.resolve, active.done.reject);
    };
    this.transport.exited.addEventListener("abort", exited, { once: true });
    try {
      const response = await started;
      if (!response.success) return this.failed(active, response.error ?? "PI rejected the prompt");
      return await active.done.promise;
    } catch (error) {
      return await this.failed(active, error instanceof Error ? error.message : String(error));
    } finally {
      this.transport.exited.removeEventListener("abort", exited);
      this.active = undefined;
    }
  }

  private async failed(active: ActiveTurn, errorMessage: string): Promise<HarnessTurnResult> {
    active.accepting = false;
    const aborted = active.interrupt !== undefined;
    active.abort.abort();
    await this.waitForInvocations(active);
    await active.order.catch(error => {
      errorMessage = error instanceof Error ? error.message : String(error);
    });
    return { stopReason: aborted ? "aborted" : "error", errorMessage };
  }

  async steer(input: HarnessTurnInput): Promise<HarnessSteerResult> {
    const active = this.active;
    const ended = { accepted: false, reason: "PI turn has ended" } as const;
    if (!active?.accepting || !(await active.started).success || !active.accepting) return ended;
    const response = await this.transport.rpc("steer", {
      message: JSON.stringify({ type: "steer", id: input.id, content: inputContent(input) }),
    });
    const accepted = active.steer.get(input.id);
    active.steer.delete(input.id);
    if (!response.success) return { accepted: false, reason: response.error ?? "PI refused the input" };
    return accepted ? { accepted: true } : ended;
  }

  async interrupt() {
    const active = this.active;
    if (!active) return;
    active.interrupt ??= (async () => {
      active.accepting = false;
      if (!(await active.started).success) return;
      const queue = await this.transport.rpc("clear_queue");
      if (!queue.success) throw new Error(queue.error);
      const response = await this.transport.rpc("abort");
      if (!response.success) throw new Error(response.error);
    })();
    await active.interrupt;
    await active.done.promise;
  }

  async close() {
    try {
      this.process.stdin.end();
      await this.process.exited;
    } finally {
      this.cleanup?.();
    }
  }

  private ordered(active: ActiveTurn, operation: () => Promise<void>) {
    active.order = active.order.then(operation);
    void active.order.catch(error => this.transport.fail(error));
    return active.order;
  }

  onRpc(frame: PiRpcFrame) {
    const active = this.active;
    if (!active) return;
    if (frame.type === "agent_settled") {
      active.accepting = false;
      const { aborted } = z.object({ aborted: z.boolean() }).parse(frame);
      void this.ordered(active, async () => {
        if (active.interrupt) await active.interrupt;
        await this.waitForInvocations(active);
        active.done.resolve(active.toolError && !active.interrupt
          ? { stopReason: "error", errorMessage: active.toolError }
          : active.events.terminal(aborted || active.interrupt !== undefined));
      });
    } else {
      void this.ordered(active, () => active.events.detail(frame));
    }
  }

  onFrame(frame: PiBridgeFrame) {
    const active = this.active;
    if (!active) throw new Error("PI bridge request outside a turn");
    if (frame.type === "cancel") {
      active.invokes.get(frame.id)?.controller.abort();
    } else if (frame.method === "invoke") {
      this.invoke(active, frame.id, frame.data);
    } else {
      void this.ordered(active, async () => {
        const data = await this.handle(active, frame);
        this.transport.send({ type: "response", id: frame.id, data });
      });
    }
  }

  private async handle(active: ActiveTurn, request: Exclude<BridgeRequest, { method: "invoke" }>) {
    const { host } = active;
    switch (request.method) {
      case "event":
        await active.events.event(request.data);
        break;
      case "consume":
        for (const inputId of request.data) await host.emit({ type: "input_consumed", inputId });
        break;
      case "steer":
        active.steer.set(request.data.id, request.data.accepted);
        break;
      case "toolStart":
        await host.emit({ type: "tool_start", ...request.data });
        return { allowed: active.interrupt === undefined };
      case "toolUpdate":
        await host.emit({ type: "tool_update", ...request.data });
        break;
      case "toolEnd": {
        const { toolCallId, isError, result } = request.data;
        // No result: the call stays open and the runtime records its outcome as unknown.
        if (isError !== null) await host.emit({ type: "tool_end", toolCallId, isError, result });
        return { abort: active.interrupt !== undefined };
      }
    }
  }

  private invoke(active: ActiveTurn, id: number, call: ToolCall) {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, active.abort.signal]);
    const done = (async () => {
      let data: HarnessToolCallResult | null;
      try {
        signal.throwIfAborted();
        data = await active.host.invokeTool({
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          args: call.args,
          signal,
          onUpdate: update => this.transport.send({ type: "progress", id, update }),
        });
      } catch (error) {
        data = null;
        if (!signal.aborted) active.toolError = error instanceof Error ? error.message : String(error);
      }
      this.transport.send({ type: "response", id, data });
    })().finally(() => active.invokes.delete(id));
    active.invokes.set(id, { controller, done });
  }

  private async waitForInvocations(active: ActiveTurn) {
    await Promise.all([...active.invokes.values()].map(invoke => invoke.done));
  }
}

const BRIDGE_TIMEOUT_MS = 30_000;
const INIT_TIMEOUT_MS = 30_000;

function withTimeout<T>(operation: Promise<T>, milliseconds: number, message: string) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), milliseconds);
    timer.unref();
    operation.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

function withAbort<T>(operation: Promise<T>, signal: AbortSignal, message: string) {
  if (signal.aborted) return Promise.reject(new Error(message));
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new Error(message));
    signal.addEventListener("abort", abort, { once: true });
    operation.then(
      (value) => { signal.removeEventListener("abort", abort); resolve(value); },
      (error) => { signal.removeEventListener("abort", abort); reject(error); },
    );
  });
}

async function openBridge() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  let connection: Socket | undefined;
  const accepted = new Promise<Socket>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("PI bridge connection timed out")), BRIDGE_TIMEOUT_MS);
    timer.unref();
    server.once("connection", (socket) => {
      clearTimeout(timer);
      connection = socket;
      resolve(socket);
    });
    server.once("error", reject);
  });
  // The caller may abandon this bridge, for example when spawn throws before accept; keep the
  // timeout rejection handled so it cannot surface as an unhandled rejection and stop the runtime.
  accepted.catch(() => {});
  return {
    port: (server.address() as AddressInfo).port,
    accept: () => accepted,
    close: () => {
      connection?.destroy();
      server.close();
    },
  };
}

async function open(request: HarnessOpenRequest): Promise<HarnessSession> {
  request.signal.throwIfAborted();
  const bridge = process.platform === "win32" ? await openBridge() : undefined;
  let processHandle: HarnessProcess;
  try {
    processHandle = request.sandbox.spawn(
      "/usr/local/bin/node",
      [program],
      bridge ? { ONTOMATO_PI_BRIDGE_PORT: String(bridge.port) } : {},
    );
  } catch (error) {
    bridge?.close();
    throw error;
  }
  const abort = () => processHandle.kill();
  request.signal.addEventListener("abort", abort, { once: true });
  let session: PiSession | undefined;
  try {
    const channel = bridge
      ? await withAbort(bridge.accept(), request.signal, "PI session open aborted")
      : processHandle.channel;
    const transport = new PiTransport(
      processHandle, channel,
      frame => session?.onRpc(frame),
      frame => {
        if (!session) throw new Error("PI bridge request before open");
        session.onFrame(frame);
      },
    );
    const { engineRef, previousContext, directories, model, prompt, tools, engineTools } = request;
    transport.send({
      type: "init",
      data: { engineRef, previousContext, directories, model, prompt, tools: sortToolDeclarations(tools), engineTools },
    });
    const reply = await withTimeout(transport.rpc("get_state"), INIT_TIMEOUT_MS, "PI engine did not answer get_state");
    if (!reply.success) throw new Error(reply.error);
    const state = z.object({ sessionId: z.string(), sessionFile: z.string() }).parse(reply.data);
    if (engineRef !== null && state.sessionId !== engineRef) throw new Error("PI returned a different session ID");
    session = new PiSession(state.sessionId, processHandle, transport, () => bridge?.close());
    return session;
  } catch (error) {
    processHandle.kill();
    await processHandle.exited.catch(() => {});
    bridge?.close();
    throw error;
  } finally {
    request.signal.removeEventListener("abort", abort);
  }
}

export const piPlugin: HarnessPlugin = {
  id: "pi",
  displayName: "PI",
  installed: () => access(program).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  ),
  importsHistory: true,
  nativeTools: ["read", "write", "edit", "bash"],
  describeTool: describePiTool,
  open,
};

export default piPlugin;
