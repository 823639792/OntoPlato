import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  describeThrownValue,
  installCrashDiagnostics,
  type CrashDiagnosticsProcess,
} from "../crash-diagnostics";

class FakeProcess extends EventEmitter {
  pid = 4321;
  version = "v24.24.0";
}

function createProcess() {
  const proc = new FakeProcess();
  return { proc, api: proc as unknown as CrashDiagnosticsProcess };
}

describe("Workbench crash diagnostics", () => {
  it("records stack, cause, pid and origin for uncaught failures", () => {
    const written: string[] = [];
    const { proc, api } = createProcess();
    installCrashDiagnostics({ process: api, write: (text) => { written.push(text); } });

    const cause = new Error("root-cause");
    proc.emit("uncaughtExceptionMonitor", new Error("boom", { cause }), "unhandledRejection");

    expect(written).toHaveLength(1);
    expect(written[0]).toContain("[workbench:fatal]");
    expect(written[0]).toContain("pid=4321");
    expect(written[0]).toContain("origin=unhandledRejection");
    expect(written[0]).toContain("Error: boom");
    expect(written[0]).toContain("cause:");
    expect(written[0]).toContain("Error: root-cause");
  });

  it("formats hostile or non-Error thrown values without throwing", () => {
    const hostile: Record<string, unknown> = {};
    Object.defineProperty(hostile, "message", {
      get: () => { throw new Error("message getter failed"); },
    });
    Object.defineProperty(hostile, "stack", {
      get: () => { throw new Error("stack getter failed"); },
    });

    expect(describeThrownValue(hostile).length).toBeGreaterThan(0);
    expect(describeThrownValue(undefined)).toContain("undefined");
    expect(describeThrownValue("plain failure")).toContain("plain failure");
    const hidden = { [Symbol.for("nodejs.util.inspect.custom")]: () => "" };
    expect(describeThrownValue(hidden).length).toBeGreaterThan(0);
  });

  it("persists reports to a crash file and records non-zero exit codes", () => {
    const directory = mkdtempSync(join(tmpdir(), "workbench-crash-"));
    try {
      const file = join(directory, "nested", "workbench-crash.log");
      const written: string[] = [];
      const { proc, api } = createProcess();
      installCrashDiagnostics({ process: api, write: (text) => { written.push(text); }, file });

      proc.emit("uncaughtExceptionMonitor", new TypeError("disk"), "uncaughtException");
      proc.emit("exit", 0);
      proc.emit("exit", 1);

      const saved = readFileSync(file, "utf8");
      expect(saved).toContain("TypeError: disk");
      expect(saved).toContain("[workbench:exit]");
      expect(saved).toContain("code=1");
      expect(saved).not.toContain("code=0");
      expect(written.join("")).toBe(saved);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("installs only once per process", () => {
    let calls = 0;
    const { proc, api } = createProcess();
    installCrashDiagnostics({ process: api, write: () => { calls += 1; } });
    installCrashDiagnostics({ process: api, write: () => { calls += 100; } });

    proc.emit("uncaughtExceptionMonitor", new Error("once"), "uncaughtException");
    proc.emit("exit", 3);

    expect(calls).toBe(2);
  });
});
