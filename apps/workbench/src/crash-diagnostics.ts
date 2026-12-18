// Fatal-exception diagnostics for the Workbench server entrypoint. Node's built-in report can be
// empty when error formatting itself fails or output is lost, so emit a self-contained record
// with timestamp, process info, memory usage, and a safely formatted thrown value.
import { appendFileSync, mkdirSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { inspect } from "node:util";

export type CrashWriter = (text: string) => void;

export interface CrashDiagnosticsProcess {
  pid: number;
  version: string;
  on(event: string, listener: (...args: never[]) => void): unknown;
}

export interface CrashDiagnosticsOptions {
  write?: CrashWriter;
  process?: CrashDiagnosticsProcess;
  file?: string;
}

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

function readProperty(value: unknown, key: string): { ok: boolean; value: unknown } {
  if (!isObjectLike(value)) return { ok: false, value: undefined };
  try {
    return { ok: true, value: value[key] };
  } catch {
    return { ok: false, value: undefined };
  }
}

function inspectValue(value: unknown, depth: number): string {
  try {
    return inspect(value, { depth, breakLength: 120, maxArrayLength: 50, maxStringLength: 4000 });
  } catch {
    return "";
  }
}

export function describeThrownValue(value: unknown): string {
  const lines: string[] = [];
  const seen = new WeakSet<object>();
  const add = (line: string) => {
    const trimmed = line.trimEnd();
    if (trimmed && !lines.includes(trimmed)) lines.push(trimmed);
  };

  const visit = (current: unknown, depth: number) => {
    if (isObjectLike(current)) {
      if (seen.has(current)) {
        add("[circular thrown value]");
        return;
      }
      if (depth <= 4) seen.add(current);
      const name = readProperty(current, "name");
      const message = readProperty(current, "message");
      if (name.ok || message.ok) {
        try {
          const label = name.ok && name.value !== undefined ? String(name.value) : "Error";
          const text = message.ok && message.value !== undefined ? String(message.value) : "";
          add(text ? `${label}: ${text}` : label);
        } catch {
          add("[error name/message could not be converted to text]");
        }
      }
      const stack = readProperty(current, "stack");
      if (stack.ok && typeof stack.value === "string") add(stack.value);
      const cause = readProperty(current, "cause");
      if (cause.ok && cause.value !== undefined && depth < 4) {
        add("cause:");
        visit(cause.value, depth + 1);
      }
      add(inspectValue(current, 5));
      return;
    }
    add(inspectValue(current, 5));
  };

  try {
    visit(value, 0);
  } catch {
    // Diagnostics must never throw while handling a fatal error.
  }
  if (lines.length === 0) {
    let fallback = "";
    try {
      fallback = String(value);
    } catch {
      // Unprintable thrown value.
    }
    lines.push(fallback || "<unprintable thrown value>");
  }
  return lines.join("\n");
}

function readMemoryUsage(): { rssMB: number; heapUsedMB: number } | null {
  try {
    const memory = process.memoryUsage();
    return {
      rssMB: Math.round(memory.rss / (1024 * 1024)),
      heapUsedMB: Math.round(memory.heapUsed / (1024 * 1024)),
    };
  } catch {
    return null;
  }
}

const installedProcesses = new WeakSet<object>();

export function installCrashDiagnostics(options: CrashDiagnosticsOptions = {}): void {
  const proc = options.process ?? (process as unknown as CrashDiagnosticsProcess);
  if (installedProcesses.has(proc as unknown as object)) return;
  installedProcesses.add(proc as unknown as object);

  const write: CrashWriter = options.write ?? ((text: string) => {
    writeSync(2, text);
  });
  const file = options.file;
  const startedAt = Date.now();

  const safeWrite = (text: string) => {
    try {
      write(text);
    } catch {
      // stderr may be unavailable during a fatal error.
    }
    if (!file) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
      appendFileSync(file, text, "utf8");
    } catch {
      // Best-effort persistence only.
    }
  };

  proc.on("uncaughtExceptionMonitor", (error, origin) => {
    try {
      const memory = readMemoryUsage();
      const header = [
        `[workbench:fatal] ${new Date().toISOString()}`,
        `pid=${proc.pid}`,
        `node=${proc.version}`,
        `uptimeMs=${Date.now() - startedAt}`,
        origin ? `origin=${origin}` : "",
        memory ? `rssMB=${memory.rssMB} heapUsedMB=${memory.heapUsedMB}` : "",
      ].filter(Boolean).join(" ");
      safeWrite(`${header}\n${describeThrownValue(error)}\n`);
    } catch {
      // Diagnostics must never interfere with Node's own fatal-exception handling.
    }
  });

  proc.on("exit", (code) => {
    if (!code) return;
    try {
      safeWrite(`[workbench:exit] ${new Date().toISOString()} pid=${proc.pid} code=${code}\n`);
    } catch {
      // Ignore persistence failures during shutdown.
    }
  });
}
